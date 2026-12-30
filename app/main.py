from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncGenerator

import httpx
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import ARM_PRESETS, SERVO_META, Settings
from .robot_client import MasterPiClient

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

settings = Settings()
robot = MasterPiClient(settings)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await robot.start()
    try:
        yield
    finally:
        await robot.close()


app = FastAPI(title="MasterPi Web Controller", version="0.1.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class HostConfigRequest(BaseModel):
    host: str = Field(..., min_length=1, max_length=128)


class DriveRequest(BaseModel):
    vx: float = Field(0.0, ge=-1.0, le=1.0, description="Right(+1) / Left(-1)")
    vy: float = Field(0.0, ge=-1.0, le=1.0, description="Forward(+1) / Backward(-1)")
    omega: float = Field(0.0, ge=-1.0, le=1.0, description="CCW(+1) / CW(-1)")
    speed: float = Field(55.0, ge=0.0, le=100.0, description="Max duty scale 0..100")


class ServosRequest(BaseModel):
    servos: dict[int, float]
    duration_ms: int = Field(450, ge=100, le=3000)


class PresetRequest(BaseModel):
    preset: str


class RgbRequest(BaseModel):
    mode: str = Field("solid", pattern="^(solid|symphony)$")
    r: int = Field(0, ge=0, le=255)
    g: int = Field(0, ge=0, le=255)
    b: int = Field(0, ge=0, le=255)
    index: int = Field(0, ge=0, le=1)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/meta")
async def get_meta() -> dict:
    return {
        "host": robot.host,
        "fallback_host": settings.fallback_host,
        "rpc_port": settings.rpc_port,
        "mjpg_port": settings.mjpg_port,
        "max_motor_duty": settings.max_motor_duty,
        "servos": SERVO_META,
        "presets": ARM_PRESETS,
    }


@app.post("/api/config")
async def update_config(req: HostConfigRequest) -> dict:
    try:
        new_host = robot.set_host(req.host)
        return {"ok": True, "host": new_host}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/status")
async def get_status() -> dict:
    return await robot.get_telemetry()


@app.post("/api/drive")
async def drive(req: DriveRequest) -> dict:
    try:
        return await robot.drive(req.vx, req.vy, req.omega, req.speed)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MasterPi drive failed: {exc}") from exc


@app.post("/api/stop")
async def stop() -> dict:
    try:
        return await robot.stop_motors()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MasterPi stop failed: {exc}") from exc


@app.post("/api/arm/servos")
async def set_arm_servos(req: ServosRequest) -> dict:
    try:
        return await robot.set_servos(req.servos, req.duration_ms)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MasterPi servo control failed: {exc}") from exc


@app.post("/api/arm/preset")
async def set_arm_preset(req: PresetRequest) -> dict:
    try:
        return await robot.apply_preset(req.preset)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MasterPi preset failed: {exc}") from exc


@app.post("/api/rgb")
async def set_rgb(req: RgbRequest) -> dict:
    try:
        return await robot.set_sonar_rgb(req.mode, req.r, req.g, req.b, req.index)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MasterPi RGB control failed: {exc}") from exc


@app.get("/api/video/snapshot")
async def video_snapshot() -> Response:
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(4.0, connect=2.0), trust_env=False) as client:
            resp = await client.get(robot.snapshot_url)
            resp.raise_for_status()
            return Response(
                content=resp.content,
                media_type="image/jpeg",
                headers={
                    "Cache-Control": "no-store, no-cache, must-revalidate",
                    "Content-Disposition": 'inline; filename="masterpi-snapshot.jpg"',
                },
            )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Snapshot unavailable: {exc}") from exc


async def _mjpeg_frame_generator() -> AsyncGenerator[bytes, None]:
    """
    Proxy MasterPi's :8080 MJPEG stream and re-frame complete JPEG images (SOI..EOI)
    into strict RFC-compliant multipart/x-mixed-replace frames for all browsers.
    """
    buf = bytearray()
    soi = b"\xff\xd8"
    eoi = b"\xff\xd9"
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0, read=10.0), trust_env=False) as client:
        try:
            async with client.stream("GET", robot.mjpg_url) as upstream:
                upstream.raise_for_status()
                async for chunk in upstream.aiter_bytes(chunk_size=16384):
                    if not chunk:
                        continue
                    buf.extend(chunk)
                    # Cap buffer to avoid runaway memory if stream is malformed
                    if len(buf) > 2 * 1024 * 1024:
                        del buf[:-262144]

                    while True:
                        start = buf.find(soi)
                        if start == -1:
                            if len(buf) > 2:
                                del buf[:-2]
                            break
                        end = buf.find(eoi, start + 2)
                        if end == -1:
                            if start > 0:
                                del buf[:start]
                            break
                        frame = bytes(buf[start : end + 2])
                        del buf[: end + 2]
                        header = (
                            b"--frame\r\n"
                            b"Content-Type: image/jpeg\r\n"
                            + f"Content-Length: {len(frame)}\r\n\r\n".encode("ascii")
                        )
                        yield header + frame + b"\r\n"
        except Exception:
            return


@app.get("/api/video/stream")
async def video_stream() -> StreamingResponse:
    return StreamingResponse(
        _mjpeg_frame_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
