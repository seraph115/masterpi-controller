// MasterPi Web Cockpit Frontend Controller

const state = {
  servosMeta: {},
  servoAngles: { 1: 0, 3: 88, 4: -60, 5: 50, 6: 0 },
  presets: {},
  speed: 55,
  spin: 50,
  driveVector: { vx: 0, vy: 0, omega: 0 },
  joyVector: { vx: 0, vy: 0 },
  padVector: { vx: 0, vy: 0, omega: 0 },
  keysDown: new Set(),
  driveTimer: null,
  driveInFlight: false,
  wasMoving: false,
  servoThrottleTimers: new Map(),
};

const els = {
  connDot: document.getElementById("connDot"),
  connText: document.getElementById("connText"),
  latencyBadge: document.getElementById("latencyBadge"),
  hostForm: document.getElementById("hostForm"),
  hostInput: document.getElementById("hostInput"),
  batteryPill: document.getElementById("batteryPill"),
  batteryValue: document.getElementById("batteryValue"),
  batteryFill: document.getElementById("batteryFill"),
  sonarPill: document.getElementById("sonarPill"),
  sonarValue: document.getElementById("sonarValue"),
  estopBtn: document.getElementById("estopBtn"),
  videoStream: document.getElementById("videoStream"),
  videoPlaceholder: document.getElementById("videoPlaceholder"),
  crosshairBtn: document.getElementById("crosshairBtn"),
  hudCrosshair: document.getElementById("hudCrosshair"),
  snapshotBtn: document.getElementById("snapshotBtn"),
  reconnectVideoBtn: document.getElementById("reconnectVideoBtn"),
  motorDutyReadout: document.getElementById("motorDutyReadout"),
  hudVector: document.getElementById("hudVector"),
  hudSonar: document.getElementById("hudSonar"),
  joystickBase: document.getElementById("joystickBase"),
  joystickKnob: document.getElementById("joystickKnob"),
  padStopBtn: document.getElementById("padStopBtn"),
  speedSlider: document.getElementById("speedSlider"),
  speedValue: document.getElementById("speedValue"),
  spinSlider: document.getElementById("spinSlider"),
  spinValue: document.getElementById("spinValue"),
  durationInput: document.getElementById("durationInput"),
  presetGrid: document.getElementById("presetGrid"),
  servoList: document.getElementById("servoList"),
  symphonyBtn: document.getElementById("symphonyBtn"),
  rgbPicker: document.getElementById("rgbPicker"),
  applyRgbBtn: document.getElementById("applyRgbBtn"),
  logFeed: document.getElementById("logFeed"),
  clearLogBtn: document.getElementById("clearLogBtn"),
};

function addLog(msg, level = "info") {
  const now = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const line = document.createElement("div");
  line.className = `log-line ${level}`;
  line.textContent = `[${now}] ${msg}`;
  els.logFeed.prepend(line);
  while (els.logFeed.children.length > 50) {
    els.logFeed.removeChild(els.logFeed.lastChild);
  }
}

async function apiPost(url, body = {}) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.detail || `HTTP ${resp.status}`);
  }
  return data;
}

/* ==================== Drive & Kinematics ==================== */

function computeCombinedVector() {
  let vx = state.joyVector.vx + state.padVector.vx;
  let vy = state.joyVector.vy + state.padVector.vy;
  let omega = state.padVector.omega;

  if (state.keysDown.has("w") || state.keysDown.has("arrowup")) vy += 1;
  if (state.keysDown.has("s") || state.keysDown.has("arrowdown")) vy -= 1;
  if (state.keysDown.has("d") || state.keysDown.has("arrowright")) vx += 1;
  if (state.keysDown.has("a") || state.keysDown.has("arrowleft")) vx -= 1;
  if (state.keysDown.has("q")) omega += 1;
  if (state.keysDown.has("e")) omega -= 1;

  // Normalize diagonal translation
  const mag = Math.hypot(vx, vy);
  if (mag > 1) {
    vx /= mag;
    vy /= mag;
  }
  omega = Math.max(-1, Math.min(1, omega));
  const spinRatio = state.spin / Math.max(1, state.speed);
  const scaledOmega = Math.max(-1, Math.min(1, omega * spinRatio));

  return {
    vx: Math.abs(vx) < 0.06 ? 0 : Number(vx.toFixed(2)),
    vy: Math.abs(vy) < 0.06 ? 0 : Number(vy.toFixed(2)),
    omega: Math.abs(scaledOmega) < 0.06 ? 0 : Number(scaledOmega.toFixed(2)),
  };
}

