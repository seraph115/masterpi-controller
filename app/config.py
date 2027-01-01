import os
from dataclasses import dataclass


@dataclass
class Settings:
    robot_host: str = os.getenv("MASTERPI_HOST", "raspberrypi.local")
    fallback_host: str = os.getenv("MASTERPI_FALLBACK_HOST", "192.168.31.226")
    rpc_port: int = int(os.getenv("MASTERPI_RPC_PORT", "9030"))
    mjpg_port: int = int(os.getenv("MASTERPI_MJPG_PORT", "8080"))
    rpc_timeout: float = float(os.getenv("MASTERPI_RPC_TIMEOUT", "2.5"))
    watchdog_timeout: float = float(os.getenv("MASTERPI_WATCHDOG_TIMEOUT", "0.65"))
    max_motor_duty: int = int(os.getenv("MASTERPI_MAX_MOTOR_DUTY", "95"))
    # Mecanum geometry matching /home/pi/MasterPi/masterpi_sdk/common_sdk/common/mecanum.py
    chassis_a: float = 67.0
    chassis_b: float = 59.0


# Calibrated 5-DOF arm presets converted from MasterPi's ArmIK / hardware_test pulses
# Mapping in rpc_server.py SetPWMServo: pulse = 1500 - angle * (1000 / 90) + deviation
ARM_PRESETS: dict[str, dict[str, object]] = {
    "home": {
        "label": "巡航归位",
        "description": "官方初始姿态 (0, 6, 18)",
        "duration_ms": 900,
        "servos": {1: 0, 3: 88, 4: -60, 5: 50, 6: 0},
    },
    "forward": {
        "label": "前视观察",
        "description": "摄像头水平前看 (0, 15, 10)",
        "duration_ms": 900,
        "servos": {1: 0, 3: 86, 4: -21, 5: -36, 6: 0},
    },
    "pick": {
        "label": "低位准备",
        "description": "低位前探姿态 (0, 16, 2)",
        "duration_ms": 1100,
        "servos": {1: 25, 3: 70, 4: -16, 5: -73, 6: 0},
    },
    "tuck": {
        "label": "收纳待机",
        "description": "紧凑折叠姿态，适合移动",
        "duration_ms": 900,
        "servos": {1: 0, 3: 72, 4: -82, 5: 65, 6: 0},
    },
}

# Safe joint angle bounds verified against /home/pi/MasterPi/action_groups/*.d6a & hardware_test.py
# Prevents mechanical hard-stop stalling (which draws 1-1.5A+ continuous current and trips Pi 5 power)
SERVO_META: dict[int, dict[str, object]] = {
    1: {"name": "夹爪开合", "en": "Gripper", "min": -45, "max": 27, "default": 0},
    3: {"name": "腕部俯仰", "en": "Wrist Pitch", "min": 0, "max": 90, "default": 88},
    4: {"name": "肘部关节", "en": "Elbow", "min": -90, "max": 0, "default": -60},
    5: {"name": "大臂肩部", "en": "Shoulder", "min": -78, "max": 75, "default": 50},
    6: {"name": "云台底座", "en": "Base Yaw", "min": -90, "max": 85, "default": 0},
}
