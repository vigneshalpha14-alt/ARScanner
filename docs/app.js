(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const video = $('video');
  const overlay = $('overlay');
  const stage = $('stage');
  const ctx = overlay.getContext('2d');
  const idle = $('idle');
  const statusPill = $('statusPill');
  const statusText = $('statusText');
  const countPill = $('countPill');
  const toastEl = $('toast');
  const toggleBtn = $('toggleBtn');
  const startBtn = $('startBtn');
  const torchBtn = $('torchBtn');
  const flipBtn = $('flipBtn');
  const scansBtn = $('scansBtn');
  const scansBadge = $('scansBadge');
  const sheet = $('sheet');
  const scrim = $('scrim');
  const scanList = $('scanList');
  const scanEmpty = $('scanEmpty');
  const clearBtn = $('clearBtn');
  const closeSheetBtn = $('closeSheet');

  const Z = window.ZXing || null;
  const STORAGE_KEY = 'arscanner.scans.v1';
  const MAX_SCANS = 30;
  const DUP_WINDOW_MS = 2200;

  const state = {
    running: false,
    facing: 'environment',
    stream: null,
    track: null,
    loopTimer: null,
    detections: [],
    frameW: 0,
    frameH: 0,
    nativeDetector: null,
    zxingReader: null,
    torchOn: false,
    torchSupported: false,
    scans: [],
    lastSeen: new Map(),
    toastTimer: null,
    lastCount: -1,
    dpr: Math.min(window.devicePixelRatio || 1, 2.5),
  };

  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });

  const PRETTY = {
    QR_CODE: 'QR Code', DATA_MATRIX: 'Data Matrix', AZTEC: 'Aztec', PDF_417: 'PDF417',
    CODE_128: 'Code 128', CODE_39: 'Code 39', CODE_93: 'Code 93', CODABAR: 'Codabar',
    ITF: 'ITF', EAN_13: 'EAN-13', EAN_8: 'EAN-8', UPC_A: 'UPC-A', UPC_E: 'UPC-E',
    RSS_14: 'RSS-14', MSI: 'MSI',
  };
  const NATIVE_PRETTY = {
    qr_code: 'QR Code', data_matrix: 'Data Matrix', aztec: 'Aztec', pdf417: 'PDF417',
    code_128: 'Code 128', code_39: 'Code 39', code_93: 'Code 93', codabar: 'Codabar',
    itf: 'ITF', ean_13: 'EAN-13', ean_8: 'EAN-8', upc_a: 'UPC-A', upc_e: 'UPC-E',
  };

  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
  const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  /* ---------- ZXing setup ---------- */
  let formatRev = {};
  function initZXing() {
    if (!Z) return;
    for (const key of Object.keys(Z.BarcodeFormat)) {
      if (/^\d+$/.test(key)) continue;
      const value = Z.BarcodeFormat[key];
      if (typeof value === 'number') formatRev[value] = key;
    }
    const wanted = [
      'QR_CODE', 'DATA_MATRIX', 'AZTEC', 'PDF_417', 'CODE_128', 'CODE_39', 'CODE_93',
      'CODABAR', 'ITF', 'EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'RSS_14',
    ];
    const formats = wanted.map((n) => Z.BarcodeFormat[n]).filter((v) => typeof v === 'number');
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, formats);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    state.zxingReader = reader;
  }

  function prettyFormat(name) {
    return PRETTY[name] || name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function is2D(format) {
    return ['QR Code', 'Data Matrix', 'Aztec', 'PDF417'].includes(format);
  }

  /* ---------- Camera ---------- */
  async function startCamera() {
    if (state.running) return;

    if (!window.isSecureContext) {
      showToast('Camera needs HTTPS. Open this page via https:// (GitHub Pages).', 6000, true);
      setStatus('error', 'Insecure');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('This browser does not support camera access.', 5200, true);
      setStatus('error', 'Unsupported');
      return;
    }

    setStatus('starting', 'Starting…');
    ensureAudio();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: state.facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      });

      state.stream = stream;
      state.track = stream.getVideoTracks()[0] || null;
      video.srcObject = stream;
      try { await video.play(); } catch (_) { /* autoplay muted should be fine */ }

      await waitForVideo();

      state.nativeDetector = await createNativeDetector();

      setupTorch();
      if (state.track) {
        state.track.addEventListener('ended', () => {
          if (state.running) stopCamera();
        });
      }

      state.running = true;
      document.body.classList.add('scanning');
      idle.classList.add('hidden');
      toggleBtn.textContent = 'Stop';
      flipBtn.disabled = false;
      setStatus('scanning', state.nativeDetector ? 'Scanning · native' : 'Scanning');
      buildNativeDetectorFormats();

      resizeOverlay();
      scheduleLoop(0);
    } catch (err) {
      setStatus('error', 'Camera error');
      showToast(cameraErrorMessage(err), 6000, true);
      stopTracks();
    }
  }

  function buildNativeDetectorFormats() { /* used for status label only */ }

  function cameraErrorMessage(err) {
    const name = err && err.name ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Camera permission denied. Allow camera access in your browser settings and reload.';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return 'No camera found on this device.';
    }
    if (name === 'NotReadableError' || name === 'AbortError') {
      return 'Camera is busy in another app. Close it and try again.';
    }
    return 'Could not open the camera' + (err && err.message ? ': ' + err.message : '.');
  }

  function waitForVideo(timeout = 3000) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) return resolve();
        if (performance.now() - t0 > timeout) return resolve();
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  function stopTracks() {
    if (state.stream) {
      state.stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
    }
    state.stream = null;
    state.track = null;
    state.torchSupported = false;
    state.torchOn = false;
    torchBtn.disabled = true;
    torchBtn.classList.remove('on');
  }

  function stopCamera() {
    state.running = false;
    if (state.loopTimer) {
      clearTimeout(state.loopTimer);
      state.loopTimer = null;
    }
    stopTracks();
    video.srcObject = null;
    state.detections = [];
    state.frameW = state.frameH = 0;
    document.body.classList.remove('scanning');
    idle.classList.remove('hidden');
    toggleBtn.textContent = 'Start';
    flipBtn.disabled = true;
    torchBtn.disabled = true;
    setStatus('idle', 'Ready');
    lastCountUpdate(0);
    drawOverlay();
  }

  async function flipCamera() {
    if (!state.running) return;
    const previous = state.facing;
    stopCamera();
    state.facing = previous === 'environment' ? 'user' : 'environment';
    await startCamera();
  }

  /* ---------- Torch ---------- */
  function setupTorch() {
    const track = state.track;
    let supported = false;
    try {
      const caps = track && track.getCapabilities ? track.getCapabilities() : {};
      supported = !!caps.torch;
    } catch (_) {
      supported = false;
    }
    state.torchSupported = supported;
    torchBtn.disabled = !supported;
    torchBtn.classList.remove('on');
    state.torchOn = false;
  }

  async function toggleTorch() {
    if (!state.track || !state.torchSupported) return;
    const next = !state.torchOn;
    try {
      await state.track.applyConstraints({ advanced: [{ torch: next }] });
      state.torchOn = next;
      torchBtn.classList.toggle('on', next);
    } catch (_) {
      state.torchOn = false;
      torchBtn.classList.remove('on');
      showToast('Torch is not supported on this camera.', 3000, true);
    }
  }

  /* ---------- Detection engines ---------- */
  async function createNativeDetector() {
    if (!('BarcodeDetector' in window)) return null;
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      if (!supported || !supported.length) return null;
      return new window.BarcodeDetector({ formats: supported });
    } catch (_) {
      return null;
    }
  }

  function scheduleLoop(delay) {
    state.loopTimer = setTimeout(runLoop, delay);
  }

  async function runLoop() {
    if (!state.running) return;

    if (document.hidden) {
      scheduleLoop(400);
      return;
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) {
      scheduleLoop(150);
      return;
    }

    const maxW = state.nativeDetector ? 1024 : 800;
    const k = Math.min(1, maxW / vw);
    const ww = Math.max(1, Math.round(vw * k));
    const wh = Math.max(1, Math.round(vh * k));
    if (work.width !== ww || work.height !== wh) {
      work.width = ww;
      work.height = wh;
    }
    wctx.drawImage(video, 0, 0, ww, wh);

    let dets = [];
    try {
      dets = state.nativeDetector
        ? await detectNative(work)
        : detectZXing(ww, wh);
    } catch (_) {
      dets = [];
    }

    state.frameW = ww;
    state.frameH = wh;
    state.detections = dets;

    drawOverlay();
    lastCountUpdate(dets.length);
    registerNewScans(dets);

    scheduleLoop(state.nativeDetector ? 70 : 110);
  }

  async function detectNative(source) {
    const results = await state.nativeDetector.detect(source);
    const out = [];
    for (const r of results) {
      const corners = (r.cornerPoints || []).map((p) => ({ x: p.x, y: p.y }));
      let box = r.boundingBox
        ? { x: r.boundingBox.x, y: r.boundingBox.y, w: r.boundingBox.width, h: r.boundingBox.height }
        : null;
      if (!box && corners.length >= 2) box = bboxOf(corners);
      if (!box) continue;
      out.push({
        text: r.rawValue || '',
        format: NATIVE_PRETTY[r.format] || String(r.format || 'Barcode').replace(/_/g, ' '),
        points: corners.length >= 2 ? corners : rectToPoints(box),
        box,
      });
    }
    return out;
  }

  function detectZXing(ww, wh) {
    if (!state.zxingReader) return [];

    const image = wctx.getImageData(0, 0, ww, wh);
    const src = image.data;
    const gray = new Uint8ClampedArray(ww * wh);
    for (let i = 0, p = 0; i < src.length; i += 4, p++) {
      gray[p] = (src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114) | 0;
    }

    const source = new Z.RGBLuminanceSource(gray, ww, wh);
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(source));

    let result = null;
    try {
      result = state.zxingReader.decodeWithState(bitmap);
    } catch (_) {
      return [];
    }
    if (!result) return [];

    const text = result.getText() || '';
    const name = formatRev[result.getBarcodeFormat()] || 'UNKNOWN';
    const format = prettyFormat(name);

    const raw = (result.getResultPoints() || []).filter(Boolean);
    let points = raw.map((p) => ({ x: p.getX(), y: p.getY() }));

    if (points.length === 2) {
      points = thickenLine(points[0], points[1]);
    } else if (points.length === 3) {
      const [a, b, c] = points;
      const d = { x: a.x + c.x - b.x, y: a.y + c.y - b.y };
      points = [a, b, c, d];
    }
    if (points.length < 3) {
      const spot = points[0] || { x: ww / 2, y: wh / 2 };
      const s = Math.max(ww, wh) * 0.08;
      points = [
        { x: spot.x - s, y: spot.y - s }, { x: spot.x + s, y: spot.y - s },
        { x: spot.x + s, y: spot.y + s }, { x: spot.x - s, y: spot.y + s },
      ];
    }

    return [{ text, format, points, box: bboxOf(points) }];
  }

  function thickenLine(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const t = Math.max(8, len * 0.07);
    const nx = (-dy / len) * t;
    const ny = (dx / len) * t;
    return [
      { x: a.x + nx, y: a.y + ny },
      { x: b.x + nx, y: b.y + ny },
      { x: b.x - nx, y: b.y - ny },
      { x: a.x - nx, y: a.y - ny },
    ];
  }

  function bboxOf(points) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function rectToPoints(b) {
    return [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h },
      { x: b.x, y: b.y + b.h },
    ];
  }

  /* ---------- Overlay drawing ---------- */
  function resizeOverlay() {
    const rect = stage.getBoundingClientRect();
    const dpr = state.dpr;
    overlay.width = Math.max(1, Math.round(rect.width * dpr));
    overlay.height = Math.max(1, Math.round(rect.height * dpr));
    overlay.style.width = rect.width + 'px';
    overlay.style.height = rect.height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlay();
  }

  function drawOverlay() {
    const W = overlay.clientWidth;
    const H = overlay.clientHeight;
    if (!W || !H) return;
    ctx.clearRect(0, 0, W, H);

    const dets = state.detections;
    if (!dets.length || !state.frameW || !state.frameH) return;

    const scale = Math.max(W / state.frameW, H / state.frameH);
    const offX = (W - state.frameW * scale) / 2;
    const offY = (H - state.frameH * scale) / 2;

    for (const d of dets) {
      const pts = d.points.map((p) => ({ x: p.x * scale + offX, y: p.y * scale + offY }));
      const box = bboxOf(pts);
      if (box.w < 4 || box.h < 4) continue;
      drawBrackets(box);
      drawCard(d, box, W, H);
    }
  }

  function drawBrackets(box) {
    const arm = Math.max(14, Math.min(30, Math.min(box.w, box.h) * 0.28));
    ctx.save();
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#00e5a0';
    ctx.shadowColor = 'rgba(0,229,160,0.85)';
    ctx.shadowBlur = 12;

    const { x, y, w, h } = box;
    const corners = [
      [x, y, 1, 1], [x + w, y, -1, 1],
      [x, y + h, 1, -1], [x + w, y + h, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + sy * arm);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + sx * arm, cy);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,229,160,0.28)';
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  function drawCard(d, box, W, H) {
    const areaFraction = (box.w * box.h) / (W * H);
    const preferredRows = areaFraction < 0.012 ? 1 : areaFraction < 0.045 ? 2 : 3;
    const bodyRows = preferredRows - 1;

    const pad = 10;
    const headerH = 28;
    const rowH = 34;
    const width = Math.min(
      bodyRows === 0 ? 150 : bodyRows === 1 ? 212 : 264,
      W - 20
    );
    const height = headerH + bodyRows * rowH + 6;
    const gap = 16;

    let top = box.y - gap - height;
    let above = true;
    if (top < 8) {
      top = box.y + box.h + gap;
      above = false;
    }
    top = clamp(top, 8, Math.max(8, H - height - 8));
    const left = clamp(box.x + box.w / 2 - width / 2, 8, Math.max(8, W - width - 8));

    // connector
    const anchorX = clamp(box.x + box.w / 2, left + 14, left + width - 14);
    const fromY = above ? box.y : box.y + box.h;
    const toY = above ? top + height : top;
    ctx.save();
    ctx.strokeStyle = 'rgba(0,229,160,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(box.x + box.w / 2, fromY);
    ctx.lineTo(anchorX, toY);
    ctx.stroke();
    ctx.fillStyle = '#00e5a0';
    ctx.beginPath();
    ctx.arc(box.x + box.w / 2, fromY, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // card body
    ctx.save();
    roundRect(ctx, left, top, width, height, 14);
    ctx.fillStyle = 'rgba(9,15,27,0.93)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,229,160,0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    // header band
    ctx.save();
    roundRect(ctx, left, top, width, height, 14);
    ctx.clip();
    const grad = ctx.createLinearGradient(left, top, left + width, top);
    grad.addColorStop(0, '#0ea5e9');
    grad.addColorStop(0.55, '#00c98b');
    grad.addColorStop(1, '#00e5a0');
    ctx.fillStyle = grad;
    ctx.fillRect(left, top, width, headerH);
    ctx.restore();

    ctx.save();
    ctx.font = '600 13px ' + FONT;
    ctx.fillStyle = '#03170f';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const title = ellipsize(ctx, d.text || '(empty)', width - 2 * pad);
    ctx.fillText(title, left + pad, top + headerH / 2 + 0.5);
    ctx.restore();

    // body rows
    const rows = [
      ['FORMAT', d.format],
      ['LENGTH', String((d.text || '').length) + ' chars'],
      ['TYPE', is2D(d.format) ? '2D matrix' : '1D linear'],
    ].slice(0, bodyRows);

    if (rows.length) {
      ctx.save();
      ctx.beginPath();
      roundRect(ctx, left, top, width, height, 14);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(left, top + headerH, width, 1);
      for (let i = 1; i < rows.length; i++) {
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(left + pad, top + headerH + i * rowH, width - 2 * pad, 1);
      }
      ctx.restore();

      let y = top + headerH;
      for (const [label, value] of rows) {
        ctx.save();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.font = '600 9px ' + FONT;
        ctx.fillStyle = 'rgba(148,163,184,0.95)';
        ctx.fillText(label, left + pad, y + 12);
        ctx.font = '600 12.5px ' + FONT;
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(ellipsize(ctx, String(value), width - 2 * pad), left + pad, y + 26);
        ctx.restore();
        y += rowH;
      }
    }
  }

  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    if (typeof c.roundRect === 'function') {
      c.roundRect(x, y, w, h, rr);
      return;
    }
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function ellipsize(c, text, maxWidth) {
    if (c.measureText(text).width <= maxWidth) return text;
    let t = text;
    while (t.length > 1 && c.measureText(t + '…').width > maxWidth) {
      t = t.slice(0, -1);
    }
    return t + '…';
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  /* ---------- Scan history ---------- */
  function registerNewScans(dets) {
    const now = Date.now();
    let added = false;
    for (const d of dets) {
      const text = d.text || '';
      if (!text) continue;
      const last = state.lastSeen.get(text) || 0;
      if (now - last < DUP_WINDOW_MS) continue;
      state.lastSeen.set(text, now);
      state.scans.unshift({ text, format: d.format, time: now });
      added = true;
    }
    if (!added) return;

    if (state.scans.length > MAX_SCANS) state.scans.length = MAX_SCANS;
    persistScans();
    renderScans();
    beep();
    vibrate();
  }

  function updateBadge() {
    scansBadge.textContent = String(state.scans.length);
  }

  function renderScans() {
    updateBadge();
    scanList.textContent = '';
    scanEmpty.hidden = state.scans.length > 0;

    for (const item of state.scans) {
      const li = document.createElement('li');
      li.className = 'scan-item';

      const meta = document.createElement('div');
      meta.className = 'meta';

      const val = document.createElement('div');
      val.className = 'val';
      val.textContent = item.text;
      val.title = item.text;

      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = item.format + ' · ' + timeAgo(item.time);

      meta.appendChild(val);
      meta.appendChild(sub);

      const btn = document.createElement('button');
      btn.className = 'copy';
      btn.type = 'button';
      btn.textContent = 'Copy';
      btn.addEventListener('click', async () => {
        const ok = await copyText(item.text);
        showToast(ok ? 'Copied to clipboard' : 'Copy failed', 1800, !ok);
      });

      li.appendChild(meta);
      li.appendChild(btn);
      scanList.appendChild(li);
    }
  }

  function timeAgo(ts) {
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 45000) return 'just now';
    const mins = Math.round(diff / 60000);
    if (mins < 60) return mins + 'm ago';
    const hours = Math.round(mins / 60);
    if (hours < 24) return hours + 'h ago';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function persistScans() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.scans)); } catch (_) {}
  }

  function loadScans() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        state.scans = parsed
          .filter((s) => s && typeof s.text === 'string')
          .slice(0, MAX_SCANS);
      }
    } catch (_) {}
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  /* ---------- Feedback ---------- */
  function lastCountUpdate(n) {
    if (n === state.lastCount) return;
    state.lastCount = n;
    countPill.textContent = n + ' found';
  }

  function setStatus(stateName, text) {
    statusPill.dataset.state = stateName;
    statusText.textContent = text;
  }

  function showToast(message, ms = 3000, isError = false) {
    toastEl.textContent = message;
    toastEl.classList.toggle('error', isError);
    toastEl.classList.add('show');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  let audioCtx = null;
  function ensureAudio() {
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
  }

  function beep() {
    try {
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.06, audioCtx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.09);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.1);
    } catch (_) {}
  }

  function vibrate() {
    if (navigator.vibrate) {
      try { navigator.vibrate(25); } catch (_) {}
    }
  }

  /* ---------- Sheet ---------- */
  function openSheet() {
    scrim.hidden = false;
    requestAnimationFrame(() => scrim.classList.add('show'));
    sheet.classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
    renderScans();
  }

  function closeSheet() {
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
    scrim.classList.remove('show');
    setTimeout(() => { scrim.hidden = true; }, 220);
  }

  /* ---------- Wiring ---------- */
  function bindEvents() {
    startBtn.addEventListener('click', startCamera);
    toggleBtn.addEventListener('click', () => {
      if (state.running) stopCamera();
      else startCamera();
    });
    torchBtn.addEventListener('click', toggleTorch);
    flipBtn.addEventListener('click', flipCamera);
    scansBtn.addEventListener('click', openSheet);
    closeSheetBtn.addEventListener('click', closeSheet);
    scrim.addEventListener('click', closeSheet);
    clearBtn.addEventListener('click', () => {
      state.scans = [];
      state.lastSeen.clear();
      persistScans();
      renderScans();
      showToast('History cleared', 1800);
    });

    window.addEventListener('resize', () => { state.dpr = Math.min(window.devicePixelRatio || 1, 2.5); resizeOverlay(); });
    window.addEventListener('orientationchange', () => setTimeout(resizeOverlay, 250));

    if ('ResizeObserver' in window) {
      new ResizeObserver(() => resizeOverlay()).observe(stage);
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.running) resizeOverlay();
    });

    window.addEventListener('pagehide', () => {
      if (state.running) stopCamera();
    });
  }

  function init() {
    initZXing();
    loadScans();
    renderScans();
    bindEvents();
    setStatus('idle', 'Ready');
    resizeOverlay();

    if (!Z) {
      showToast('Barcode engine failed to load. Check your connection and reload.', 6000, true);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