function updateVectorHud(vec, duties = null) {
  els.hudVector.textContent = `VX: ${vec.vx.toFixed(2)}  VY: ${vec.vy.toFixed(2)}  ω: ${vec.omega.toFixed(2)}`;
  if (duties) {
    els.motorDutyReadout.textContent = `M1:${duties[0]} M2:${duties[1]} M3:${duties[2]} M4:${duties[3]}`;
  }
}

async function sendDriveTick(force = false) {
  const vec = computeCombinedVector();
  const isMoving = vec.vx !== 0 || vec.vy !== 0 || vec.omega !== 0;
  state.driveVector = vec;
  updateVectorHud(vec);

  if (!isMoving) {
    if (state.wasMoving || force) {
      state.wasMoving = false;
      try {
        const res = await apiPost("/api/stop");
        updateVectorHud(vec, res.duties);
      } catch (err) {
        addLog(`停止失败: ${err.message}`, "err");
      }
    }
    return;
  }

  if (state.driveInFlight) return;
  state.driveInFlight = true;
  state.wasMoving = true;
  try {
    const res = await apiPost("/api/drive", {
      vx: vec.vx,
      vy: vec.vy,
      omega: vec.omega,
      speed: state.speed,
    });
    updateVectorHud(vec, res.duties);
  } catch (err) {
    addLog(`底盘控制失败: ${err.message}`, "err");
  } finally {
    state.driveInFlight = false;
  }
}

function ensureDriveLoop() {
  if (!state.driveTimer) {
    state.driveTimer = setInterval(() => sendDriveTick(false), 160);
  }
  sendDriveTick(false);
}

async function emergencyStop(reason = "急停已触发") {
  state.keysDown.clear();
  state.joyVector = { vx: 0, vy: 0 };
  state.padVector = { vx: 0, vy: 0, omega: 0 };
  state.wasMoving = false;
  resetJoystickVisual();
  document.querySelectorAll(".pad-btn.pressed").forEach((b) => b.classList.remove("pressed"));
  updateVectorHud({ vx: 0, vy: 0, omega: 0 }, [0, 0, 0, 0]);
  try {
    await apiPost("/api/stop");
    addLog(reason, "warn");
  } catch (err) {
    addLog(`急停发送失败: ${err.message}`, "err");
  }
}

/* ==================== Virtual Joystick ==================== */

let joyPointerId = null;

function resetJoystickVisual() {
  els.joystickKnob.style.transform = "translate(0px, 0px)";
}

function updateJoystickFromPointer(e) {
  const rect = els.joystickBase.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxR = rect.width * 0.36;

  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > maxR) {
    dx = (dx / dist) * maxR;
    dy = (dy / dist) * maxR;
  }
  els.joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;

  state.joyVector = {
    vx: dx / maxR,
    vy: -dy / maxR, // up is +vy
  };
  ensureDriveLoop();
}

els.joystickBase.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  joyPointerId = e.pointerId;
  els.joystickBase.setPointerCapture(e.pointerId);
  updateJoystickFromPointer(e);
});

els.joystickBase.addEventListener("pointermove", (e) => {
  if (joyPointerId !== e.pointerId) return;
  e.preventDefault();
  updateJoystickFromPointer(e);
});

