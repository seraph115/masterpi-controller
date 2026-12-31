# MasterPi Web Controller

Web-based robotics cockpit for **Hiwonder MasterPi (Raspberry Pi 5)**.  
Connects directly over LAN to MasterPi's built-in `masterpi.service` (**JSON-RPC `:9030`** + **MJPEG `:8080`**) — no need to stop the official service or break the mobile app.

## Interface Preview

![MasterPi Web Controller Cockpit](docs/screenshot.png)

## Features

- **Low-Latency Live FPV Video (`VideoHub` + WebSocket `<canvas>`)**:
  - Single shared raw-TCP upstream hub to MasterPi `:8080` with automatic reconnect — multiple browsers/devices view smoothly without stressing Raspberry Pi 5
  - Binary WebSocket JPEG stream (`/ws/video`) + RFC-compliant MJPEG fallback (`/api/video/stream`)
  - Live FPS, bitrate (`KB/s`), and resolution HUD; **0°/90°/180°/270° rotation & horizontal mirror**; **fullscreen FPV mode**; **one-click browser video recording (`.webm`)**; and **live snapshot gallery**
- **360° Omnidirectional Mecanum Drive**:
  - Interactive touch/mouse virtual joystick (full 360° translation + diagonal strafing)
  - Tactile directional + rotate pad (hold to move, instant stop on release)
  - Keyboard shortcuts: `W/A/S/D` move & strafe, `Q/E` spin left/right, `Space` emergency stop
  - Server-side **Dead-man Watchdog** (`0.65s` auto-stop if heartbeat drops)
- **5-DOF Robotic Arm Control**:
  - Individual calibrated joint sliders (`ID 1` Gripper, `ID 3` Wrist Pitch, `ID 4` Elbow, `ID 5` Shoulder, `ID 6` Base Yaw) with automatic `Deviation.yaml` compensation on the robot
  - 4 calibrated one-click poses: **巡航归位 (Home)**, **前视观察 (Forward)**, **低位准备 (Pick)**, **收纳待机 (Tuck)**
- **Real-time Telemetry & RGB Control**:
  - Live 2S Li-ion battery voltage (with `≤ 7.2V` low-voltage alert) & ultrasonic obstacle distance
  - Ultrasonic RGB LED color picker, presets, and Symphony breathing mode

## Quick Start

```bash
cd /Users/seraph/antigravity-workspace/masterpi-controller
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Then open **http://localhost:8000** in your browser (or `http://<your-mac-ip>:8000` on phone/iPad in the same Wi-Fi).

### Optional Environment Variables

| Variable | Default | Description |
|---|---|---|
| `MASTERPI_HOST` | `raspberrypi.local` | MasterPi hostname or LAN IP (also switchable live in the UI) |
| `MASTERPI_RPC_PORT` | `9030` | Official MasterPi JSON-RPC port |
| `MASTERPI_MJPG_PORT` | `8080` | Official MasterPi MJPEG server port |
| `MASTERPI_WATCHDOG_TIMEOUT` | `0.65` | Auto-stop motor timeout in seconds |
| `MASTERPI_MAX_MOTOR_DUTY` | `95` | Hardware motor duty safety cap (`0–100`) |
