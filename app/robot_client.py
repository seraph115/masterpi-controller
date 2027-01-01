from __future__ import annotations

import asyncio
import math
import time
from typing import Any

import httpx

from .config import ARM_PRESETS, SERVO_META, Settings


class MasterPiClient:
    """Async controller bridging the Web Cockpit to MasterPi's JSON-RPC (:9030) and MJPEG (:8080)."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.host = settings.robot_host
        self._rpc_id = 0
        self._http = httpx.AsyncClient(
            timeout=httpx.Timeout(settings.rpc_timeout, connect=1.5),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
            trust_env=False,
        )

        # Motion & safety watchdog state
        self._is_moving = False
        self._last_drive_ts = 0.0
        self._current_duties: list[int] = [0, 0, 0, 0]
        self._target_duties: list[int] = [0, 0, 0, 0]
        self._stagger_stage: int = 0
        self._stagger_ts: float = 0.0
        self._use_stagger: bool = True
        self._drive_lock = asyncio.Lock()
        self._last_drive_cmd = {"vx": 0.0, "vy": 0.0, "omega": 0.0, "duties": [0, 0, 0, 0]}
        self._watchdog_task: asyncio.Task[None] | None = None
        self._ramp_task: asyncio.Task[None] | None = None

        # Cached state
        self.servo_angles: dict[int, float] = {
            sid: float(meta["default"]) for sid, meta in SERVO_META.items()
        }
        self._last_battery_mv: int | None = None
        self._last_battery_ts: float = 0.0
        self._last_sonar_mm: int | None = None
        self._last_sonar_ts: float = 0.0
        self._connected: bool = False
        self._last_error: str | None = None
        self._last_latency_ms: float | None = None

    @property
    def rpc_url(self) -> str:
        return f"http://{self.host}:{self.settings.rpc_port}/"

    @property
    def mjpg_url(self) -> str:
        return f"http://{self.host}:{self.settings.mjpg_port}/"

    @property
    def snapshot_url(self) -> str:
        return f"http://{self.host}:{self.settings.mjpg_port}/?action=snapshot"

    async def start(self) -> None:
        self._watchdog_task = asyncio.create_task(self._watchdog_loop())
        self._ramp_task = asyncio.create_task(self._ramp_loop())

    async def close(self) -> None:
        for task in (self._watchdog_task, self._ramp_task):
            if task:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        try:
            await self.stop_motors()
        except Exception:
            pass
        await self._http.aclose()

    def set_host(self, host: str) -> str:
        cleaned = host.strip()
        if not cleaned:
            raise ValueError("Host cannot be empty")
        self.host = cleaned
        self._connected = False
        self._last_error = None
        return self.host

    async def call_rpc(self, method: str, params: list[Any] | None = None) -> Any:
        self._rpc_id += 1
        payload = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params or [],
            "id": self._rpc_id,
        }
        t0 = time.perf_counter()
        try:
            resp = await self._http.post(self.rpc_url, json=payload)
            resp.raise_for_status()
            data = resp.json()
            self._last_latency_ms = round((time.perf_counter() - t0) * 1000, 1)
            self._connected = True
            self._last_error = None
            if "error" in data:
                raise RuntimeError(f"RPC error: {data['error']}")
            return data.get("result")
        except Exception as exc:
            self._connected = False
            self._last_error = str(exc)
            raise

    def compute_mecanum_duties(
        self,
        vx: float,
        vy: float,
        omega: float,
        speed_scale: float = 50.0,
        drive_mode: str = "4wd",
    ) -> list[int]:
        """
        Compute 4-wheel motor duties matching /home/pi/MasterPi/.../common/mecanum.py:
            motor1 v1 |  ↑  | v2 motor2
            motor3 v3 |     | v4 motor4
            board.set_motor_duty([[1, -v1], [2, v2], [3, -v3], [4, v4]])

        Inputs:
            vx: right (+1.0) / left (-1.0)
            vy: forward (+1.0) / backward (-1.0)
            omega: counter-clockwise (+1.0) / clockwise (-1.0)
            speed_scale: 0..100 max duty magnitude
            drive_mode: "4wd" (full omnidirectional mecanum) or "2wd" (front-axle eco mode)
        """
        vx = max(-1.0, min(1.0, float(vx)))
        vy = max(-1.0, min(1.0, float(vy)))
        omega = max(-1.0, min(1.0, float(omega)))
        cap = max(0.0, min(float(self.settings.max_motor_duty), float(speed_scale)))

        if drive_mode == "2wd":
            # Front-wheel-drive eco mode: halves peak motor current on low battery / high friction
            steer = omega - vx * 0.7
            raw_front = [vy - steer, vy + steer]
            peak = max(1.0, max(abs(x) for x in raw_front))
            s1 = int(round((raw_front[0] / peak) * cap))
            s2 = int(round((raw_front[1] / peak) * cap))
            return [-s1, s2, 0, 0]

        raw = [
            vy + vx - omega,  # M1 front-left
            vy - vx + omega,  # M2 front-right
            vy - vx - omega,  # M3 rear-left
            vy + vx + omega,  # M4 rear-right
        ]
        peak = max(1.0, max(abs(x) for x in raw))
        scaled = [int(round((x / peak) * cap)) for x in raw]

        # Apply MasterPi hardware motor polarity: [1: -v1, 2: +v2, 3: -v3, 4: +v4]
        return [-scaled[0], scaled[1], -scaled[2], scaled[3]]

    async def _send_motor_duties(self, duties: list[int]) -> Any:
        params = [1, duties[0], 2, duties[1], 3, duties[2], 4, duties[3]]
        res = await self.call_rpc("SetBrushMotor", params)
        self._current_duties = list(duties)
        self._last_drive_cmd["duties"] = list(duties)
        return res

    async def drive(
        self,
        vx: float,
        vy: float,
        omega: float,
        speed_scale: float = 50.0,
        drive_mode: str = "4wd",
    ) -> dict[str, Any]:
        target = self.compute_mecanum_duties(vx, vy, omega, speed_scale, drive_mode=drive_mode)
        moving = any(d != 0 for d in target)
        self._last_drive_ts = time.monotonic()
        self._target_duties = target
        self._is_moving = moving
        self._last_drive_cmd = {
            "vx": round(vx, 3),
            "vy": round(vy, 3),
            "omega": round(omega, 3),
            "duties": list(self._current_duties),
            "drive_mode": drive_mode,
        }

        if not moving:
            self._stagger_stage = 0
            if any(d != 0 for d in self._current_duties):
                async with self._drive_lock:
                    await self._send_motor_duties([0, 0, 0, 0])
            return {"ok": True, "duties": [0, 0, 0, 0], "target_duties": target, "moving": False}

        # Straight 4WD (W/S): front-first staggered start avoids 4-motor simultaneous inrush.
        # Spin (Q/E) or Strafe (A/D): synchronized 4-wheel gentle ramp avoids fighting a locked rear axle.
        use_stagger = (
            drive_mode == "4wd"
            and abs(vx) < 0.05
            and abs(omega) < 0.05
            and abs(vy) >= 0.05
        )
        self._use_stagger = use_stagger

        if self._current_duties == [0, 0, 0, 0]:
            self._stagger_ts = time.monotonic()
            if use_stagger:
                self._stagger_stage = 1
                initial_kick = [int(round(target[0] * 0.55)), int(round(target[1] * 0.55)), 0, 0]
            else:
                self._stagger_stage = 4
                initial_kick = [int(round(d * 0.40)) for d in target]
            async with self._drive_lock:
                await self._send_motor_duties(initial_kick)
        elif not self._connected:
            raise RuntimeError(self._last_error or "MasterPi is offline")

        return {
            "ok": True,
            "duties": list(self._current_duties),
            "target_duties": target,
            "moving": True,
            "drive_mode": drive_mode,
        }

    async def stop_motors(self) -> dict[str, Any]:
        self._is_moving = False
        self._stagger_stage = 0
        self._target_duties = [0, 0, 0, 0]
        self._last_drive_cmd = {"vx": 0.0, "vy": 0.0, "omega": 0.0, "duties": [0, 0, 0, 0]}
        async with self._drive_lock:
            res = await self._send_motor_duties([0, 0, 0, 0])
        return {"ok": True, "duties": [0, 0, 0, 0], "moving": False, "rpc": res}

    @staticmethod
    def _compute_next_ramp_step(current: list[int], target: list[int], max_step: int = 15) -> list[int]:
        """
        Smooth ramp step with zero-crossing protection on reversal.
        """
        next_duties: list[int] = []
        for cur, tgt in zip(current, target):
            if cur != 0 and tgt != 0 and (cur > 0) != (tgt > 0):
                next_duties.append(0)
            elif abs(tgt - cur) <= max_step:
                next_duties.append(tgt)
            else:
                next_duties.append(cur + (max_step if tgt > cur else -max_step))
        return next_duties

    async def _ramp_loop(self) -> None:
        """
        Front-first staggered-axle soft-start controller:
          Stage 1 (0ms):    Front axle M1+M2 at 55%, Rear M3+M4 = 0
          Stage 2 (70ms):   Front axle M1+M2 at 100%, Rear M3+M4 = 0 (car starts rolling, back-EMF rises)
          Stage 3 (180ms):  Front axle M1+M2 at 100%, Rear M3+M4 at 55%
          Stage 4 (250ms):  All 4 wheels at 100% target (smooth steady-state)
        """
        while True:
            await asyncio.sleep(0.035)
            tgt = self._target_duties
            cur = self._current_duties
            if cur == tgt and self._stagger_stage in (0, 4):
                continue

            # Detect reversal on any active wheel -> zero-crossing pause & re-stagger
            reversing = any(
                c != 0 and t != 0 and (c > 0) != (t > 0) for c, t in zip(cur, tgt)
            )
            if reversing:
                try:
                    async with self._drive_lock:
                        await self._send_motor_duties([0, 0, 0, 0])
                    self._stagger_stage = 0
                    await asyncio.sleep(0.09)
                    if any(d != 0 for d in self._target_duties):
                        self._stagger_ts = time.monotonic()
                        t_now = self._target_duties
                        if self._use_stagger:
                            self._stagger_stage = 1
                            kick = [int(round(t_now[0] * 0.55)), int(round(t_now[1] * 0.55)), 0, 0]
                        else:
                            self._stagger_stage = 4
                            kick = [int(round(d * 0.40)) for d in t_now]
                        async with self._drive_lock:
                            await self._send_motor_duties(kick)
                except Exception:
                    self._is_moving = False
                    self._stagger_stage = 0
                    self._target_duties = [0, 0, 0, 0]
                    self._current_duties = [0, 0, 0, 0]
                continue

            elapsed = time.monotonic() - self._stagger_ts
            desired = list(tgt)
            if self._stagger_stage == 1:
                if elapsed >= 0.07:
                    self._stagger_stage = 2
                    desired = [tgt[0], tgt[1], 0, 0]
                else:
                    continue
            elif self._stagger_stage == 2:
                if elapsed >= 0.18:
                    self._stagger_stage = 3
                    desired = [tgt[0], tgt[1], int(round(tgt[2] * 0.55)), int(round(tgt[3] * 0.55))]
                else:
                    continue
            elif self._stagger_stage == 3:
                if elapsed >= 0.25:
                    self._stagger_stage = 4
                    desired = list(tgt)
                else:
                    continue
            else:
                desired = self._compute_next_ramp_step(cur, tgt, max_step=10)

            if desired == cur:
                continue
            try:
                async with self._drive_lock:
                    await self._send_motor_duties(desired)
            except Exception:
                self._is_moving = False
                self._stagger_stage = 0
                self._target_duties = [0, 0, 0, 0]
                self._current_duties = [0, 0, 0, 0]

    async def set_servos(
        self, servos: dict[int, float], duration_ms: int = 500
    ) -> dict[str, Any]:
        duration_ms = max(100, min(3000, int(duration_ms)))
        params: list[Any] = [duration_ms]
        applied: dict[int, float] = {}
        for sid, angle in servos.items():
            sid_int = int(sid)
            if sid_int not in SERVO_META:
                raise ValueError(f"Unsupported servo id: {sid_int} (valid: 1, 3, 4, 5, 6)")
            meta = SERVO_META[sid_int]
            clamped = round(max(float(meta["min"]), min(float(meta["max"]), float(angle))), 1)
            params.extend([sid_int, clamped])
            applied[sid_int] = clamped

        if len(params) <= 1:
            raise ValueError("No valid servos provided")

        res = await self.call_rpc("SetPWMServo", params)
        self.servo_angles.update(applied)
        return {"ok": True, "duration_ms": duration_ms, "servos": self.servo_angles, "rpc": res}

    async def apply_preset(self, preset_name: str) -> dict[str, Any]:
        preset = ARM_PRESETS.get(preset_name)
        if not preset:
            raise ValueError(f"Unknown preset: {preset_name}")
        return await self.set_servos(
            dict(preset["servos"]),  # type: ignore[arg-type]
            duration_ms=int(preset["duration_ms"]),  # type: ignore[arg-type]
        )

    async def set_sonar_rgb(
        self, mode: str, r: int = 0, g: int = 0, b: int = 0, index: int = 0
    ) -> dict[str, Any]:
        r = max(0, min(255, int(r)))
        g = max(0, min(255, int(g)))
        b = max(0, min(255, int(b)))
        if mode == "symphony":
            await self.call_rpc("SetSonarRGBMode", [1])
            res = await self.call_rpc("SetSonarRGBStartSymphony", [])
            return {"ok": True, "mode": "symphony", "rpc": res}
        await self.call_rpc("SetSonarRGBMode", [0])
        res = await self.call_rpc("SetSonarRGB", [int(index), r, g, b])
        return {"ok": True, "mode": "solid", "rgb": [r, g, b], "index": index, "rpc": res}

    async def get_telemetry(self) -> dict[str, Any]:
        now = time.time()
        sonar_err = None
        try:
            sonar_res = await self.call_rpc("GetSonarDistance", [])
            if isinstance(sonar_res, list) and len(sonar_res) >= 2 and sonar_res[0] and isinstance(sonar_res[1], (int, float)):
                self._last_sonar_mm = int(sonar_res[1])
                self._last_sonar_ts = now
        except Exception as exc:
            sonar_err = str(exc)

        if sonar_err is None:
            try:
                batt_res = await self.call_rpc("GetBatteryVoltage", [])
                if (
                    isinstance(batt_res, list)
                    and len(batt_res) >= 2
                    and batt_res[0]
                    and isinstance(batt_res[1], (int, float))
                    and 4000 < batt_res[1] < 10000
                ):
                    self._last_battery_mv = int(batt_res[1])
                    self._last_battery_ts = now
            except Exception:
                pass

        voltage_v = round(self._last_battery_mv / 1000.0, 2) if self._last_battery_mv else None
        # 2S Li-ion (6.6V empty .. 8.4V full)
        battery_pct = None
        if voltage_v is not None:
            battery_pct = max(0, min(100, int(round((voltage_v - 6.6) / (8.4 - 6.6) * 100))))

        return {
            "connected": self._connected,
            "host": self.host,
            "rpc_port": self.settings.rpc_port,
            "mjpg_port": self.settings.mjpg_port,
            "latency_ms": self._last_latency_ms,
            "error": self._last_error,
            "battery_mv": self._last_battery_mv,
            "battery_v": voltage_v,
            "battery_pct": battery_pct,
            "battery_low": bool(voltage_v is not None and voltage_v <= 7.35),
            "battery_warn": bool(voltage_v is not None and 7.35 < voltage_v <= 7.6),
            "battery_age_s": round(now - self._last_battery_ts, 1) if self._last_battery_ts else None,
            "sonar_mm": self._last_sonar_mm,
            "sonar_cm": round(self._last_sonar_mm / 10.0, 1) if self._last_sonar_mm is not None else None,
            "sonar_age_s": round(now - self._last_sonar_ts, 1) if self._last_sonar_ts else None,
            "moving": self._is_moving,
            "last_drive": self._last_drive_cmd,
            "servos": self.servo_angles,
        }

    async def _watchdog_loop(self) -> None:
        """Auto-stop motors if no drive heartbeat arrives within watchdog_timeout."""
        while True:
            await asyncio.sleep(0.15)
            if self._is_moving and (time.monotonic() - self._last_drive_ts) > self.settings.watchdog_timeout:
                try:
                    await self.stop_motors()
                except Exception:
                    self._is_moving = False