function releaseJoystick(e) {
  if (joyPointerId !== e.pointerId) return;
  joyPointerId = null;
  state.joyVector = { vx: 0, vy: 0 };
  resetJoystickVisual();
  sendDriveTick(true);
}
els.joystickBase.addEventListener("pointerup", releaseJoystick);
els.joystickBase.addEventListener("pointercancel", releaseJoystick);

/* ==================== D-Pad & Spin Buttons ==================== */

document.querySelectorAll(".pad-btn[data-vx]").forEach((btn) => {
  const startPad = (e) => {
    e.preventDefault();
    btn.classList.add("pressed");
    state.padVector = {
      vx: Number(btn.dataset.vx),
      vy: Number(btn.dataset.vy),
      omega: Number(btn.dataset.omega),
    };
    ensureDriveLoop();
  };
  const endPad = (e) => {
    e.preventDefault();
    btn.classList.remove("pressed");
    state.padVector = { vx: 0, vy: 0, omega: 0 };
    sendDriveTick(true);
  };
  btn.addEventListener("pointerdown", startPad);
  btn.addEventListener("pointerup", endPad);
  btn.addEventListener("pointerleave", (e) => {
    if (btn.classList.contains("pressed")) endPad(e);
  });
  btn.addEventListener("pointercancel", endPad);
});

els.padStopBtn.addEventListener("click", () => emergencyStop("底盘手动停止"));
els.estopBtn.addEventListener("click", () => emergencyStop("已执行紧急停止 (E-STOP)"));

/* ==================== Keyboard Driving ==================== */

const DRIVE_KEYS = new Set(["w", "a", "s", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright"]);

function isTypingInInput(target) {
  return target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function syncKeyHighlights() {
  document.querySelectorAll(".pad-btn[data-key]").forEach((btn) => {
    btn.classList.toggle("pressed", state.keysDown.has(btn.dataset.key));
  });
}

window.addEventListener("keydown", (e) => {
  if (isTypingInInput(e.target)) return;
  const k = e.key.toLowerCase();
  if (e.code === "Space") {
    e.preventDefault();
    emergencyStop("快捷键 Space 急停");
    return;
  }
  if (DRIVE_KEYS.has(k)) {
    e.preventDefault();
    if (!state.keysDown.has(k)) {
      state.keysDown.add(k);
      syncKeyHighlights();
      ensureDriveLoop();
    }
  }
});

window.addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  if (state.keysDown.has(k)) {
    state.keysDown.delete(k);
    syncKeyHighlights();
    sendDriveTick(true);
  }
});

window.addEventListener("blur", () => {
  if (state.wasMoving || state.keysDown.size > 0) {
    emergencyStop("窗口失焦，安全自动停车");
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.wasMoving) {
    emergencyStop("页面切后台，安全自动停车");
  }
});

/* ==================== Speed Sliders ==================== */

els.speedSlider.addEventListener("input", () => {
  state.speed = Number(els.speedSlider.value);
  els.speedValue.textContent = `${state.speed}%`;
});

els.spinSlider.addEventListener("input", () => {
  state.spin = Number(els.spinSlider.value);
  els.spinValue.textContent = `${state.spin}%`;
});

/* ==================== 5-DOF Robotic Arm ==================== */

function renderServoControls() {
  els.servoList.innerHTML = "";
  const order = [1, 3, 4, 5, 6];
  for (const sid of order) {
    const meta = state.servosMeta[sid] || { name: `舵机 ${sid}`, min: -90, max: 90, default: 0 };
    const val = state.servoAngles[sid] ?? meta.default;

    const row = document.createElement("div");
    row.className = "servo-row";
    row.innerHTML = `
      <div class="servo-top">
        <div>
          <span class="servo-id">ID ${sid}</span>
          <span class="servo-name">${meta.name}</span>
        </div>
        <span class="servo-angle" id="servoVal-${sid}">${val}°</span>
      </div>
      <div class="servo-controls">
        <button class="nudge-btn" data-sid="${sid}" data-delta="-5" type="button">-</button>
        <input type="range" id="servoRange-${sid}" data-sid="${sid}" min="${meta.min}" max="${meta.max}" step="1" value="${val}" />
        <button class="nudge-btn" data-sid="${sid}" data-delta="5" type="button">+</button>
      </div>
    `;
    els.servoList.appendChild(row);
  }

  els.servoList.querySelectorAll('input[type="range"]').forEach((slider) => {
    slider.addEventListener("input", () => {
      const sid = Number(slider.dataset.sid);
      const angle = Number(slider.value);
      updateServoUi(sid, angle);
      scheduleServoSend(sid, angle, 220);
    });
  });

  els.servoList.querySelectorAll(".nudge-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = Number(btn.dataset.sid);
      const delta = Number(btn.dataset.delta);
      const meta = state.servosMeta[sid];
      const next = Math.max(meta.min, Math.min(meta.max, (state.servoAngles[sid] ?? 0) + delta));
      updateServoUi(sid, next);
      sendServos({ [sid]: next }, Number(els.durationInput.value) || 350);
    });
  });
}

