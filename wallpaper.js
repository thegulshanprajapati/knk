(() => {
  'use strict';

  // Region identifiers matching portrait-data.js / generate_portrait.js
  const R_HAIR  = 1;
  const R_FACE  = 2;
  const R_EYE_L = 3;
  const R_EYE_R = 4;
  const R_BINDI = 5;
  const R_HAND  = 6;
  const R_BODY  = 7;

  const FALL_GLYPHS = ['.', ':', ',', ';', '-', '~', '+', '*', '!', '?'];

  // Timeline constants (seconds)
  const PHASE1_END = 5.0; // 0–5s: top-to-bottom portrait materialization
  const REVEAL_END = 7.0; // 5–7s: 2-second full portrait reveal hold
  const ZOOM_END   = 10.4; // 7–10.4s: smooth cinematic zoom toward face

  // Monochrome / cool-silver palette buckets (16 levels, pure black background)
  const BUCKETS = 16;
  const PALETTE = new Array(BUCKETS);
  for (let i = 0; i < BUCKETS; i++) {
    const t = i / (BUCKETS - 1);
    const v = Math.round(32 + t * 223);
    const r = Math.min(255, Math.round(v * (0.97 + 0.03 * t)));
    const g = Math.min(255, Math.round(v * (0.985 + 0.015 * t)));
    const b = Math.min(255, Math.round(v + (t > 0.65 ? (t - 0.65) * 10 : 0)));
    PALETTE[i] = `rgb(${r},${g},${b})`;
  }

  function hash01(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function computeWindState(t) {
    const gust = 0.72
      + 0.28 * Math.sin(t * 0.41)
      + 0.18 * Math.sin(t * 0.73 + 1.4)
      + 0.12 * Math.cos(t * 0.19 - 0.8);
    const crossDraft = Math.sin(t * 0.33 + 0.6) * 0.55 + Math.cos(t * 0.58) * 0.3;
    return { gust, crossDraft };
  }

  let activeInstance = null;
  let hasManualUpload = false;

  function createHeartPortraitData() {
    const RAMP = ' .,:;-~=+*!?#%@08&$';
    const cols = 280;
    const rows = 117;
    const srcW = 678;
    const srcH = 403;
    const cellW = srcW / cols;
    const cellH = srcH / rows;
    const cx = srcW * 0.5;
    const cy = srcH * 0.52;
    const rx = 128;
    const ry = 128;

    const cells = [];
    let minC = cols, maxC = 0, minR = rows, maxR = 0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = (c + 0.5) * cellW;
        const py = (r + 0.5) * cellH;
        const x = (px - cx) / rx;
        const y = -(py - cy) / ry;
        const a = x * x + y * y - 1;
        const f = a * a * a - x * x * y * y * y;
        if (f <= 0) {
          const depth = Math.min(1, Math.pow(-f, 0.28));
          const light = clamp(0.58 + (-x * 0.32 + y * 0.34) * 0.55, 0.15, 1);
          const t = clamp(0.22 + depth * 0.52 + light * 0.28, 0, 1);
          const lum = Math.round(62 + t * 188);
          const idx = clamp(Math.floor(((lum - 57) / 198) * (RAMP.length - 1)), 1, RAMP.length - 1);
          cells.push([c, r, idx, lum, R_BODY, 0, (c * 3 + r) % 13, 0, 0, 0]);
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
        }
      }
    }

    return {
      cols,
      rows,
      srcW,
      srcH,
      ramp: RAMP,
      faceCenter: [0.5, 0.5],
      eyes: {
        left: { cx: 0.45, cy: 0.45, rx: 0, ry: 0 },
        right: { cx: 0.55, cy: 0.45, rx: 0, ry: 0 },
      },
      bounds: {
        x0: minC * cellW,
        y0: minR * cellH,
        x1: (maxC + 1) * cellW,
        y1: (maxR + 1) * cellH,
      },
      profile: {
        zoomFactor: 1.16,
        focusX: cx,
        focusY: cy - 6,
        anchorCenter: true,
        glowThreshold: 215,
        glowAlpha: 0.28,
        isHeartFallback: true,
      },
      cells,
    };
  }

  // =========================================================================
  // WALLPAPER ENGINE (Photo-Adaptive & Hot-Reloadable)
  // =========================================================================
  function createWallpaperInstance(DATA) {
    if (!DATA || !DATA.cells || DATA.cells.length === 0) {
      console.error('Portrait data missing.');
      return null;
    }

    const COLS = DATA.cols;
    const ROWS = DATA.rows;
    const SRC_W = DATA.srcW;
    const SRC_H = DATA.srcH;
    const CELL_W = SRC_W / COLS;
    const CELL_H = SRC_H / ROWS;
    const RAMP = DATA.ramp;
    const RAMP_LEN = RAMP.length;

    const PROFILE = DATA.profile || {};
    const FACE_CX = DATA.faceCenter[0] * SRC_W;
    const FACE_CY = DATA.faceCenter[1] * SRC_H;
    const EYE_MID_X = ((DATA.eyes.left.cx + DATA.eyes.right.cx) * 0.5) * SRC_W;
    const EYE_MID_Y = ((DATA.eyes.left.cy + DATA.eyes.right.cy) * 0.5) * SRC_H;

    const FACE_ZOOM_FACTOR = PROFILE.zoomFactor || 1.3;
    const FOCUS_X = PROFILE.focusX !== undefined ? PROFILE.focusX : (FACE_CX - 10);
    const FOCUS_Y = PROFILE.focusY !== undefined ? PROFILE.focusY : (FACE_CY + 4);
    const GLOW_THRESHOLD = PROFILE.glowThreshold !== undefined ? PROFILE.glowThreshold : 186;
    const GLOW_ALPHA = PROFILE.glowAlpha !== undefined ? PROFILE.glowAlpha : 0.28;

    // Derive exact subject bounds (uses DATA.bounds or scans cells for legacy portrait-data.js)
    const rawCells = DATA.cells;
    const N = rawCells.length;
    let subjX0, subjY0, subjX1, subjY1;
    if (DATA.bounds) {
      subjX0 = DATA.bounds.x0;
      subjY0 = DATA.bounds.y0;
      subjX1 = DATA.bounds.x1;
      subjY1 = DATA.bounds.y1;
    } else {
      let minC = COLS, maxC = 0, minR = ROWS, maxR = 0;
      for (let i = 0; i < N; i++) {
        const c = rawCells[i][0];
        const r = rawCells[i][1];
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
      subjX0 = minC * CELL_W;
      subjY0 = minR * CELL_H;
      subjX1 = (maxC + 1) * CELL_W;
      subjY1 = (maxR + 1) * CELL_H;
    }
    const SUBJ_W = Math.max(1, subjX1 - subjX0);
    const SUBJ_H = Math.max(1, subjY1 - subjY0);
    const SUBJ_CX = (subjX0 + subjX1) * 0.5;
    const SUBJ_CY = (subjY0 + subjY1) * 0.5;

    const canvas = document.getElementById('wallpaper');
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    const glowCanvas = document.createElement('canvas');
    const glowCtx = glowCanvas.getContext('2d', { alpha: true });

    // Typed arrays for zero-GC 60 FPS performance
    const baseX       = new Float32Array(N);
    const baseY       = new Float32Array(N);
    const baseIdx     = new Uint8Array(N);
    const baseLum     = new Uint8Array(N);
    const regionArr   = new Uint8Array(N);
    const hairWeight  = new Float32Array(N);
    const hairStrand  = new Uint8Array(N);
    const hairZone    = new Uint8Array(N);
    const eyeU        = new Float32Array(N);
    const eyeV        = new Float32Array(N);
    const isHairEdge  = new Uint8Array(N);

    const seedA       = new Float32Array(N);
    const seedB       = new Float32Array(N);
    const seedC       = new Float32Array(N);

    const spawnTime   = new Float32Array(N);
    const lockTime    = new Float32Array(N);
    const fallStartY  = new Float32Array(N);
    const fallDriftX  = new Float32Array(N);
    const floatHold   = new Float32Array(N);

    const curOffX     = new Float32Array(N);
    const curOffY     = new Float32Array(N);
    const curVelX     = new Float32Array(N);
    const curVelY     = new Float32Array(N);

    const hairEdgeIndices = [];

    for (let i = 0; i < N; i++) {
      const cell = rawCells[i];
      const col = cell[0];
      const row = cell[1];
      const idx = cell[2];
      const lum = cell[3];
      const reg = cell[4];
      const hw  = cell[5] / 100;
      const hs  = cell[6];
      const hz  = cell[7];
      const uOrEdge = cell[8];
      const vInt    = cell[9];

      baseX[i]      = (col + 0.5) * CELL_W;
      baseY[i]      = (row + 0.5) * CELL_H;
      baseIdx[i]    = idx;
      baseLum[i]    = lum;
      regionArr[i]  = reg;
      hairWeight[i] = hw;
      hairStrand[i] = hs;
      hairZone[i]   = hz;

      if (reg === R_EYE_L || reg === R_EYE_R) {
        eyeU[i] = uOrEdge / 100;
        eyeV[i] = vInt / 100;
      } else if (reg === R_HAIR && uOrEdge === 1) {
        isHairEdge[i] = 1;
        hairEdgeIndices.push(i);
      }

      const r1 = hash01(i * 1.13 + row * 7.3 + col * 3.1);
      const r2 = hash01(i * 2.71 + col * 11.9 + row * 1.7);
      const r3 = hash01(i * 4.37 + row * 5.9 + col * 13.3);
      seedA[i] = r1;
      seedB[i] = r2;
      seedC[i] = r3;

      const rowFrac = row / Math.max(1, ROWS - 1);
      const colWave = Math.sin(col * 0.075 + row * 0.04) * 0.14 + (r1 - 0.5) * 0.24;
      const targetT = 0.58 + rowFrac * 4.05 + colWave;
      const fallDur = 0.58 + r2 * 0.68;

      lockTime[i]   = clamp(targetT, 0.35, PHASE1_END - 0.06);
      spawnTime[i]  = Math.max(0.02, lockTime[i] - fallDur);
      fallStartY[i] = -(115 + r3 * 225 + (1 - rowFrac) * 55);
      fallDriftX[i] = (r1 - 0.5) * 56;
      floatHold[i]  = r3 > 0.76 ? (0.14 + (r3 - 0.76) * 0.72) : 0;
    }

    const bucketChar = Array.from({ length: BUCKETS }, () => new Uint8Array(N));
    const bucketX    = Array.from({ length: BUCKETS }, () => new Float32Array(N));
    const bucketY    = Array.from({ length: BUCKETS }, () => new Float32Array(N));
    const bucketCnt  = new Int32Array(BUCKETS);

    const glowChar  = new Uint8Array(N);
    const glowX     = new Float32Array(N);
    const glowY     = new Float32Array(N);
    const glowAlpha = new Float32Array(N);
    let glowCnt = 0;

    // -----------------------------------------------------------------------
    // 1. ADAPTIVE VIEWPORT & CAMERA SYSTEM
    // -----------------------------------------------------------------------
    let vw = window.innerWidth;
    let vh = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const camera = {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      baseScale: 1,
      baseOffsetX: 0,
      baseOffsetY: 0,
      zoomProgress: 0,

      resize() {
        vw = window.innerWidth;
        vh = window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 2);

        canvas.width = Math.round(vw * dpr);
        canvas.height = Math.round(vh * dpr);
        canvas.style.width = vw + 'px';
        canvas.style.height = vh + 'px';

        glowCanvas.width = Math.max(1, Math.round(vw * 0.28));
        glowCanvas.height = Math.max(1, Math.round(vh * 0.28));

        const aspect = vw / Math.max(1, vh);
        const isPortraitSubject = !PROFILE.anchorCenter && SUBJ_W < SRC_W * 0.72;

        if (aspect >= 1.28) {
          if (isPortraitSubject) {
            // Widescreen + vertical portrait: preserve dramatic left space and anchor bottom-right cleanly
            const sH = vh / Math.max(SUBJ_H + subjY0 * 0.5, SRC_H * 0.85);
            const sW = (vw * 0.92) / SUBJ_W;
            this.baseScale = Math.min(sH, sW);
            const rightPad = Math.max(14, (SRC_W - subjX1) * 0.25);
            this.baseOffsetX = vw - (subjX1 + rightPad) * this.baseScale;
            this.baseOffsetY = subjY1 >= SRC_H - 16
              ? vh - subjY1 * this.baseScale
              : (vh - SUBJ_H * this.baseScale) * 0.5 - subjY0 * this.baseScale;
          } else {
            // Widescreen + landscape/wide photo: center horizontally
            this.baseScale = Math.min((vw * 0.94) / SUBJ_W, (vh * 0.96) / SUBJ_H);
            this.baseOffsetX = vw * 0.5 - SUBJ_CX * this.baseScale;
            this.baseOffsetY = subjY1 >= SRC_H - 16
              ? vh - subjY1 * this.baseScale
              : vh * 0.5 - SUBJ_CY * this.baseScale;
          }
        } else {
          // Mobile / square / narrow screens: always frame actual subject centered cleanly
          this.baseScale = Math.min((vw * 0.94) / SUBJ_W, (vh * 0.92) / SUBJ_H);
          this.baseOffsetX = vw * 0.5 - SUBJ_CX * this.baseScale;
          this.baseOffsetY = vh * 0.5 - SUBJ_CY * this.baseScale;
        }
      },

      update(elapsed) {
        const zp = smootherstep(REVEAL_END, ZOOM_END, elapsed);
        this.zoomProgress = zp;

        const targetScale = this.baseScale * FACE_ZOOM_FACTOR;

        const postZoom = smoothstep(ZOOM_END, ZOOM_END + 2.5, elapsed);
        const breathZoom = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.34) * 0.022);
        const breathPanX = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.23) * 4.2);
        const breathPanY = postZoom * (Math.cos((elapsed - ZOOM_END) * 0.29) * 2.8);

        const focusX = FOCUS_X + breathPanX;
        const focusY = FOCUS_Y + breathPanY;

        const curScale = this.baseScale + (targetScale - this.baseScale) * zp;
        const finalScale = curScale * (1 + breathZoom);

        const closeOffsetX = vw * 0.5 - focusX * finalScale;
        const closeOffsetY = vh * 0.47 - focusY * finalScale;

        this.scale = finalScale;
        this.offsetX = this.baseOffsetX + (closeOffsetX - this.baseOffsetX) * zp;
        this.offsetY = this.baseOffsetY + (closeOffsetY - this.baseOffsetY) * zp;
      },

      screenToPortraitX(sx) {
        return (sx - this.offsetX) / this.scale;
      },

      screenToPortraitY(sy) {
        return (sy - this.offsetY) / this.scale;
      }
    };

    // -----------------------------------------------------------------------
    // 2. FALLING AMBIENT DIGITAL DUST (adapted to subject span)
    // -----------------------------------------------------------------------
    const INTRO_PARTICLES = 135;
    const dustXMin = Math.max(0, subjX0 - 24);
    const dustXSpan = Math.min(SRC_W - dustXMin, SUBJ_W + 48);
    const introP = Array.from({ length: INTRO_PARTICLES }, (_, k) => ({
      x: dustXMin + hash01(k * 9.1) * dustXSpan,
      y: -hash01(k * 5.7) * 380,
      speed: 90 + hash01(k * 3.3) * 155,
      swayAmp: 3 + hash01(k * 7.9) * 8,
      swayFreq: 1.2 + hash01(k * 2.1) * 1.8,
      phase: hash01(k * 13.7) * Math.PI * 2,
      glyphIdx: 1 + Math.floor(hash01(k * 17.3) * 5),
      lum: 75 + Math.floor(hash01(k * 19.1) * 115),
    }));

    // -----------------------------------------------------------------------
    // 3. STRAY DRIFT HAIR PARTICLES (direction adapts to actual FACE_CX)
    // -----------------------------------------------------------------------
    const STRAY_COUNT = 54;
    const strayParticles = [];
    if (hairEdgeIndices.length > 0) {
      for (let k = 0; k < STRAY_COUNT; k++) {
        const homeIdx = hairEdgeIndices[Math.floor(hash01(k * 11.7 + 3.1) * hairEdgeIndices.length)];
        strayParticles.push({
          homeIdx,
          phase: hash01(k * 6.3 + 1.9) * 14.0,
          period: 4.8 + hash01(k * 8.9) * 4.4,
          driftX: (baseX[homeIdx] < FACE_CX ? -1 : 1) * (16 + hash01(k * 4.7) * 38),
          driftY: -8 + hash01(k * 15.1) * 34,
          curlFreq: 1.4 + hash01(k * 3.9) * 1.6,
          glyphIdx: 1 + Math.floor(hash01(k * 19.3) * 6),
        });
      }
    }

    // -----------------------------------------------------------------------
    // 4. REALISTIC ASCII EYES (GAZE TRACKING & SHIMMER)
    // -----------------------------------------------------------------------
    const eyeSystem = {
      gazeX: 0,
      gazeY: 0,
      targetGazeX: 0,
      targetGazeY: 0,
      idleSaccadeTimer: 2.2,
      idleTargetX: 0,
      idleTargetY: 0,
      shimmerPulse: 0,

      update(dt, elapsed, cur) {
        this.idleSaccadeTimer -= dt;
        if (this.idleSaccadeTimer <= 0) {
          this.idleSaccadeTimer = 2.2 + Math.random() * 3.6;
          this.idleTargetX = (Math.random() - 0.5) * 0.14;
          this.idleTargetY = (Math.random() - 0.5) * 0.08;
        }

        const cursorActiveWeight = cur.active ? clamp(1 - cur.idleTime / 4.5, 0, 1) : 0;
        if (cursorActiveWeight > 0.02 && elapsed > 4.2) {
          const dx = cur.px - EYE_MID_X;
          const dy = cur.py - EYE_MID_Y;
          const cx = Math.atan(dx / 155) * (2 / Math.PI) * 0.27;
          const cy = Math.atan(dy / 135) * (2 / Math.PI) * 0.17;
          this.targetGazeX = cx * cursorActiveWeight + this.idleTargetX * (1 - cursorActiveWeight);
          this.targetGazeY = cy * cursorActiveWeight + this.idleTargetY * (1 - cursorActiveWeight);
        } else {
          this.targetGazeX = this.idleTargetX;
          this.targetGazeY = this.idleTargetY;
        }

        const lerpRate = 1 - Math.exp(-dt * 5.8);
        this.gazeX += (this.targetGazeX - this.gazeX) * lerpRate;
        this.gazeY += (this.targetGazeY - this.gazeY) * lerpRate;
        this.shimmerPulse = 0.5 + 0.5 * Math.sin(elapsed * 2.15) * Math.cos(elapsed * 0.87 + 0.5);
      },

      evaluateEyeCell(i, origLum) {
        const u = eyeU[i];
        const v = eyeV[i];
        let lum = origLum;
        const gx = this.gazeX;
        const gy = this.gazeY;

        const restU = -0.05;
        const restV = -0.04;
        const irisRU = 0.42;
        const irisRV = 0.66;

        const dRest = Math.hypot((u - restU) / irisRU, (v - restV) / irisRV);
        const dNew  = Math.hypot((u - (restU + gx)) / irisRU, (v - (restV + gy)) / irisRV);

        const mRest = 1 - smoothstep(0.55, 1.15, dRest);
        const mNew  = 1 - smoothstep(0.55, 1.15, dNew);

        const deltaIris = mNew - mRest;
        lum -= deltaIris * 128;

        if (deltaIris < -0.08) {
          lum = Math.max(lum, 138 + (-deltaIris) * 58);
        }

        const catchU = restU + gx + 0.18;
        const catchV = restV + gy - 0.22;
        const dCatch = Math.hypot((u - catchU) / 0.25, (v - catchV) / 0.36);
        const catchAmt = 1 - smoothstep(0.0, 1.0, dCatch);

        const shimmerStrength = catchAmt * (0.72 + 0.28 * this.shimmerPulse);
        lum += catchAmt * (64 + 28 * this.shimmerPulse);

        return { lum: clamp(lum, 0, 255), shimmer: shimmerStrength };
      }
    };

    // -----------------------------------------------------------------------
    // 5. INTERACTIVE CURSOR + RIPPLE WAVES
    // -----------------------------------------------------------------------
    const MAX_RIPPLES = 8;
    const ripples = [];

    const cursor = {
      sx: -9999,
      sy: -9999,
      px: -9999,
      py: -9999,
      prevPx: -9999,
      prevPy: -9999,
      vx: 0,
      vy: 0,
      speed: 0,
      active: false,
      idleTime: 10,
      rippleCooldown: 0,

      onMove(clientX, clientY) {
        this.sx = clientX;
        this.sy = clientY;
        this.active = true;
        this.idleTime = 0;
      },

      onLeave() {
        this.active = false;
        this.vx = 0;
        this.vy = 0;
        this.speed = 0;
      },

      update(dt) {
        this.idleTime += dt;
        this.rippleCooldown = Math.max(0, this.rippleCooldown - dt);

        if (this.active) {
          const newPx = camera.screenToPortraitX(this.sx);
          const newPy = camera.screenToPortraitY(this.sy);
          if (this.prevPx < -5000) {
            this.prevPx = newPx;
            this.prevPy = newPy;
          }
          const rawVx = (newPx - this.prevPx) / Math.max(dt, 0.008);
          const rawVy = (newPy - this.prevPy) / Math.max(dt, 0.008);
          const damp = 1 - Math.exp(-dt * 12);
          this.vx += (clamp(rawVx, -900, 900) - this.vx) * damp;
          this.vy += (clamp(rawVy, -900, 900) - this.vy) * damp;
          this.speed = Math.hypot(this.vx, this.vy);
          this.px = newPx;
          this.py = newPy;
          this.prevPx = newPx;
          this.prevPy = newPy;

          if (this.speed > 55 && this.rippleCooldown <= 0) {
            if (ripples.length >= MAX_RIPPLES) ripples.shift();
            ripples.push({
              x: newPx,
              y: newPy,
              radius: 10,
              maxRadius: 95 + Math.min(85, this.speed * 0.14),
              strength: Math.min(1.0, 0.35 + this.speed / 480),
              age: 0,
              life: 0.95,
            });
            this.rippleCooldown = 0.11;
          }
        } else {
          const decay = Math.exp(-dt * 7);
          this.vx *= decay;
          this.vy *= decay;
          this.speed *= decay;
          this.prevPx = -9999;
          this.prevPy = -9999;
        }

        for (let r = ripples.length - 1; r >= 0; r--) {
          const rp = ripples[r];
          rp.age += dt;
          const p = rp.age / rp.life;
          if (p >= 1) {
            ripples.splice(r, 1);
          } else {
            rp.radius = 10 + (rp.maxRadius - 10) * (1 - (1 - p) * (1 - p));
          }
        }
      }
    };

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const listenerOpts = ac ? { passive: true, signal: ac.signal } : { passive: true };

    const onPointerMove = (e) => cursor.onMove(e.clientX, e.clientY);
    const onPointerDown = (e) => {
      cursor.onMove(e.clientX, e.clientY);
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      ripples.push({
        x: camera.screenToPortraitX(e.clientX),
        y: camera.screenToPortraitY(e.clientY),
        radius: 8,
        maxRadius: 155,
        strength: 1.0,
        age: 0,
        life: 1.1,
      });
    };
    const onPointerLeave = () => cursor.onLeave();
    const onResize = () => camera.resize();

    window.addEventListener('pointermove', onPointerMove, listenerOpts);
    window.addEventListener('pointerdown', onPointerDown, listenerOpts);
    window.addEventListener('pointerleave', onPointerLeave, listenerOpts);
    window.addEventListener('blur', onPointerLeave, listenerOpts);
    window.addEventListener('resize', onResize, ac ? { signal: ac.signal } : undefined);

    camera.resize();

    let startTime = performance.now();
    let lastTime = startTime;
    let manualElapsed = null;
    let rafId = 0;
    let destroyed = false;

    const params = new URLSearchParams(window.location.search);
    if (params.has('_t')) {
      manualElapsed = parseFloat(params.get('_t')) || 0;
    }
    if (params.has('_cx') && params.has('_cy')) {
      const cx = parseFloat(params.get('_cx')) * window.innerWidth;
      const cy = parseFloat(params.get('_cy')) * window.innerHeight;
      cursor.onMove(cx, cy);
    }

    function renderFrame(now) {
      if (destroyed) return;
      const rawDt = (now - lastTime) * 0.001;
      const dt = clamp(rawDt, 0.001, 0.05);
      lastTime = now;

      const elapsed = manualElapsed !== null ? manualElapsed : (now - startTime) * 0.001;

      camera.update(elapsed);
      cursor.update(dt);
      eyeSystem.update(dt, elapsed, cursor);

      const wind = computeWindState(elapsed);
      const hairFlowStrength = smoothstep(0.6, 5.4, elapsed);
      const liveRamp = smoothstep(3.8, 6.2, elapsed);
      const breathPhase = elapsed * 1.15;
      const bodyBreathY = Math.sin(breathPhase) * 0.72 * liveRamp;
      const handBreathY = Math.sin(breathPhase - 0.35) * 0.44 * liveRamp;
      const faceBreathY = Math.sin(breathPhase - 0.55) * 0.28 * liveRamp;
      const faceBreathX = Math.sin(elapsed * 0.42) * 0.16 * liveRamp;

      bucketCnt.fill(0);
      glowCnt = 0;

      const scale = camera.scale;
      const offX = camera.offsetX;
      const offY = camera.offsetY;
      const interactRamp = smoothstep(2.5, 5.2, elapsed);
      const curRadius = 96;
      const curRadiusSq = curRadius * curRadius;

      const springK = 28.0;
      const damping = Math.exp(-dt * 7.8);

      for (let i = 0; i < N; i++) {
        const tSpawn = spawnTime[i];
        if (elapsed < tSpawn) continue;

        const reg = regionArr[i];
        const bx = baseX[i];
        const by = baseY[i];
        const tLock = lockTime[i];

        let px = bx;
        let py = by;
        let lum = baseLum[i];
        let charIdx = baseIdx[i];
        let extraGlow = 0;

        let matAlpha = 1.0;
        if (elapsed < tLock) {
          const dur = tLock - tSpawn;
          const p = clamp((elapsed - tSpawn) / dur, 0, 1);
          const hold = floatHold[i];

          if (hold > 0 && p > 1 - hold) {
            const hp = (p - (1 - hold)) / hold;
            const hoverEase = 1 - smootherstep(0, 1, hp);
            px += Math.sin(elapsed * 9.5 + seedA[i] * 20) * 3.8 * hoverEase;
            py += Math.cos(elapsed * 7.5 + seedB[i] * 20) * 3.2 * hoverEase - 5.5 * hoverEase;
            matAlpha = 0.72 + 0.28 * hp;
          } else {
            const fp = hold > 0 ? p / (1 - hold) : p;
            const inv = 1 - fp;
            const fallEase = inv * inv * inv;
            py += fallStartY[i] * fallEase;
            px += fallDriftX[i] * fallEase + Math.sin(fp * Math.PI * 2 + seedA[i] * 6.28) * 5.0 * inv;
            matAlpha = smoothstep(0.0, 0.22, fp) * (0.45 + 0.55 * fp);
          }

          if (p < 0.82) {
            const gStep = Math.floor(elapsed * 14 + seedB[i] * 10) % FALL_GLYPHS.length;
            charIdx = Math.min(RAMP_LEN - 1, Math.max(1, Math.round(1 + (gStep / FALL_GLYPHS.length) * Math.max(2, charIdx))));
          }
          lum = Math.max(lum, 150) * matAlpha;
        } else {
          const sinceLock = elapsed - tLock;
          if (sinceLock < 0.42) {
            const gleam = 1 - sinceLock / 0.42;
            const g2 = gleam * gleam;
            lum = Math.min(255, lum + g2 * 65);
            extraGlow += g2 * 0.45;
          }
        }

        if (reg === R_HAIR) {
          const hw = hairWeight[i] * hairFlowStrength;
          const hs = hairStrand[i];
          const hz = hairZone[i];
          const strandPhase = hs * 0.78 + seedA[i] * 0.35;

          let waveX = 0;
          let waveY = 0;
          let waveCrest = 0;

          if (hz === 0) {
            const w1 = Math.sin(by * 0.022 - elapsed * 1.45 + strandPhase);
            waveX = w1 * 3.6 * hw * wind.gust;
            waveY = Math.cos(by * 0.022 - elapsed * 1.45 + strandPhase) * 1.2 * hw;
            waveCrest = w1;
          } else if (hz === 1) {
            const w1 = Math.sin(by * 0.0175 - elapsed * 1.85 + strandPhase);
            const w2 = Math.sin(by * 0.036  - elapsed * 2.95 + strandPhase * 1.65);
            const w3 = Math.sin(by * 0.0105 - elapsed * 1.02 + hs * 0.42);
            waveX = (w1 * 9.8 + w2 * 3.6 + w3 * 5.8 * wind.gust + wind.crossDraft * 3.2) * hw;
            waveY = (Math.cos(by * 0.0175 - elapsed * 1.85 + strandPhase) * 2.5 + w2 * 1.1) * hw;
            waveCrest = 0.65 * w1 + 0.35 * w2;
          } else if (hz === 2) {
            const w1 = Math.sin(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9);
            const w2 = Math.sin(by * 0.039  - elapsed * 2.68 + strandPhase * 1.4);
            waveX = (w1 * 7.2 + w2 * 2.9 + wind.crossDraft * 2.4) * hw * wind.gust;
            waveY = Math.cos(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9) * 2.1 * hw;
            waveCrest = 0.65 * w1 + 0.35 * w2;
          } else {
            const dirSign = hz === 3 ? -1 : 1;
            const w1 = Math.sin(by * 0.027 - elapsed * 2.28 + strandPhase * 1.25 + dirSign * 0.9);
            const w2 = Math.cos(by * 0.048 - elapsed * 3.35 + seedB[i] * 6.28);
            waveX = (w1 * 6.6 + w2 * 2.6) * hw * wind.gust;
            waveY = Math.cos(by * 0.027 - elapsed * 2.28 + strandPhase) * 2.4 * hw;
            waveCrest = 0.6 * w1 + 0.4 * w2;
          }

          px += waveX;
          py += waveY;

          if (elapsed >= tLock && charIdx > 0) {
            const lumRipple = waveCrest * 26 * hw;
            lum = clamp(lum + lumRipple, 28, 255);
            const idxShift = Math.round(waveCrest * 1.65 * hw);
            charIdx = clamp(charIdx + idxShift, 1, RAMP_LEN - 1);
            if (waveCrest > 0.62 && lum > 155) {
              extraGlow += (waveCrest - 0.62) * 0.45 * hw;
            }
          }
        } else if (reg === R_EYE_L || reg === R_EYE_R) {
          px += faceBreathX;
          py += faceBreathY;
          if (elapsed >= tLock) {
            const res = eyeSystem.evaluateEyeCell(i, lum);
            lum = res.lum;
            if (lum < 14) {
              charIdx = 0;
            } else {
              charIdx = clamp(Math.floor(Math.pow(lum / 255, 0.92) * (RAMP_LEN - 1)), 1, RAMP_LEN - 1);
            }
            extraGlow += res.shimmer * 0.78;
          }
        } else if (reg === R_FACE || reg === R_BINDI) {
          px += faceBreathX;
          py += faceBreathY;
        } else if (reg === R_HAND) {
          px += faceBreathX * 0.55;
          py += handBreathY;
        } else if (reg === R_BODY) {
          py += bodyBreathY;
        }

        if (elapsed >= tLock && charIdx > 0 && reg !== R_BINDI && reg !== R_EYE_L && reg !== R_EYE_R) {
          const flicker = Math.sin(elapsed * (1.8 + seedA[i] * 2.9) + seedB[i] * 62.8);
          const hiWeight = lum > 155 ? 1.0 : 0.42;
          lum = clamp(lum + flicker * 11 * hiWeight, 22, 255);
          if (seedC[i] > 0.86 && lum > 135 && flicker > 0.82) {
            charIdx = clamp(charIdx + (seedA[i] > 0.5 ? 1 : -1), 1, RAMP_LEN - 1);
          }
        }

        let forceX = 0;
        let forceY = 0;
        let rippleGlint = 0;

        if (interactRamp > 0.01 && elapsed >= tLock) {
          const resp = reg === R_HAIR ? 1.72
            : (reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 0.24
            : reg === R_FACE ? 0.42
            : 0.92;

          if (cursor.active) {
            const dx = px - cursor.px;
            const dy = py - cursor.py;
            const d2 = dx * dx + dy * dy;
            if (d2 < curRadiusSq && d2 > 0.001) {
              const dist = Math.sqrt(d2);
              const falloff = 1 - dist / curRadius;
              const smoothF = falloff * falloff * (3 - 2 * falloff);
              const nx = dx / dist;
              const ny = dy / dist;

              const push = 310 * smoothF * resp * interactRamp;
              forceX += nx * push - ny * push * 0.16;
              forceY += ny * push + nx * push * 0.16;

              if (reg === R_HAIR && cursor.speed > 12) {
                const drag = smoothF * 0.52 * hairWeight[i] * interactRamp;
                forceX += cursor.vx * drag;
                forceY += cursor.vy * drag;
              }

              rippleGlint += smoothF * 28 * resp;
            }
          }

          for (let r = 0; r < ripples.length; r++) {
            const rp = ripples[r];
            const dx = px - rp.x;
            const dy = py - rp.y;
            const dist = Math.hypot(dx, dy);
            const band = Math.abs(dist - rp.radius);
            if (band < 26 && dist > 1) {
              const wave = Math.cos((band / 26) * Math.PI * 0.5);
              const env = (1 - rp.age / rp.life) * rp.strength * wave * wave;
              const nx = dx / dist;
              const ny = dy / dist;
              const rPush = 240 * env * resp * interactRamp;
              forceX += nx * rPush;
              forceY += ny * rPush;
              rippleGlint += env * 34;
            }
          }
        }

        let vx = (curVelX[i] + (forceX - curOffX[i] * springK) * dt) * damping;
        let vy = (curVelY[i] + (forceY - curOffY[i] * springK) * dt) * damping;
        let ox = curOffX[i] + vx * dt;
        let oy = curOffY[i] + vy * dt;

        const maxDisp = reg === R_HAIR ? 34 : (reg === R_FACE || reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 7.5 : 20;
        const dMag = Math.hypot(ox, oy);
        if (dMag > maxDisp) {
          const s = maxDisp / dMag;
          ox *= s;
          oy *= s;
        }

        curVelX[i] = vx;
        curVelY[i] = vy;
        curOffX[i] = ox;
        curOffY[i] = oy;

        px += ox;
        py += oy;

        if (rippleGlint > 0.5 && charIdx > 0) {
          lum = clamp(lum + rippleGlint, 0, 255);
          extraGlow += Math.min(0.45, rippleGlint / 90);
        }

        if (charIdx <= 0 || lum < 16) continue;

        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -24 || sx > vw + 24 || sy < -24 || sy > vh + 24) continue;

        const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = charIdx;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;

        if (lum > GLOW_THRESHOLD || extraGlow > 0.14) {
          const gStrength = clamp(((lum - (GLOW_THRESHOLD - 6)) / 75) * 0.55 + extraGlow, 0.1, 1.0);
          glowChar[glowCnt] = charIdx;
          glowX[glowCnt] = sx;
          glowY[glowCnt] = sy;
          glowAlpha[glowCnt] = gStrength;
          glowCnt++;
        }
      }

      if (elapsed < PHASE1_END + 0.35) {
        const dustFade = smoothstep(0.0, 0.45, elapsed) * (1 - smoothstep(PHASE1_END - 0.9, PHASE1_END + 0.2, elapsed));
        const frontierY = clamp((elapsed / (PHASE1_END - 0.25)) * SRC_H, 0, SRC_H);
        for (let k = 0; k < INTRO_PARTICLES; k++) {
          const p = introP[k];
          const py = ((p.y + elapsed * p.speed) % (SRC_H + 140)) - 70;
          const distAhead = py - frontierY;
          if (distAhead > 110 || py < -30) continue;
          const localFade = dustFade * (1 - smoothstep(15, 110, distAhead));
          const lum = p.lum * localFade;
          if (lum < 22) continue;

          const px = p.x + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp;
          const sx = offX + px * scale;
          const sy = offY + py * scale;
          if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

          const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
          const pos = bucketCnt[bIdx]++;
          bucketChar[bIdx][pos] = p.glyphIdx;
          bucketX[bIdx][pos] = sx;
          bucketY[bIdx][pos] = sy;
        }
      }

      if (elapsed > 3.2 && strayParticles.length > 0) {
        const strayRamp = smoothstep(3.2, 6.2, elapsed);
        for (let k = 0; k < strayParticles.length; k++) {
          const sp = strayParticles[k];
          const hi = sp.homeIdx;
          if (elapsed < lockTime[hi]) continue;

          const cycle = ((elapsed + sp.phase) % sp.period) / sp.period;
          if (cycle > 0.68) continue;
          const p = cycle / 0.68;
          const arc = Math.sin(p * Math.PI);
          const arcSmooth = arc * arc;

          const px = baseX[hi] + sp.driftX * arcSmooth * wind.gust
            + Math.sin(p * Math.PI * 2 * sp.curlFreq + sp.phase) * 5.5 * arc;
          const py = baseY[hi] + sp.driftY * arcSmooth
            + Math.cos(p * Math.PI * 2 + sp.phase) * 4.5 * arc;

          const sx = offX + px * scale;
          const sy = offY + py * scale;
          if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

          const lum = (92 + 78 * arc) * strayRamp;
          if (lum < 22) continue;

          const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
          const pos = bucketCnt[bIdx]++;
          bucketChar[bIdx][pos] = sp.glyphIdx;
          bucketX[bIdx][pos] = sx;
          bucketY[bIdx][pos] = sy;
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, vw, vh);

      const fontSize = Math.max(5.5, CELL_H * scale * 1.13);
      ctx.font = `500 ${fontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", "Liberation Mono", "Courier New", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let b = 0; b < BUCKETS; b++) {
        const cnt = bucketCnt[b];
        if (cnt === 0) continue;
        ctx.fillStyle = PALETTE[b];
        const chars = bucketChar[b];
        const xs = bucketX[b];
        const ys = bucketY[b];
        for (let j = 0; j < cnt; j++) {
          ctx.fillText(RAMP[chars[j]], xs[j], ys[j]);
        }
      }

      if (glowCnt > 0) {
        const gw = glowCanvas.width;
        const gh = glowCanvas.height;
        const gsx = gw / vw;
        const gsy = gh / vh;

        glowCtx.clearRect(0, 0, gw, gh);
        const gFontSize = Math.max(2.5, fontSize * gsy * 1.18);
        glowCtx.font = `600 ${gFontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", monospace`;
        glowCtx.textAlign = 'center';
        glowCtx.textBaseline = 'middle';
        glowCtx.fillStyle = 'rgba(236, 244, 255, 0.85)';

        for (let j = 0; j < glowCnt; j++) {
          if (glowAlpha[j] > 0.22) {
            glowCtx.fillText(RAMP[glowChar[j]], glowX[j] * gsx, glowY[j] * gsy);
          }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = GLOW_ALPHA;
        if ('filter' in ctx) {
          ctx.filter = 'blur(3.5px)';
        }
        ctx.drawImage(glowCanvas, 0, 0, vw, vh);
        ctx.restore();
      }

      rafId = requestAnimationFrame(renderFrame);
    }

    rafId = requestAnimationFrame(renderFrame);

    return {
      setElapsed(t) { manualElapsed = t; },
      clearElapsed() { manualElapsed = null; startTime = performance.now(); },
      setCursor(x, y) { cursor.onMove(x, y); },
      clearCursor() { cursor.onLeave(); },
      getStats() {
        return {
          cells: N,
          scale: camera.scale,
          zoomProgress: camera.zoomProgress,
          gazeX: eyeSystem.gazeX,
          gazeY: eyeSystem.gazeY,
          profile: PROFILE,
        };
      },
      destroy() {
        destroyed = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (ac) {
          ac.abort();
        } else {
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerdown', onPointerDown);
          window.removeEventListener('pointerleave', onPointerLeave);
          window.removeEventListener('blur', onPointerLeave);
          window.removeEventListener('resize', onResize);
        }
      }
    };
  }

  function startWithData(data) {
    if (activeInstance) {
      activeInstance.destroy();
      activeInstance = null;
    }
    window.PORTRAIT_DATA = data;
    activeInstance = createWallpaperInstance(data);
  }

  window.__WALLPAPER__ = {
    setElapsed(t) { if (activeInstance) activeInstance.setElapsed(t); },
    clearElapsed() { if (activeInstance) activeInstance.clearElapsed(); },
    setCursor(x, y) { if (activeInstance) activeInstance.setCursor(x, y); },
    clearCursor() { if (activeInstance) activeInstance.clearCursor(); },
    getStats() { return activeInstance ? activeInstance.getStats() : null; },
    reload(newData) { startWithData(newData); },
  };

  // =========================================================================
  // AUTO-OPTIMIZING BROWSER GENERATOR & CONTINUOUS PHOTO WATCHER
  // Runs automatically on index.html open & hot-reloads whenever photo changes
  // =========================================================================
  const CANDIDATE_IMAGES = ['source.png', 'source.jpg', 'source.jpeg', 'source.webp'];
  const MAX_DECODE_DIM = 1280;

  async function decodeBlobToRgba(blob) {
    const offCanvas = document.createElement('canvas');
    const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });

    let srcW, srcH, drawSource, cleanup;
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      srcW = bmp.width;
      srcH = bmp.height;
      drawSource = bmp;
      cleanup = () => bmp.close();
    } else {
      const url = URL.createObjectURL(blob);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      srcW = img.naturalWidth;
      srcH = img.naturalHeight;
      drawSource = img;
      cleanup = () => URL.revokeObjectURL(url);
    }

    const scale = Math.min(1, MAX_DECODE_DIM / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    offCanvas.width = w;
    offCanvas.height = h;
    offCtx.drawImage(drawSource, 0, 0, w, h);
    cleanup();

    const rgba = offCtx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, rgba };
  }

  function fastHashBytes(bytes) {
    let h = 2166136261 >>> 0;
    const step = Math.max(1, Math.floor(bytes.length / 4096));
    for (let i = 0; i < bytes.length; i += step) {
      h ^= bytes[i];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return `${bytes.length}:${h}`;
  }

  async function findActiveImageUrl() {
    for (const name of CANDIDATE_IMAGES) {
      try {
        const res = await fetch(`${name}?_=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
        if (res.ok) return name;
        if (res.status === 405 || res.status === 501) {
          const getRes = await fetch(`${name}?_=${Date.now()}`, { cache: 'no-store' });
          if (getRes.ok) return name;
        }
      } catch (_) {
        // try next candidate
      }
    }
    return null;
  }

  async function generateFromBlobAndApply(blob) {
    const gen = window.PortraitGenerator;
    if (!gen || typeof gen.generatePortraitDataFromRgba !== 'function') {
      return false;
    }
    const { width, height, rgba } = await decodeBlobToRgba(blob);
    const data = gen.generatePortraitDataFromRgba({ width, height, rgba });
    startWithData(data);
    return true;
  }

  // =========================================================================
  // LOADING SCREEN & UPLOAD HANDLER
  // =========================================================================
  const uploadUi = document.getElementById('upload-ui');
  const uploadInput = document.getElementById('photo-upload');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingGlyphs = document.getElementById('loading-glyphs');
  const loadingTitle = document.getElementById('loading-title');
  const loadingStep = document.getElementById('loading-step');
  const loadingBarFill = document.getElementById('loading-bar-fill');

  let glyphTimer = null;
  let glyphFrame = 0;
  const GLYPH_SET = ['@', '#', '%', '*', '+', '~', ':', '.', '!', '?', '&', '0'];

  const nextPaint = () => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function showLoading(title, step, pct) {
    if (!loadingOverlay) return;
    if (loadingTitle) loadingTitle.textContent = title || 'Generating Portrait';
    if (loadingStep) loadingStep.textContent = step || 'Processing...';
    if (loadingBarFill) loadingBarFill.style.width = `${clamp(pct || 0, 0, 100)}%`;

    if (!loadingOverlay.classList.contains('active')) {
      loadingOverlay.classList.add('active');
      loadingOverlay.setAttribute('aria-hidden', 'false');
      if (glyphTimer) clearInterval(glyphTimer);
      glyphTimer = setInterval(() => {
        if (!loadingGlyphs) return;
        glyphFrame++;
        let row = '';
        for (let k = 0; k < 8; k++) {
          row += GLYPH_SET[(glyphFrame + k * 2) % GLYPH_SET.length] + (k < 7 ? ' ' : '');
        }
        loadingGlyphs.textContent = row;
      }, 90);
    }
  }

  function hideLoading() {
    if (!loadingOverlay) return;
    loadingOverlay.classList.remove('active');
    loadingOverlay.setAttribute('aria-hidden', 'true');
    if (glyphTimer) {
      clearInterval(glyphTimer);
      glyphTimer = null;
    }
  }

  async function processUploadedFile(file) {
    const gen = window.PortraitGenerator;
    if (!gen || typeof gen.generatePortraitDataFromRgba !== 'function') {
      throw new Error('Portrait generator is not loaded.');
    }

    showLoading('Generating Portrait', 'Reading uploaded photo...', 18);
    await nextPaint();

    const { width, height, rgba } = await decodeBlobToRgba(file);
    showLoading('Generating Portrait', 'Optimizing contrast, eyes & hair...', 58);
    await waitMs(180);
    await nextPaint();

    const data = gen.generatePortraitDataFromRgba({ width, height, rgba });
    showLoading('Generating Portrait', 'Building Living ASCII Portrait...', 94);
    await waitMs(140);

    hasManualUpload = true;
    startWithData(data);
    showLoading('Generating Portrait', 'Ready!', 100);
    await waitMs(120);
    hideLoading();
  }

  if (uploadUi) {
    uploadUi.addEventListener('pointerdown', (e) => e.stopPropagation());
    uploadUi.addEventListener('click', (e) => e.stopPropagation());
  }

  if (uploadInput) {
    uploadInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      uploadInput.value = '';
      if (!file) return;
      try {
        await processUploadedFile(file);
      } catch (err) {
        console.error('Failed to process uploaded image:', err);
        showLoading('Upload Error', 'Could not read image. Please try PNG/JPG.', 100);
        await waitMs(1500);
        hideLoading();
      }
    });
  }

  // Drag-and-drop image support (works on both HTTP and file://)
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && (!file.type || file.type.startsWith('image/'))) {
      try {
        await processUploadedFile(file);
      } catch (err) {
        console.error('Failed to process dropped image:', err);
        showLoading('Upload Error', 'Could not read dropped image.', 100);
        await waitMs(1500);
        hideLoading();
      }
    }
  });

  function startFallbackOrHeart() {
    if (window.PORTRAIT_DATA && window.PORTRAIT_DATA.cells && window.PORTRAIT_DATA.cells.length > 0) {
      startWithData(window.PORTRAIT_DATA);
    } else {
      startWithData(createHeartPortraitData());
    }
  }

  async function bootAutoRunner() {
    const canFetch = window.location.protocol !== 'file:' && typeof window.PortraitGenerator === 'object';
    if (!canFetch) {
      startFallbackOrHeart();
      return;
    }

    let activeUrl = null;
    let lastHeaderSig = '';
    let lastByteSig = '';
    let checking = false;

    async function fetchAndUpdate(url, force) {
      const res = await fetch(`${url}?_=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return false;
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const byteSig = fastHashBytes(bytes);
      const headerSig = [
        res.headers.get('etag') || '',
        res.headers.get('last-modified') || '',
        res.headers.get('content-length') || String(bytes.length),
      ].join('|');

      if (!force && byteSig === lastByteSig) {
        lastHeaderSig = headerSig;
        return false;
      }

      const blob = new Blob([bytes], { type: res.headers.get('content-type') || 'image/png' });
      const ok = await generateFromBlobAndApply(blob);
      if (ok) {
        hasManualUpload = false;
        lastByteSig = byteSig;
        lastHeaderSig = headerSig;
      }
      return ok;
    }

    // 1) Initial auto-generation immediately when index.html opens
    try {
      activeUrl = await findActiveImageUrl();
      if (activeUrl) {
        const applied = await fetchAndUpdate(activeUrl, true);
        if (!applied) {
          startWithData(createHeartPortraitData());
        }
      } else {
        // No image in folder -> draw ASCII heart
        startWithData(createHeartPortraitData());
      }
    } catch (err) {
      console.warn('Live portrait generation failed, falling back to heart:', err);
      startWithData(createHeartPortraitData());
    }

    // 2) Keep watching source image continuously while index.html is open
    async function pollPhotoChange() {
      if (checking) return;
      checking = true;
      try {
        if (!activeUrl) {
          activeUrl = await findActiveImageUrl();
          if (activeUrl) await fetchAndUpdate(activeUrl, false);
          return;
        }

        const headRes = await fetch(`${activeUrl}?_=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
        if (headRes.ok) {
          const etag = headRes.headers.get('etag') || '';
          const lm = headRes.headers.get('last-modified') || '';
          const cl = headRes.headers.get('content-length') || '';
          const hSig = `${etag}|${lm}|${cl}`;
          if ((etag || lm || cl) && hSig === lastHeaderSig) {
            return;
          }
          await fetchAndUpdate(activeUrl, false);
        } else if (headRes.status === 405 || headRes.status === 501) {
          await fetchAndUpdate(activeUrl, false);
        } else {
          // Image removed or renamed -> check another extension, else draw heart
          activeUrl = await findActiveImageUrl();
          if (activeUrl) {
            await fetchAndUpdate(activeUrl, false);
          } else {
            lastHeaderSig = '';
            lastByteSig = '';
            if (!hasManualUpload) {
              startWithData(createHeartPortraitData());
            }
          }
        }
      } catch (_) {
        // Ignore transient server/network hiccups during file replacement
      } finally {
        checking = false;
      }
    }

    setInterval(pollPhotoChange, 2000);
    window.addEventListener('focus', pollPhotoChange);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollPhotoChange();
    });
  }

  bootAutoRunner();
})();
