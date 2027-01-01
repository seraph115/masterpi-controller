<div align="center">

# 🤖 MasterPi Web Controller

**面向幻尔科技（Hiwonder）MasterPi 树莓派 5 版的现代网页端机器人操控台**

*低延迟 WebSocket FPV 图传 · 360° 麦克纳姆轮软启动控制 · 5 自由度机械臂精控 · 实时遥测与安全护栏*

[English](README.md) | **简体中文**

[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Async%20Backend-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Hardware](https://img.shields.io/badge/Hardware-Raspberry%20Pi%205%20%7C%20MasterPi-C51A4A?style=flat-square&logo=raspberrypi&logoColor=white)](https://wiki.hiwonder.com/projects/MasterPi/en/latest/docs/index.html)
[![Protocol](https://img.shields.io/badge/Video-WebSocket%20%2B%20MJPEG-22D3EE?style=flat-square)](#-系统架构)
[![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

[核心特性](#-核心特性) · [系统架构](#-系统架构) · [快速开始](#-快速开始) · [键位与操控](#-键位与操控指南) · [接口文档](#-api-参考) · [硬件安全提示](#-硬件供电与安全建议) · [路线图](#-roadmap)

<br />

<img src="docs/screenshot.png" alt="MasterPi Web Controller Cockpit" width="100%" />

<sub>深色机器人遥测驾驶舱：集成实时 FPV 图传 HUD、360° 触屏虚拟摇杆、键盘操控、5 自由度机械臂预设/微调、超声波 RGB 与实时电量/测距监控</sub>

</div>

---

## ✨ 核心特性

### 1. 零冲突桥接架构（Zero-Conflict Bridge）
- 直接对接树莓派 5 上原生运行的 `masterpi.service`（**JSON-RPC `:9030`** + **MJPEG `:8080`**），**无需停用官方服务**，也不影响官方手机 App 使用；
- 内置 `trust_env=False` 局域网直连策略，避免本机 HTTP/SOCKS 代理劫持局域网机器人通信。

### 2. 自研 `VideoHub` 低延迟实时图传引擎
- **单连接多端广播**：后端使用原生 `asyncio` IPv4 TCP 与小车 `:8080` 建立**唯一持久连接**，解析完整 JPEG 帧（`FFD8..FFD9`）后零拷贝广播给任意数量的电脑/手机/平板，不增加树莓派 5 额外负载，同时彻底规避官方 `mjpg_server.py` 非标准 HTTP/1.0 分帧导致的浏览器卡顿问题；
- **双协议输出**：默认提供低延迟 **WebSocket 二进制图传（`/ws/video`）** 配合 `<canvas>` 渲染（实测局域网稳定 **~18 FPS @ 640×480**），同时保留标准 RFC 兼容的 MJPEG 流（`/api/video/stream`）供 VLC/OBS 等第三方工具接入；
- **专业 FPV 工具栏**：实时显示 FPS / 码率（KB/s）/ 分辨率 HUD，支持 **0°/90°/180°/270° 画面旋转、水平镜像、准星叠加、全屏模式、浏览器端一键录屏（`.webm`）与抓拍画廊**；小车重启或网络抖动时自动重连。

### 3. 全向麦轮控制 & 硬件级供电保护
- **360° 全向操控**：支持触屏/鼠标虚拟摇杆、8 向 + 原地旋转按键板，以及 `WASD / QE / Space` 键盘驾驶；
- **前轴优先·分轴错峰软启动 & 2WD 省电切换**：从静止起步时先启动前轴（`M1+M2`，`0–180ms`）建立反电动势后再切入后轴（`M3+M4`），换向强制经过 `0` 停顿 `90ms` 死区，并提供 **`4WD 错峰四驱 / 2WD 前驱省电`** 一键切换，大幅削减起步峰值电流，保护 2S 18650 电池与树莓派 5 供电轨；
- **多重防失控护栏**：服务端 **0.65s 死人开关看门狗（Dead-Man Watchdog）**（心跳超时自动停车）+ 前端窗口失焦/切后台自动急停 + 空格键 `Space` 一键急停。

### 4. 5 自由度机械臂 & 遥测氛围灯
- **精确偏差补偿**：控制指令自动叠加小车内标定的 `Deviation.yaml` 舵机偏差，支持 `ID 1/3/4/5/6` 独立滑动与 `±5°` 步进微调；
- **4 组 `ArmIK` 标定姿态**：一键切换 **巡航归位**、**前视观察**、**低位准备**、**收纳待机** 及夹爪快捷张合；
- **实时遥测与 RGB**：持续监测 2S 锂电电压（`≤7.6V` 黄色预警 / `≤7.35V` 红色欠压告警）与超声波距离（`<30cm` 预警 / `<15cm` 危险），支持超声波双灯纯色与幻彩呼吸模式。

---

## 🏗 系统架构

```mermaid
flowchart LR
    subgraph Client["🌐 浏览器操控台 (Mac / iPad / Phone)"]
        UI["FPV Canvas HUD<br/>旋转 · 镜像 · 录屏 · 抓拍"]
        CTRL["操控输入<br/>虚拟摇杆 · 键盘 · 机械臂 · RGB"]
    end

    subgraph Server["⚡ FastAPI 控制网关 (masterpi-controller)"]
        VH["VideoHub 共享分发中心<br/>单 TCP 拉流 · 帧缓存 · 自动重连"]
        RC["MasterPiClient<br/>麦轮运动学 · 软启动斜坡 · 0.65s 看门狗"]
    end

    subgraph Robot["🤖 Hiwonder MasterPi (Raspberry Pi 5)"]
        MJPG["mjpg_server.py :8080<br/>/dev/video0 (640×480)"]
        RPC["rpc_server.py :9030<br/>MasterPi.py"]
        MCU["Cortex-M3 扩展板 (/dev/ttyAMA0)<br/>4×麦轮电机 · 5×PWM舵机 · 超声波 · 电池ADC"]
    end

    UI <-->|"WS /ws/video (Binary JPEG)"| VH
    CTRL <-->|"REST /api/drive · /api/arm · /api/status"| RC
    VH <-->|"Raw TCP HTTP/1.0"| MJPG
    RC <-->|"JSON-RPC 2.0"| RPC
    RPC <--> MCU
```

---

## 🚀 快速开始

### 前置条件
- **本地控制端**：Python `3.10+`、[`uv`](https://docs.astral.sh/uv/)（或 `pip`）
- **MasterPi 小车**：已切换至 STA 局域网模式，与控制端处于同一 Wi-Fi，且官方 `masterpi.service` 正常运行（默认主机名 `raspberrypi.local`）

### 安装与启动

```bash
# 1. 克隆项目
git clone https://github.com/seraph115/masterpi-controller.git
cd masterpi-controller

# 2. 安装依赖并启动服务（自动创建虚拟环境）
uv sync
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

启动后即可访问：
- **本机浏览器**：http://localhost:8000
- **同一 Wi-Fi 手机 / iPad**：`http://<你的电脑局域网IP>:8000`

> 💡 顶部状态栏支持随时切换目标主机名或 IP（例如 `raspberrypi.local` 或 `192.168.31.226`），无需重启服务。

---

## 🎮 键位与操控指南

### 键盘快捷键

| 按键 | 功能 | 说明 |
|---|---|---|
| `W` / `S` 或 `↑` / `↓` | 前进 / 后退 | 支持与 `A`/`D` 组合实现 45° 斜向平移 |
| `A` / `D` 或 `←` / `→` | 左横移 / 右横移 | 麦克纳姆轮全向侧移 |
| `Q` / `E` | 原地逆时针左旋 / 顺时针右旋 | 旋转速率独立可调 |
| `Space` | **紧急停止（E-STOP）** | 立即归零全部 4 路电机并清空按键状态 |

### 机械臂内置标定姿态

| 预设名称 | ID 1 夹爪 | ID 3 腕部 | ID 4 肘部 | ID 5 大臂 | ID 6 底座 | 适用场景 |
|---|---:|---:|---:|---:|---:|---|
| **巡航归位 (`home`)** | `0°` | `88°` | `-60°` | `50°` | `0°` | 官方初始姿态 `(0, 6, 18)` |
| **前视观察 (`forward`)** | `0°` | `86°` | `-21°` | `-36°` | `0°` | 摄像头水平前探侦察 |
| **低位准备 (`pick`)** | `40°` | `70°` | `-16°` | `-73°` | `0°` | 夹爪张开接近桌面物体 |
| **收纳待机 (`tuck`)** | `0°` | `72°` | `-82°` | `65°` | `0°` | 紧凑折叠，重心更稳 |

---

## ⚙️ 环境变量配置

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `MASTERPI_HOST` | `raspberrypi.local` | MasterPi 局域网主机名或 IP |
| `MASTERPI_FALLBACK_HOST` | `192.168.31.226` | 备用局域网 IP |
| `MASTERPI_RPC_PORT` | `9030` | 小车 JSON-RPC 控制端口 |
| `MASTERPI_MJPG_PORT` | `8080` | 小车 MJPEG 图传端口 |
| `MASTERPI_RPC_TIMEOUT` | `2.5` | 单次 RPC 请求超时时间（秒） |
| `MASTERPI_WATCHDOG_TIMEOUT` | `0.65` | 底盘无心跳自动停车超时（秒） |
| `MASTERPI_MAX_MOTOR_DUTY` | `95` | 电机最大占空比安全上限（`0–100`） |

---

## 📡 API 参考

| 协议与路径 | 用途 |
|---|---|
| `WS /ws/video` | 低延迟二进制 JPEG 视频流（供 `<canvas>` 渲染） |
| `GET /api/video/stream` | RFC 标准 `multipart/x-mixed-replace` MJPEG 兼容流 |
| `GET /api/video/snapshot` | 零延迟获取当前帧 JPEG 抓拍 |
| `GET /api/video/stats` | 获取图传状态、实时 FPS、码率、分辨率与在线客户端数 |
| `POST /api/video/reconnect` | 手动触发 `VideoHub` 重连上游图传 |
| `GET /api/status` | 获取小车在线状态、电池电压、超声波距离、电机状态与图传指标 |
| `POST /api/drive` | 全向底盘速度控制 `{vx, vy, omega, speed, drive_mode}`（支持 `4wd` 错峰 / `2wd` 前驱省电） |
| `POST /api/stop` | 紧急停止全部 4 路电机 |
| `POST /api/arm/servos` | 控制指定舵机角度 `{servos: {1: 0, ...}, duration_ms: 450}` |
| `POST /api/arm/preset` | 执行标定预设姿态 `{preset: "home" \| "forward" \| "pick" \| "tuck"}` |
| `POST /api/rgb` | 控制超声波双 RGB 灯 `{mode: "solid" \| "symphony", r, g, b, index}` |
| `POST /api/config` | 动态切换目标小车主机地址 `{host: "..."}` |

---

## 📁 目录结构

```text
masterpi-controller/
├── app/
│   ├── config.py          # 运行参数、安全限幅与 ArmIK 标定预设
│   ├── robot_client.py    # 异步 JSON-RPC 客户端、麦轮逆解、软启动斜坡与看门狗
│   ├── video_hub.py       # 原生 TCP 单连接图传分发中心与 FPS/码率统计
│   └── main.py            # FastAPI 路由、WebSocket 视频推送与静态资源挂载
├── static/
│   ├── index.html         # 操控台页面结构
│   ├── styles.css         # 深色战术 HUD 样式与响应式布局
│   └── app.js             # 虚拟摇杆、键盘操控、Canvas 渲染/录屏与遥测轮询
├── docs/
│   └── screenshot.png     # 操控台界面预览图
├── pyproject.toml         # Python 依赖与 uv 项目配置
├── README.md              # 英文文档
├── README_ZH.md           # 简体中文文档
└── LICENSE                # MIT 开源协议
```

---

## 🔋 硬件供电与安全建议

在 Raspberry Pi 5 版本的 MasterPi 上，主控、散热风扇、5 个金属舵机和 4 个直流电机共用 **2 节串联 18650 锂电池**，建议注意以下实测经验：
- **保持电量充足**：满电空载电压约 `8.3–8.4V`；当电量低于 `7.5V` 时 4 轮同时加速容易触发 Pi 5 欠压（`Undervoltage detected`）或电池保护板切断供电，请及时充电；
- **避免舵机机械堵转**：夹爪（`ID 1`）与腕部（`ID 3`）不要长时间拉至机械硬限位，堵转电流叠加电机启动极易拉低总压；
- **起步先用低速档**：默认 `35%` 软启动速度适合桌面/室内平稳测试，电量充足时再按需拉高。

---

## 🗺 Roadmap

- [x] 原生 JSON-RPC + MJPEG 零冲突网页操控台
- [x] `VideoHub` 单连接共享分发 + WebSocket `<canvas>` 低延迟图传 + 旋转/镜像/录屏/抓拍画廊
- [x] 底盘斜坡软启动、换向过零保护与死人开关看门狗
- [ ] 机械臂 3D 逆运动学（XYZ + 俯仰角）直控面板与安全工作空间校验
- [ ] 超声波前向自动防撞（AEB 紧急制动开关）
- [ ] 蓝牙游戏手柄（Gamepad API）直连与自定义动作序列录制回放
- [ ] 多模态视觉大模型（VLM）具身 Agent：自然语言主动视觉寻物与看图抓取
- [ ] 树莓派 5 本机一键部署脚本（`systemd` 开机自启）

---

## 📄 License

本项目基于 [MIT License](LICENSE) 开源。