function updateServoUi(sid, angle) {
  state.servoAngles[sid] = angle;
  const valEl = document.getElementById(`servoVal-${sid}`);
  const rangeEl = document.getElementById(`servoRange-${sid}`);
  if (valEl) valEl.textContent = `${angle}°`;
  if (rangeEl) rangeEl.value = String(angle);
}

function scheduleServoSend(sid, angle, durationMs) {
  if (state.servoThrottleTimers.has(sid)) {
    clearTimeout(state.servoThrottleTimers.get(sid));
  }
  const t = setTimeout(() => {
    state.servoThrottleTimers.delete(sid);
    sendServos({ [sid]: angle }, durationMs);
  }, 80);
  state.servoThrottleTimers.set(sid, t);
}

async function sendServos(servosObj, durationMs) {
  try {
    const res = await apiPost("/api/arm/servos", {
      servos: servosObj,
      duration_ms: durationMs,
    });
    if (res.servos) {
      Object.entries(res.servos).forEach(([id, val]) => updateServoUi(Number(id), Number(val)));
    }
    const desc = Object.entries(servosObj).map(([k, v]) => `S${k}:${v}°`).join(" ");
    addLog(`机械臂 ${desc} (${durationMs}ms)`, "ok");
  } catch (err) {
    addLog(`机械臂控制失败: ${err.message}`, "err");
  }
}

els.presetGrid.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const preset = btn.dataset.preset;
    els.presetGrid.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    try {
      const res = await apiPost("/api/arm/preset", { preset });
      if (res.servos) {
        Object.entries(res.servos).forEach(([id, val]) => updateServoUi(Number(id), Number(val)));
      }
      addLog(`执行预设姿态: ${btn.querySelector("strong").textContent}`, "ok");
    } catch (err) {
      addLog(`预设执行失败: ${err.message}`, "err");
    }
  });
});

document.querySelectorAll("[data-gripper]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const angle = Number(btn.dataset.gripper);
    updateServoUi(1, angle);
    sendServos({ 1: angle }, 350);
  });
});

/* ==================== Ultrasonic RGB ==================== */

async function sendRgb(mode, r = 0, g = 0, b = 0) {
  try {
    await apiPost("/api/rgb", { mode, r, g, b, index: 0 });
    addLog(mode === "symphony" ? "超声波 RGB: 幻彩呼吸模式" : `超声波 RGB: (${r}, ${g}, ${b})`, "ok");
  } catch (err) {
    addLog(`RGB 控制失败: ${err.message}`, "err");
  }
}

document.querySelectorAll(".swatch").forEach((btn) => {
  btn.addEventListener("click", () => {
    const [r, g, b] = btn.dataset.rgb.split(",").map(Number);
    sendRgb("solid", r, g, b);
  });
});

