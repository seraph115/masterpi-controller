<div align="center">

# 🤖 MasterPi Web Controller

**Modern Web-Based Robotics Cockpit for Hiwonder MasterPi (Raspberry Pi 5)**

*Low-Latency WebSocket FPV Streaming · 360° Mecanum Soft-Start Drive · 5-DOF Arm Control · Real-Time Telemetry & Safety Guardrails*

**English** | [简体中文](README_ZH.md)

[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Async%20Backend-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Hardware](https://img.shields.io/badge/Hardware-Raspberry%20Pi%205%20%7C%20MasterPi-C51A4A?style=flat-square&logo=raspberrypi&logoColor=white)](https://wiki.hiwonder.com/projects/MasterPi/en/latest/docs/index.html)
[![Protocol](https://img.shields.io/badge/Video-WebSocket%20%2B%20MJPEG-22D3EE?style=flat-square)](#-system-architecture)
[![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

[Key Features](#-key-features) · [Architecture](#-system-architecture) · [Quick Start](#-quick-start) · [Controls](#-controls--presets) · [API Reference](#-api-reference) · [Hardware Safety](#-power--hardware-safety-tips) · [Roadmap](#-roadmap)

<br />

<img src="docs/screenshot.png" alt="MasterPi Web Controller Cockpit" width="100%" />

<sub>Dark-mode robotics telemetry cockpit featuring live FPV Canvas HUD, 360° touch/mouse virtual joystick, keyboard driving, 5-DOF robotic arm presets & micro-stepping, ultrasonic RGB control, and real-time battery/sonar readouts.</sub>

</div>

---

## ✨ Key Features

### 1. Zero-Conflict Bridge Architecture
- Connects directly to the stock `masterpi.service` running on Raspberry Pi 5 (**JSON-RPC `:9030`** + **MJPEG `:8080`**) — **no need to disable official services** or break compatibility with the official mobile app;
- Explicitly isolates LAN traffic (`trust_env=False`) so host HTTP/SOCKS proxy settings never intercept local robot communication.

### 2. Custom `VideoHub` Low-Latency Streaming Engine
- **Single-Connection Fan-Out**: Maintains **one persistent raw `asyncio` IPv4 TCP connection** to MasterPi `:8080`, extracts complete JPEG frames (`FFD8..FFD9`), and broadcasts to unlimited desktop/mobile clients without adding load to Raspberry Pi 5 — while bypassing `mjpg_server.py`'s non-standard HTTP/1.0 multipart framing quirks;
- **Dual Video Transports**: Streams binary JPEG frames over **WebSocket (`/ws/video`)** onto `<canvas>` (~**18 FPS @ 640×480** verified over LAN) with zero browser freeze, plus an RFC-compliant MJPEG endpoint (`/api/video/stream`) for VLC/OBS compatibility;
- **Pro FPV Viewport Toolbar**: Live FPS / bitrate (`KB/s`) / resolution HUD, **0°/90°/180°/270° rotation, horizontal mirror, tactical crosshair, fullscreen FPV mode, in-browser `.webm` video recording, and live snapshot gallery** with automatic reconnect.

### 3. Omnidirectional Mecanum Drive & Power Protection
- **360° Full-Freedom Control**: Touch/mouse virtual joystick, 8-direction + spin tactile pad, and `WASD / Q / E / Space` keyboard driving;
- **Front-First Staggered-Axle Soft Start & 2WD Eco Mode**: Ramps the front axle (`M1+M2`) first (`0–180ms`) before bringing in the rear axle (`M3+M4`), plus an `90ms` zero-crossing pause on reversal and a one-click **`4WD / 2WD Front-Drive Eco`** switch — cutting peak motor inrush spikes dramatically to protect 2S 18650 cells and the Pi 5 power rail;
- **Layered Safety Guardrails**: Server-side **0.65s Dead-Man Watchdog** (auto-stops if heartbeat drops) + automatic stop on browser tab blur/background + instant `Space` Emergency Stop (E-STOP).

### 4. 5-DOF Robotic Arm & Live Telemetry
- **Hardware Deviation Compensation**: Servo commands automatically apply the robot's calibrated `Deviation.yaml` offsets across `ID 1 / 3 / 4 / 5 / 6`, with smooth sliders and `±5°` nudge buttons;
- **4 `ArmIK`-Calibrated Poses**: One-click **Home**, **Forward**, **Pick**, and **Tuck** presets plus quick gripper actions;
- **Real-Time Telemetry & RGB**: Live 2S Li-ion battery voltage monitoring (`≤7.6V` warning / `≤7.35V` low-voltage alert), ultrasonic distance proximity alerts (`<30cm` / `<15cm`), and dual ultrasonic RGB solid/symphony lighting control.

---

## 🏗 System Architecture

```mermaid
flowchart LR
    subgraph Client["🌐 Browser Cockpit (Mac / iPad / Phone)"]
        UI["FPV Canvas HUD<br/>Rotate · Mirror · Record · Gallery"]
        CTRL["Drive & Arm Inputs<br/>Joystick · Keyboard · 5-DOF · RGB"]
    end

    subgraph Server["⚡ FastAPI Control Gateway (masterpi-controller)"]
        VH["VideoHub Broadcaster<br/>Single TCP Pull · Frame Cache · Auto-Reconnect"]
        RC["MasterPiClient<br/>Mecanum Kinematics · Soft-Start Ramp · 0.65s Watchdog"]
    end

    subgraph Robot["🤖 Hiwonder MasterPi (Raspberry Pi 5)"]
        MJPG["mjpg_server.py :8080<br/>/dev/video0 (640×480)"]
        RPC["rpc_server.py :9030<br/>MasterPi.py"]
        MCU["Cortex-M3 Expansion Board (/dev/ttyAMA0)<br/>4× DC Motors · 5× PWM Servos · Sonar · Battery ADC"]
    end

    UI <-->|"WS /ws/video (Binary JPEG)"| VH
    CTRL <-->|"REST /api/drive · /api/arm · /api/status"| RC
    VH <-->|"Raw TCP HTTP/1.0"| MJPG
    RC <-->|"JSON-RPC 2.0"| RPC
    RPC <--> MCU
```

---

## 🚀 Quick Start

### Prerequisites
- **Host Machine**: Python `3.10+` and [`uv`](https://docs.astral.sh/uv/) (or `pip`)
- **MasterPi**: Connected to the same Wi-Fi LAN in STA mode with `masterpi.service` active (default mDNS hostname: `raspberrypi.local`)

### Install & Run

```bash
# 1. Clone the repository
git clone https://github.com/seraph115/masterpi-controller.git
cd masterpi-controller

# 2. Sync dependencies and launch the cockpit
uv sync
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Open in your browser:
- **Local Desktop**: http://localhost:8000
- **Phone / iPad on Same Wi-Fi**: `http://<your-host-lan-ip>:8000`

> 💡 You can switch the target robot hostname or IP live from the top bar (e.g. `raspberrypi.local` or `192.168.31.226`) without restarting the server.

---

## 🎮 Controls & Presets

### Keyboard Shortcuts

| Key | Action | Notes |
|---|---|---|
| `W` / `S` or `↑` / `↓` | Forward / Backward | Combine with `A`/`D` for 45° diagonal strafing |
| `A` / `D` or `←` / `→` | Strafe Left / Right | True omnidirectional Mecanum translation |
| `Q` / `E` | Rotate CCW / CW | Independent spin rate slider |
| `Space` | **Emergency Stop (E-STOP)** | Immediately zeroes all 4 motors and clears inputs |

### Calibrated 5-DOF Arm Presets

| Preset | ID 1 Gripper | ID 3 Wrist | ID 4 Elbow | ID 5 Shoulder | ID 6 Base | Use Case |
|---|---:|---:|---:|---:|---:|---|
| **Home (`home`)** | `0°` | `88°` | `-60°` | `50°` | `0°` | Stock default cruise pose `(0, 6, 18)` |
| **Forward (`forward`)** | `0°` | `86°` | `-21°` | `-36°` | `0°` | Level forward inspection view |
| **Pick (`pick`)** | `40°` | `70°` | `-16°` | `-73°` | `0°` | Low reach with open gripper |
| **Tuck (`tuck`)** | `0°` | `72°` | `-82°` | `65°` | `0°` | Compact folded driving stance |

---

## ⚙️ Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `MASTERPI_HOST` | `raspberrypi.local` | MasterPi hostname or LAN IP |
| `MASTERPI_FALLBACK_HOST` | `192.168.31.226` | Fallback LAN IP |
| `MASTERPI_RPC_PORT` | `9030` | Official MasterPi JSON-RPC port |
| `MASTERPI_MJPG_PORT` | `8080` | Official MasterPi MJPEG server port |
| `MASTERPI_RPC_TIMEOUT` | `2.5` | Per-call RPC timeout (seconds) |
| `MASTERPI_WATCHDOG_TIMEOUT` | `0.65` | Dead-man auto-stop timeout (seconds) |
| `MASTERPI_MAX_MOTOR_DUTY` | `95` | Hardware motor duty safety cap (`0–100`) |

---

## 📡 API Reference

| Endpoint | Purpose |
|---|---|
| `WS /ws/video` | Low-latency binary JPEG frame stream for `<canvas>` rendering |
| `GET /api/video/stream` | Standard RFC `multipart/x-mixed-replace` MJPEG stream |
| `GET /api/video/snapshot` | Zero-latency latest JPEG frame snapshot |
| `GET /api/video/stats` | Live stream health, FPS, bitrate (`KB/s`), resolution, client count |
| `POST /api/video/reconnect` | Force upstream `VideoHub` reconnection |
| `GET /api/status` | Live robot connection, battery voltage, sonar distance, duties & video stats |
| `POST /api/drive` | Omnidirectional chassis control `{vx, vy, omega, speed, drive_mode}` (`4wd` staggered / `2wd` eco) |
| `POST /api/stop` | Immediate stop for all 4 Mecanum motors |
| `POST /api/arm/servos` | Set target angles `{servos: {1: 0, ...}, duration_ms: 450}` |
| `POST /api/arm/preset` | Trigger a calibrated pose `{preset: "home" \| "forward" \| "pick" \| "tuck"}` |
| `POST /api/rgb` | Control ultrasonic RGB LEDs `{mode: "solid" \| "symphony", r, g, b, index}` |
| `POST /api/config` | Dynamically update target robot host `{host: "..."}` |

---

## 📁 Project Structure

```text
masterpi-controller/
├── app/
│   ├── config.py          # Runtime settings, safety caps & ArmIK-calibrated presets
│   ├── robot_client.py    # Async JSON-RPC client, Mecanum mixing, soft-start ramp & watchdog
│   ├── video_hub.py       # Single-TCP raw stream distributor with live FPS/bitrate telemetry
│   └── main.py            # FastAPI routes, WebSocket video streamer & static asset mount
├── static/
│   ├── index.html         # Cockpit layout
│   ├── styles.css         # Dark tactical HUD & responsive mobile styling
│   └── app.js             # Virtual joystick, keyboard drive, Canvas FPV/recorder & telemetry
├── docs/
│   └── screenshot.png     # Web cockpit interface preview
├── pyproject.toml         # Python dependencies & uv config
├── README.md              # English documentation
├── README_ZH.md           # Simplified Chinese documentation
└── LICENSE                # MIT License
```

---

## 🔋 Power & Hardware Safety Tips

On the Raspberry Pi 5 edition of MasterPi, the Pi 5, cooling fan, 5 metal-gear servos, and 4 DC motors share **two 18650 Li-ion cells in series (2S)**:
- **Keep Batteries Charged**: A full 2S pack reads `8.3–8.4V` idle; below `7.5V`, simultaneous 4-wheel acceleration can trigger Pi 5 undervoltage (`Undervoltage detected`) or battery protection cutoff;
- **Avoid Servo Mechanical Stall**: Do not drive Gripper (`ID 1`) or Wrist (`ID 3`) continuously against physical hard stops — stalled servos draw 1A–1.5A+ continuously and can trip overcurrent protection when combined with motor startup;
- **Start in Eco Speed**: The default `35%` soft-start speed provides smooth indoor control with minimal current spikes; scale up once batteries are fully charged.

---

## 🗺 Roadmap

- [x] Zero-conflict JSON-RPC + MJPEG web controller
- [x] `VideoHub` single-connection fan-out + WebSocket `<canvas>` FPV + rotate/mirror/record/gallery
- [x] Motor soft-start ramp, reversal zero-crossing dead-time & 0.65s dead-man watchdog
- [ ] 3D Inverse Kinematics (XYZ + pitch) interactive arm control with reachability checks
- [ ] Ultrasonic forward collision prevention (AEB auto-braking toggle)
- [ ] Gamepad API controller support & custom action sequence recording/playback
- [ ] Multimodal VLM Embodied Agent (natural-language active vision search & semantic pick-and-place)
- [ ] One-click Raspberry Pi 5 native deployment (`systemd` autostart)

---

## 📄 License

Distributed under the [MIT License](LICENSE).
