from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncGenerator

import httpx
from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import ARM_PRESETS, SERVO_META, Settings
from .robot_client import MasterPiClient
from .video_hub import VideoHub

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

settings = Settings()
robot = MasterPiClient(settings)
video_hub = VideoHub(settings.robot_host, settings.mjpg_port)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await robot.start()
    await video_hub.start()
    try:
        yield
    finally:
        await video_hub.close()
        await robot.close()


app = FastAPI(title="MasterPi Web Controller", version="0.2.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class HostConfigRequest(BaseModel):
    host: str = Field(..., min_length=1, max_length=128)


class DriveRequest(BaseModel):
    vx: float = Field(0.0, ge=-1.0, le=1.0, description="Right(+1) / Left(-1)")
    vy: float = Field(0.0, ge=-1.0, le=1.0, description="Forward(+1) / Backward(-1)")
    omega: float = Field(0.0, ge=-1.0, le=1.0, description="CCW(+1) / CW(-1)")
    speed: float = Field(50.0, ge=0.0, le=100.0, description="Max duty scale 0..100")
    drive_mode: str = Field("4wd", pattern="^(4wd|2wd)$", description="4wd staggered mecanum or 2wd front-axle eco")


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
        video_hub.set_host(new_host)
        return {"ok": True, "host": new_host}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/status")
async def get_status() -> dict:
    data = await robot.get_telemetry()
    data["video"] = video_hub.get_stats()
    return data


@app.post("/api/drive")
async def drive(req: DriveRequest) -> dict:
    try:
        return await robot.drive(req.vx, req.vy, req.omega, req.speed, drive_mode=req.drive_mode)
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


@app.get("/api/video/stats")
async def video_stats() -> dict:
    return video_hub.get_stats()


@app.post("/api/video/reconnect")
async def video_reconnect() -> dict:
    video_hub.trigger_reconnect()
    return {"ok": True, "video": video_hub.get_stats()}


@app.get("/api/video/snapshot")
async def video_snapshot() -> Response:
    # Prefer zero-latency cached frame from VideoHub when live
    stats = video_hub.get_stats()
    if video_hub.latest_frame is not None and stats["age_s"] is not None and stats["age_s"] < 3.0:
        return Response(
            content=video_hub.latest_frame,
            media_type="image/jpeg",
            headers={
                "Cache-Control": "no-store, no-cache, must-revalidate",
                "Content-Disposition": 'inline; filename="masterpi-snapshot.jpg"',
            },
        )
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
    """Broadcast VideoHub frames as standard RFC-compliant MJPEG."""
    async for _seq, frame in video_hub.subscribe_frames():
        header = (
            b"--frame\r\n"
            b"Content-Type: image/jpeg\r\n"
            + f"Content-Length: {len(frame)}\r\n\r\n".encode("ascii")
        )
        yield header + frame + b"\r\n"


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


@app.websocket("/ws/video")
async def ws_video(websocket: WebSocket) -> None:
    """Low-latency binary JPEG WebSocket stream with disconnect detection."""
    await websocket.accept()
    closed = asyncio.Event()

    async def _watch_disconnect() -> None:
        try:
            while True:
                await websocket.receive()
        except (WebSocketDisconnect, RuntimeError):
            closed.set()

    watcher = asyncio.create_task(_watch_disconnect())
    try:
        async for _seq, frame in video_hub.subscribe_frames(stop_event=closed):
            if closed.is_set():
                break
            await websocket.send_bytes(frame)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        closed.set()
        watcher.cancel()