els.applyRgbBtn.addEventListener("click", () => {
  const hex = els.rgbPicker.value.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  sendRgb("solid", r, g, b);
});

els.symphonyBtn.addEventListener("click", () => sendRgb("symphony"));

/* ==================== Camera Controls ==================== */

function reconnectVideo() {
  els.videoPlaceholder.classList.add("hidden");
  els.videoStream.src = `/api/video/stream?t=${Date.now()}`;
  addLog("正在重新连接摄像头图传...", "info");
}

els.videoStream.addEventListener("error", () => {
  els.videoPlaceholder.classList.remove("hidden");
});
els.videoStream.addEventListener("load", () => {
  els.videoPlaceholder.classList.add("hidden");
});

els.reconnectVideoBtn.addEventListener("click", reconnectVideo);

els.crosshairBtn.addEventListener("click", () => {
  const active = els.crosshairBtn.classList.toggle("active");
  els.hudCrosshair.classList.toggle("hidden", !active);
});

els.snapshotBtn.addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = `/api/video/snapshot?t=${Date.now()}`;
  a.download = `masterpi-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  addLog("已触发抓拍下载", "ok");
});

/* ==================== Host Config & Telemetry ==================== */

els.hostForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const host = els.hostInput.value.trim();
  if (!host) return;
  try {
    await apiPost("/api/config", { host });
    addLog(`目标地址已切换为 ${host}`, "ok");
    reconnectVideo();
    pollStatus();
  } catch (err) {
    addLog(`切换地址失败: ${err.message}`, "err");
  }
});

els.clearLogBtn.addEventListener("click", () => {
  els.logFeed.innerHTML = "";
});

async function pollStatus() {
  try {
    const resp = await fetch("/api/status");
    const data = await resp.json();

    els.connDot.className = `status-dot ${data.connected ? "online" : "offline"}`;
    els.connText.textContent = data.connected ? "在线" : "离线";
    els.latencyBadge.textContent = data.latency_ms != null ? `${data.latency_ms} ms` : "-- ms";

    if (data.battery_v != null) {
      els.batteryValue.textContent = `${data.battery_v.toFixed(2)} V`;
      const pct = data.battery_pct ?? 0;
      els.batteryFill.style.width = `${pct}%`;
      els.batteryFill.style.background = data.battery_low ? "var(--danger)" : pct < 35 ? "var(--warn)" : "var(--ok)";
      els.batteryPill.classList.toggle("danger", Boolean(data.battery_low));
      els.batteryPill.classList.toggle("warn", !data.battery_low && pct < 35);
    }

    if (data.sonar_cm != null) {
      const cm = data.sonar_cm;
      els.sonarValue.textContent = `${cm.toFixed(1)} cm`;
      els.hudSonar.textContent = `DIST: ${cm.toFixed(1)} cm`;
      els.sonarPill.classList.toggle("danger", cm < 15);
      els.sonarPill.classList.toggle("warn", cm >= 15 && cm < 30);
    }

    if (data.last_drive?.duties) {
      const d = data.last_drive.duties;
      els.motorDutyReadout.textContent = `M1:${d[0]} M2:${d[1]} M3:${d[2]} M4:${d[3]}`;
    }
  } catch {
    els.connDot.className = "status-dot offline";
    els.connText.textContent = "后端断开";
  }
}

/* ==================== Bootstrap ==================== */

async function init() {
  try {
    const resp = await fetch("/api/meta");
    const meta = await resp.json();
    state.servosMeta = meta.servos || {};
    state.presets = meta.presets || {};
    els.hostInput.value = meta.host || "raspberrypi.local";
    renderServoControls();
    addLog(`操控台已就绪，目标主机: ${meta.host}`, "ok");
  } catch (err) {
    renderServoControls();
    addLog(`初始化元数据失败: ${err.message}`, "err");
  }

  pollStatus();
  setInterval(pollStatus, 1300);
}

init();
