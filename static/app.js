// MasterPi Web Cockpit Frontend Controller

const state = {
  servosMeta: {},
  servoAngles: { 1: 0, 3: 88, 4: -60, 5: 50, 6: 0 },
  presets: {},
  speed: 50,
  spin: 45,
  driveMode: "4wd",
  driveVector: { vx: 0, vy: 0, omega: 0 },
  joyVector: { vx: 0, vy: 0 },
  padVector: { vx: 0, vy: 0, omega: 0 },
  keysDown: new Set(),
  driveTimer: null,
  driveInFlight: false,
  wasMoving: false,
  servoThrottleTimers: new Map(),
  video: {
    ws: null,
    reconnectTimer: null,
    decoding: false,
    pendingBlob: null,
    rotation: 0,
    mirror: false,
    hasFrame: false,
    frameTimes: [],
    recorder: null,
    recChunks: [],
    recTimer: null,
    recStartTs: 0,
  },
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
  streamBadge: document.getElementById("streamBadge"),
  videoMetrics: document.getElementById("videoMetrics"),
  videoStage: document.getElementById("videoStage"),
  videoCanvas: document.getElementById("videoCanvas"),
  videoPlaceholder: document.getElementById("videoPlaceholder"),
  placeholderTitle: document.getElementById("placeholderTitle"),
  placeholderSub: document.getElementById("placeholderSub"),
  hudResolution: document.getElementById("hudResolution"),
  hudRecBadge: document.getElementById("hudRecBadge"),
  rotateBtn: document.getElementById("rotateBtn"),
  mirrorBtn: document.getElementById("mirrorBtn"),
  crosshairBtn: document.getElementById("crosshairBtn"),
  hudCrosshair: document.getElementById("hudCrosshair"),
  snapshotBtn: document.getElementById("snapshotBtn"),
  recordBtn: document.getElementById("recordBtn"),
  fullscreenBtn: document.getElementById("fullscreenBtn"),
  reconnectVideoBtn: document.getElementById("reconnectVideoBtn"),
  galleryWrap: document.getElementById("galleryWrap"),
  snapshotGallery: document.getElementById("snapshotGallery"),
  clearGalleryBtn: document.getElementById("clearGalleryBtn"),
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
  mode4wdBtn: document.getElementById("mode4wdBtn"),
  mode2wdBtn: document.getElementById("mode2wdBtn"),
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
      drive_mode: state.driveMode,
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

function setDriveMode(mode) {
  state.driveMode = mode;
  els.mode4wdBtn.classList.toggle("active", mode === "4wd");
  els.mode2wdBtn.classList.toggle("active", mode === "2wd");
  addLog(
    mode === "2wd"
      ? "已切换为 2WD 前驱省电模式（仅前轮驱动，电流减半）"
      : "已切换为 4WD 分轴错峰四驱模式（360° 全向麦轮）",
    "ok",
  );
}
els.mode4wdBtn.addEventListener("click", () => setDriveMode("4wd"));
els.mode2wdBtn.addEventListener("click", () => setDriveMode("2wd"));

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

/* ==================== Live WebSocket Canvas Video ==================== */

const videoCtx = els.videoCanvas.getContext("2d");

function drawBitmapToCanvas(bitmap) {
  const rot = state.video.rotation;
  const swap = rot === 90 || rot === 270;
  const targetW = swap ? bitmap.height : bitmap.width;
  const targetH = swap ? bitmap.width : bitmap.height;

  if (els.videoCanvas.width !== targetW || els.videoCanvas.height !== targetH) {
    els.videoCanvas.width = targetW;
    els.videoCanvas.height = targetH;
  }

  videoCtx.save();
  videoCtx.clearRect(0, 0, targetW, targetH);
  videoCtx.translate(targetW / 2, targetH / 2);
  if (state.video.mirror) {
    videoCtx.scale(-1, 1);
  }
  if (rot !== 0) {
    videoCtx.rotate((rot * Math.PI) / 180);
  }
  videoCtx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  videoCtx.restore();
  els.hudResolution.textContent = `RES: ${bitmap.width}×${bitmap.height}${rot ? ` · ${rot}°` : ""}${state.video.mirror ? " · 镜像" : ""}`;
}

async function processVideoBlob(blob) {
  if (state.video.decoding) {
    // Drop intermediate frame to always keep latency minimal
    state.video.pendingBlob = blob;
    return;
  }
  state.video.decoding = true;
  let current = blob;
  while (current) {
    try {
      const bitmap = await createImageBitmap(current);
      drawBitmapToCanvas(bitmap);
      bitmap.close();
      if (!state.video.hasFrame) {
        state.video.hasFrame = true;
        els.videoPlaceholder.classList.add("hidden");
      }
      const now = performance.now();
      state.video.frameTimes.push(now);
      while (state.video.frameTimes.length > 0 && now - state.video.frameTimes[0] > 2000) {
        state.video.frameTimes.shift();
      }
    } catch {
      // Ignore corrupt partial frame
    }
    current = state.video.pendingBlob;
    state.video.pendingBlob = null;
  }
  state.video.decoding = false;
}

function connectVideoWebSocket() {
  if (state.video.reconnectTimer) {
    clearTimeout(state.video.reconnectTimer);
    state.video.reconnectTimer = null;
  }
  if (state.video.ws) {
    try {
      state.video.ws.onclose = null;
      state.video.ws.close();
    } catch {
      // ignore
    }
  }

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws/video`);
  ws.binaryType = "blob";
  state.video.ws = ws;

  ws.onopen = () => {
    els.streamBadge.className = "live-chip connecting";
    els.streamBadge.textContent = "● 等待画面...";
  };

  ws.onmessage = (event) => {
    if (event.data instanceof Blob) {
      processVideoBlob(event.data);
    }
  };

  ws.onerror = () => {
    ws.close();
  };

  ws.onclose = () => {
    els.streamBadge.className = "live-chip offline";
    els.streamBadge.textContent = "● 通道断开，重连中";
    state.video.reconnectTimer = setTimeout(connectVideoWebSocket, 1500);
  };
}

async function reconnectVideo() {
  state.video.hasFrame = false;
  els.videoPlaceholder.classList.remove("hidden");
  els.placeholderTitle.textContent = "正在重连实时图传...";
  try {
    await apiPost("/api/video/reconnect");
  } catch {
    // ignore
  }
  connectVideoWebSocket();
  addLog("已触发图传重连", "info");
}

els.reconnectVideoBtn.addEventListener("click", reconnectVideo);

els.rotateBtn.addEventListener("click", () => {
  state.video.rotation = (state.video.rotation + 90) % 360;
  els.rotateBtn.textContent = `旋转 ${state.video.rotation}°`;
  els.rotateBtn.classList.toggle("active", state.video.rotation !== 0);
});

els.mirrorBtn.addEventListener("click", () => {
  state.video.mirror = !state.video.mirror;
  els.mirrorBtn.classList.toggle("active", state.video.mirror);
});

els.crosshairBtn.addEventListener("click", () => {
  const active = els.crosshairBtn.classList.toggle("active");
  els.hudCrosshair.classList.toggle("hidden", !active);
});

els.fullscreenBtn.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await els.videoStage.requestFullscreen();
    }
  } catch (err) {
    addLog(`全屏切换失败: ${err.message}`, "warn");
  }
});

function addSnapshotToGallery(dataUrl, filename) {
  els.galleryWrap.classList.remove("hidden");
  const item = document.createElement("div");
  item.className = "snap-item";
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  item.innerHTML = `<img src="${dataUrl}" alt="Snapshot" /><span>${ts}</span>`;
  item.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  els.snapshotGallery.prepend(item);
  while (els.snapshotGallery.children.length > 12) {
    els.snapshotGallery.removeChild(els.snapshotGallery.lastChild);
  }
}

els.snapshotBtn.addEventListener("click", () => {
  const filename = `masterpi-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
  if (state.video.hasFrame) {
    const dataUrl = els.videoCanvas.toDataURL("image/jpeg", 0.92);
    addSnapshotToGallery(dataUrl, filename);
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    addLog("已抓拍并保存到画廊", "ok");
  } else {
    const a = document.createElement("a");
    a.href = `/api/video/snapshot?t=${Date.now()}`;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    addLog("已触发服务端抓拍下载", "ok");
  }
});

els.clearGalleryBtn.addEventListener("click", () => {
  els.snapshotGallery.innerHTML = "";
  els.galleryWrap.classList.add("hidden");
});

function formatDuration(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function toggleRecording() {
  if (state.video.recorder && state.video.recorder.state === "recording") {
    state.video.recorder.stop();
    return;
  }
  if (!state.video.hasFrame) {
    addLog("暂无实时画面，无法录屏", "warn");
    return;
  }
  if (typeof MediaRecorder === "undefined" || !els.videoCanvas.captureStream) {
    addLog("当前浏览器不支持画布录屏", "err");
    return;
  }

  const stream = els.videoCanvas.captureStream(20);
  const mimeCandidates = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

  try {
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    state.video.recChunks = [];
    state.video.recorder = recorder;
    state.video.recStartTs = Date.now();

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) state.video.recChunks.push(e.data);
    };

    recorder.onstop = () => {
      clearInterval(state.video.recTimer);
      state.video.recTimer = null;
      els.recordBtn.classList.remove("btn-recording");
      els.recordBtn.textContent = "● 录屏";
      els.hudRecBadge.classList.add("hidden");

      const blob = new Blob(state.video.recChunks, { type: mimeType || "video/webm" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `masterpi-rec-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      addLog(`录屏已保存 (${(blob.size / 1024).toFixed(0)} KB)`, "ok");
    };

    recorder.start(500);
    els.recordBtn.classList.add("btn-recording");
    els.recordBtn.textContent = "■ 停止";
    els.hudRecBadge.classList.remove("hidden");
    els.hudRecBadge.textContent = "● REC 00:00";
    state.video.recTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - state.video.recStartTs) / 1000);
      els.hudRecBadge.textContent = `● REC ${formatDuration(sec)}`;
    }, 500);
    addLog("开始录制 FPV 实时视频", "ok");
  } catch (err) {
    addLog(`启动录屏失败: ${err.message}`, "err");
  }
}

els.recordBtn.addEventListener("click", toggleRecording);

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
      const isWarn = Boolean(data.battery_warn) || pct < 45;
      els.batteryFill.style.background = data.battery_low ? "var(--danger)" : isWarn ? "var(--warn)" : "var(--ok)";
      els.batteryPill.classList.toggle("danger", Boolean(data.battery_low));
      els.batteryPill.classList.toggle("warn", !data.battery_low && isWarn);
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

    if (data.video) {
      const v = data.video;
      const clientFps = state.video.frameTimes.length >= 2
        ? ((state.video.frameTimes.length - 1) / ((state.video.frameTimes[state.video.frameTimes.length - 1] - state.video.frameTimes[0]) / 1000)).toFixed(1)
        : v.fps.toFixed(1);

      if (v.status === "live") {
        els.streamBadge.className = "live-chip";
        els.streamBadge.textContent = "● LIVE 实时图传";
        els.videoMetrics.textContent = `${clientFps} FPS · ${v.kbps} KB/s`;
        if (state.video.hasFrame) {
          els.videoPlaceholder.classList.add("hidden");
        }
      } else if (v.status === "connecting" || v.status === "reconnecting") {
        els.streamBadge.className = "live-chip connecting";
        els.streamBadge.textContent = "● 图传重连中...";
        els.videoMetrics.textContent = "重连中";
      } else {
        els.streamBadge.className = "live-chip offline";
        els.streamBadge.textContent = "● 图传离线";
        els.videoMetrics.textContent = "0 FPS";
        els.videoPlaceholder.classList.remove("hidden");
        els.placeholderTitle.textContent = "等待小车图传信号";
        els.placeholderSub.textContent = v.error ? `原因: ${v.error}` : "请确认小车在线且 8080 端口正常";
      }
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

  connectVideoWebSocket();
  pollStatus();
  setInterval(pollStatus, 1300);
}

init();
