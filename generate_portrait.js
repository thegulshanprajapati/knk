#!/usr/bin/env node
/**
 * Universal Auto-Optimizing Generator for Living ASCII Portrait.
 *
 * Works in BOTH:
 *   1) Browser (loaded via <script src="generate_portrait.js"> as window.PortraitGenerator)
 *   2) Node.js CLI (zero external dependencies):
 *        node generate_portrait.js
 *        node generate_portrait.js --watch
 *        node generate_portrait.js --serve --port 3000
 *
 * Automatically analyzes each photo (background, aspect ratio, exposure/dynamic range,
 * sharpness, skin/face/eyes/bindi/hair/body regions) and emits `portrait-data.js`
 * + an adaptive `profile` & `bounds` so `wallpaper.js` optimizes framing, contrast,
 * zoom, glow, and motion to match the photo.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(true);
  } else {
    root.PortraitGenerator = factory(false);
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function (isNode) {
  'use strict';

  const RAMP = ' .,:;-~=+*!?#%@08&$';
  const RAMP_LEN = RAMP.length;

  // Region IDs expected by wallpaper.js
  const R_HAIR = 1;
  const R_FACE = 2;
  const R_EYE_L = 3;
  const R_EYE_R = 4;
  const R_BINDI = 5;
  const R_HAND = 6;
  const R_BODY = 7;

  // Virtual canvas coordinate space expected by wallpaper.js
  const DEFAULT_SRC_W = 678;
  const DEFAULT_SRC_H = 403;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // ---------------------------------------------------------------------------
  // Pure-JS PNG Decoder (Node.js only; browser uses native Canvas / ImageBitmap)
  // ---------------------------------------------------------------------------

  function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
  }

  function unfilterScanlines(raw, width, height, bpp, stride, offset) {
    const pixels = new Uint8Array(height * stride);
    let pos = offset;

    for (let y = 0; y < height; y++) {
      const ft = raw[pos];
      pos += 1;
      const rs = y * stride;
      const ps = rs - stride;

      if (ft === 0) {
        pixels.set(raw.subarray(pos, pos + stride), rs);
      } else if (ft === 1) {
        for (let x = 0; x < bpp; x++) {
          pixels[rs + x] = raw[pos + x];
        }
        for (let x = bpp; x < stride; x++) {
          pixels[rs + x] = (raw[pos + x] + pixels[rs + x - bpp]) & 0xff;
        }
      } else if (ft === 2) {
        if (y === 0) {
          pixels.set(raw.subarray(pos, pos + stride), rs);
        } else {
          for (let x = 0; x < stride; x++) {
            pixels[rs + x] = (raw[pos + x] + pixels[ps + x]) & 0xff;
          }
        }
      } else if (ft === 3) {
        if (y === 0) {
          for (let x = 0; x < bpp; x++) {
            pixels[rs + x] = raw[pos + x];
          }
          for (let x = bpp; x < stride; x++) {
            pixels[rs + x] = (raw[pos + x] + (pixels[rs + x - bpp] >> 1)) & 0xff;
          }
        } else {
          for (let x = 0; x < bpp; x++) {
            pixels[rs + x] = (raw[pos + x] + (pixels[ps + x] >> 1)) & 0xff;
          }
          for (let x = bpp; x < stride; x++) {
            pixels[rs + x] =
              (raw[pos + x] + ((pixels[rs + x - bpp] + pixels[ps + x]) >> 1)) & 0xff;
          }
        }
      } else if (ft === 4) {
        if (y === 0) {
          for (let x = 0; x < bpp; x++) {
            pixels[rs + x] = raw[pos + x];
          }
          for (let x = bpp; x < stride; x++) {
            pixels[rs + x] = (raw[pos + x] + pixels[rs + x - bpp]) & 0xff;
          }
        } else {
          for (let x = 0; x < bpp; x++) {
            pixels[rs + x] = (raw[pos + x] + pixels[ps + x]) & 0xff;
          }
          for (let x = bpp; x < stride; x++) {
            pixels[rs + x] =
              (raw[pos + x] +
                paeth(pixels[rs + x - bpp], pixels[ps + x], pixels[ps + x - bpp])) &
              0xff;
          }
        }
      } else {
        throw new Error(`Unsupported PNG filter type: ${ft}`);
      }
      pos += stride;
    }

    return { pixels, nextOffset: pos };
  }

  function unpackSubbyte(buf, width, height, bitDepth, stride) {
    const out = new Uint8Array(width * height);
    const mask = (1 << bitDepth) - 1;
    const perByte = 8 / bitDepth;

    for (let y = 0; y < height; y++) {
      const rs = y * stride;
      const os = y * width;
      for (let x = 0; x < width; x++) {
        const b = buf[rs + Math.floor(x / perByte)];
        const shift = (perByte - 1 - (x % perByte)) * bitDepth;
        out[os + x] = (b >> shift) & mask;
      }
    }
    return out;
  }

  function toRgba(buf, w, h, ct, bd, palette, trns) {
    const n = w * h;
    const rgba = new Uint8Array(n * 4);
    const step = bd === 16 ? 2 : 1;

    if (ct === 6 && bd === 8) {
      return buf;
    }
    if (ct === 6) {
      for (let i = 0; i < n; i++) {
        const si = i * 8;
        const di = i * 4;
        rgba[di] = buf[si];
        rgba[di + 1] = buf[si + 2];
        rgba[di + 2] = buf[si + 4];
        rgba[di + 3] = buf[si + 6];
      }
      return rgba;
    }
    if (ct === 2) {
      const hasTrns = trns.length >= 6;
      const trR = hasTrns ? ((trns[0] << 8) | trns[1]) >> (bd - 8) : -1;
      const trG = hasTrns ? ((trns[2] << 8) | trns[3]) >> (bd - 8) : -1;
      const trB = hasTrns ? ((trns[4] << 8) | trns[5]) >> (bd - 8) : -1;
      for (let i = 0; i < n; i++) {
        const si = i * 3 * step;
        const di = i * 4;
        const r = buf[si];
        const g = buf[si + step];
        const b = buf[si + 2 * step];
        rgba[di] = r;
        rgba[di + 1] = g;
        rgba[di + 2] = b;
        rgba[di + 3] = hasTrns && r === trR && g === trG && b === trB ? 0 : 255;
      }
      return rgba;
    }
    if (ct === 0) {
      const scale = bd < 8 ? Math.floor(255 / ((1 << bd) - 1)) : 1;
      for (let i = 0; i < n; i++) {
        const v = buf[i * step] * scale;
        const di = i * 4;
        rgba[di] = v;
        rgba[di + 1] = v;
        rgba[di + 2] = v;
        rgba[di + 3] = 255;
      }
      return rgba;
    }
    if (ct === 4) {
      for (let i = 0; i < n; i++) {
        const si = i * 2 * step;
        const di = i * 4;
        const v = buf[si];
        rgba[di] = v;
        rgba[di + 1] = v;
        rgba[di + 2] = v;
        rgba[di + 3] = buf[si + step];
      }
      return rgba;
    }
    if (ct === 3) {
      const plen = Math.floor(palette.length / 3);
      const tlen = trns.length;
      for (let i = 0; i < n; i++) {
        const idx = buf[i];
        const di = i * 4;
        if (idx < plen) {
          const pi = idx * 3;
          rgba[di] = palette[pi];
          rgba[di + 1] = palette[pi + 1];
          rgba[di + 2] = palette[pi + 2];
        }
        rgba[di + 3] = idx < tlen ? trns[idx] : 255;
      }
      return rgba;
    }
    throw new Error(`Unsupported color type ${ct}`);
  }

  function readPngRgba(filePath) {
    if (!isNode) {
      throw new Error('readPngRgba is only available in Node.js');
    }
    const fs = require('fs');
    const zlib = require('zlib');
    const fileBuf = fs.readFileSync(filePath);
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (fileBuf.length < 8 || !fileBuf.subarray(0, 8).equals(sig)) {
      throw new Error(`${filePath} is not a valid PNG file.`);
    }

    let offset = 8;
    const idatChunks = [];
    let palette = Buffer.alloc(0);
    let trns = Buffer.alloc(0);
    let w = 0;
    let h = 0;
    let bd = 0;
    let ct = 0;
    let interlace = 0;

    while (offset + 8 <= fileBuf.length) {
      const length = fileBuf.readUInt32BE(offset);
      const ctype = fileBuf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      const cdata = fileBuf.subarray(dataStart, dataEnd);
      offset = dataEnd + 4;

      if (ctype === 'IHDR') {
        w = cdata.readUInt32BE(0);
        h = cdata.readUInt32BE(4);
        bd = cdata[8];
        ct = cdata[9];
        const comp = cdata[10];
        const filt = cdata[11];
        interlace = cdata[12];
        if (comp !== 0 || filt !== 0) {
          throw new Error('Unsupported PNG compression/filter method.');
        }
      } else if (ctype === 'PLTE') {
        palette = cdata;
      } else if (ctype === 'tRNS') {
        trns = cdata;
      } else if (ctype === 'IDAT') {
        idatChunks.push(cdata);
      } else if (ctype === 'IEND') {
        break;
      }
    }

    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    const channelMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const channels = channelMap[ct];
    if (channels === undefined) {
      throw new Error(`Unsupported PNG color type: ${ct}`);
    }

    function decodePass(pw, ph, passOffset) {
      if (bd < 8) {
        const stride = Math.floor((pw * bd + 7) / 8);
        const { pixels, nextOffset } = unfilterScanlines(raw, pw, ph, 1, stride, passOffset);
        return { buf: unpackSubbyte(pixels, pw, ph, bd, stride), nextOffset };
      }
      const sampleBytes = bd / 8;
      const bpp = channels * sampleBytes;
      const stride = pw * bpp;
      const { pixels, nextOffset } = unfilterScanlines(raw, pw, ph, bpp, stride, passOffset);
      return { buf: pixels, nextOffset };
    }

    if (interlace === 0) {
      const { buf } = decodePass(w, h, 0);
      const rgba = toRgba(buf, w, h, ct, bd, palette, trns);
      return { width: w, height: h, rgba };
    }

    if (interlace === 1) {
      const adam7 = [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ];
      const rgba = new Uint8Array(w * h * 4);
      let pos = 0;

      for (const [x0, y0, dx, dy] of adam7) {
        const pw = Math.floor((w - x0 + dx - 1) / dx);
        const ph = Math.floor((h - y0 + dy - 1) / dy);
        if (pw <= 0 || ph <= 0) continue;
        const { buf, nextOffset } = decodePass(pw, ph, pos);
        pos = nextOffset;
        const prgba = toRgba(buf, pw, ph, ct, bd, palette, trns);
        for (let py = 0; py < ph; py++) {
          const oy = y0 + py * dy;
          for (let px = 0; px < pw; px++) {
            const ox = x0 + px * dx;
            const si = (py * pw + px) * 4;
            const di = (oy * w + ox) * 4;
            rgba[di] = prgba[si];
            rgba[di + 1] = prgba[si + 1];
            rgba[di + 2] = prgba[si + 2];
            rgba[di + 3] = prgba[si + 3];
          }
        }
      }
      return { width: w, height: h, rgba };
    }

    throw new Error(`Unsupported PNG interlace method: ${interlace}`);
  }

  // ---------------------------------------------------------------------------
  // Background Detection & Soft-Edge Removal (for opaque studio/solid PNGs/JPGs)
  // ---------------------------------------------------------------------------

  function medianOf(arr) {
    if (arr.length === 0) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length * 0.5)];
  }

  function maybeRemoveUniformBg(w, h, rgba, tol = 36.0) {
    let transparentCount = 0;
    const upperSamples = [];
    const allBorderSamples = [];
    const step = Math.max(1, Math.floor(Math.min(w, h) / 60));

    for (let x = 0; x < w; x += step) {
      for (const y of [0, h - 1]) {
        const i = (y * w + x) * 4;
        if (rgba[i + 3] < 240) transparentCount += 1;
        const rgb = [rgba[i], rgba[i + 1], rgba[i + 2]];
        allBorderSamples.push(rgb);
        if (y === 0) upperSamples.push(rgb);
      }
    }
    for (let y = 0; y < h; y += step) {
      for (const x of [0, w - 1]) {
        const i = (y * w + x) * 4;
        if (rgba[i + 3] < 240) transparentCount += 1;
        const rgb = [rgba[i], rgba[i + 1], rgba[i + 2]];
        allBorderSamples.push(rgb);
        if (y < h * 0.78) upperSamples.push(rgb);
      }
    }

    if (transparentCount > Math.max(4, Math.floor(allBorderSamples.length / 10))) {
      return false; // Already has alpha cutout
    }

    const refSamples = upperSamples.length >= 16 ? upperSamples : allBorderSamples;
    const mr = medianOf(refSamples.map((c) => c[0]));
    const mg = medianOf(refSamples.map((c) => c[1]));
    const mb = medianOf(refSamples.map((c) => c[2]));

    let close = 0;
    let distSum = 0;
    for (let k = 0; k < refSamples.length; k++) {
      const [r, g, b] = refSamples[k];
      const d = Math.hypot(r - mr, g - mg, b - mb);
      distSum += d;
      if (d <= tol) close += 1;
    }
    if (close / refSamples.length < 0.72) {
      return false; // Complex/natural scene; keep full frame
    }

    const meanSpread = distSum / refSamples.length;
    const adaptiveTol = clamp(Math.max(tol, meanSpread * 2.5 + 16), 28, 52);
    const tolSq = adaptiveTol * adaptiveTol;
    const stepGradSq = 24 * 24;

    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let qHead = 0;
    let qTail = 0;

    function tryPush(px, py, prevIdx) {
      const idx = py * w + px;
      if (visited[idx]) return;
      const i = idx * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const dr = r - mr;
      const dg = g - mg;
      const db = b - mb;
      if (dr * dr + dg * dg + db * db > tolSq) return;

      if (prevIdx >= 0) {
        const pi = prevIdx * 4;
        const gr = r - rgba[pi];
        const gg = g - rgba[pi + 1];
        const gb = b - rgba[pi + 2];
        if (gr * gr + gg * gg + gb * gb > stepGradSq) return;
      }

      visited[idx] = 1;
      queue[qTail++] = idx;
    }

    for (let x = 0; x < w; x++) {
      tryPush(x, 0, -1);
      tryPush(x, h - 1, -1);
    }
    for (let y = 0; y < h; y++) {
      tryPush(0, y, -1);
      tryPush(w - 1, y, -1);
    }

    while (qHead < qTail) {
      const idx = queue[qHead++];
      rgba[idx * 4 + 3] = 0;
      const cx = idx % w;
      const cy = Math.floor(idx / w);
      if (cx > 0) tryPush(cx - 1, cy, idx);
      if (cx + 1 < w) tryPush(cx + 1, cy, idx);
      if (cy > 0) tryPush(cx, cy - 1, idx);
      if (cy + 1 < h) tryPush(cx, cy + 1, idx);
    }

    // 1-px soft edge feather along removed background boundary
    for (let k = 0; k < qTail; k++) {
      const idx = queue[k];
      const cx = idx % w;
      const cy = Math.floor(idx / w);
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const nIdx = ny * w + nx;
        if (visited[nIdx]) continue;
        const ni = nIdx * 4;
        if (rgba[ni + 3] === 0) continue;
        const d = Math.hypot(rgba[ni] - mr, rgba[ni + 1] - mg, rgba[ni + 2] - mb);
        if (d < adaptiveTol * 1.45) {
          const factor = clamp((d - adaptiveTol * 0.65) / (adaptiveTol * 0.8), 0.25, 1.0);
          rgba[ni + 3] = Math.round(rgba[ni + 3] * factor);
        }
      }
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // Feature Segmentation Helpers (Skin, Faces, Eyes, Bindi, Hair)
  // ---------------------------------------------------------------------------

  function isSkinRgb(r, g, b) {
    // Supports light, medium, warm, and deeper skin tones while rejecting white/gray/teal/yellow fabrics
    if (r < 55 || r <= g || r <= b) return false;
    if (r - g < 8 || r - Math.min(g, b) < 14) return false;
    const cb = 128.0 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128.0 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    return cb >= 76.0 && cb <= 128.0 && cr >= 133.0 && cr <= 180.0;
  }

  function isHairRgb(r, g, b) {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum < 58.0 && g <= r + 6 && chroma < 30.0) return true;
    if (lum < 82.0 && chroma < 18.0 && g <= r + 4) return true;
    return false;
  }

  function findConnectedComponents(mask, rows, cols, minSize = 8) {
    const seen = new Uint8Array(rows * cols);
    const queue = new Int32Array(rows * cols);
    const comps = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const startIdx = r * cols + c;
        if (!mask[r][c] || seen[startIdx]) continue;

        const comp = [];
        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = startIdx;
        seen[startIdx] = 1;

        while (qHead < qTail) {
          const idx = queue[qHead++];
          const cr = Math.floor(idx / cols);
          const cc = idx % cols;
          comp.push([cr, cc]);

          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              const nr = cr + dr;
              const nc = cc + dc;
              if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
                const nIdx = nr * cols + nc;
                if (mask[nr][nc] && !seen[nIdx]) {
                  seen[nIdx] = 1;
                  queue[qTail++] = nIdx;
                }
              }
            }
          }
        }

        if (comp.length >= minSize) {
          comps.push(comp);
        }
      }
    }

    comps.sort((a, b) => b.length - a.length);
    return comps;
  }

  function detectEyesInFace(faceCells, gridLum, gridAlpha, gridSkin, rows, cols, cellW, cellH) {
    let r0 = Infinity;
    let r1 = -Infinity;
    let c0 = Infinity;
    let c1 = -Infinity;
    for (const [r, c] of faceCells) {
      if (r < r0) r0 = r;
      if (r > r1) r1 = r;
      if (c < c0) c0 = c;
      if (c > c1) c1 = c;
    }

    const fh = r1 - r0 + 1;
    const fw = c1 - c0 + 1;
    if (fh < 10 || fw < 10) return null;

    const subSpans = [[c0, c1]];
    if (fw > fh * 1.3) {
      subSpans.push([c0, c0 + Math.floor(fw * 0.58)]);
      subSpans.push([c0 + Math.floor(fw * 0.42), c1]);
    }

    let bestScore = -1e9;
    let bestPair = null;

    for (const [sc0, sc1] of subSpans) {
      const subCells = faceCells.filter(([, c]) => c >= sc0 && c <= sc1);
      if (subCells.length < 40) continue;

      let sr0 = Infinity;
      let sr1 = -Infinity;
      for (const [r] of subCells) {
        if (r < sr0) sr0 = r;
        if (r > sr1) sr1 = r;
      }
      const sfh = sr1 - sr0 + 1;
      const sfw = sc1 - sc0 + 1;
      if (sfh < 10 || sfw < 10) continue;

      const eyMin = sr0 + Math.max(2, Math.floor(sfh * 0.20));
      const eyMax = sr0 + Math.min(sfh - 3, Math.floor(sfh * 0.60));
      const exMin = sc0 + Math.max(2, Math.floor(sfw * 0.14));
      const exMax = sc1 - Math.max(2, Math.floor(sfw * 0.14));
      if (eyMax <= eyMin || exMax <= exMin) continue;

      const candidates = [];
      for (let r = eyMin; r <= eyMax; r++) {
        for (let c = exMin; c <= exMax; c++) {
          if (gridAlpha[r][c] < 0.5) continue;
          const centerLum = gridLum[r][c];
          if (centerLum >= 155.0) continue;

          let ringSum = 0.0;
          let ringCnt = 0;
          let skinAbove = 0;
          let skinBelow = 0;
          let skinLeft = 0;
          let skinRight = 0;

          for (const dr of [-3, -2, 2, 3]) {
            for (const dc of [-3, -1, 1, 3]) {
              const nr = r + dr;
              const nc = c + dc;
              if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && gridAlpha[nr][nc] >= 0.5) {
                ringSum += gridLum[nr][nc];
                ringCnt += 1;
                if (gridSkin[nr][nc] > 0.30) {
                  if (dr < 0) skinAbove += 1;
                  else skinBelow += 1;
                  if (dc < 0) skinLeft += 1;
                  else skinRight += 1;
                }
              }
            }
          }

          if (ringCnt < 8 || Math.min(skinAbove, skinBelow, skinLeft, skinRight) < 1) {
            continue;
          }
          const ringAvg = ringSum / ringCnt;
          const contrast = ringAvg - centerLum;
          if (contrast > 13.0) {
            candidates.push([contrast, r, c]);
          }
        }
      }

      if (candidates.length < 2) continue;

      candidates.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
      const peaks = [];
      for (const [score, r, c] of candidates) {
        if (peaks.some(([, pr, pc]) => Math.abs(r - pr) <= 2 && Math.abs(c - pc) <= 3)) {
          continue;
        }
        peaks.push([score, r, c]);
        if (peaks.length >= 18) break;
      }

      for (let i = 0; i < peaks.length; i++) {
        const [s1, r1p, c1p] = peaks[i];
        for (let j = i + 1; j < peaks.length; j++) {
          const [s2, r2p, c2p] = peaks[j];
          let lc, lr, ls, rc, rr, rs;
          if (c1p > c2p) {
            lc = c2p; lr = r2p; ls = s2;
            rc = c1p; rr = r1p; rs = s1;
          } else {
            lc = c1p; lr = r1p; ls = s1;
            rc = c2p; rr = r2p; rs = s2;
          }

          const dx = rc - lc;
          const dy = Math.abs(rr - lr);
          if (dx < Math.max(4.0, sfw * 0.22) || dx > sfw * 0.62) continue;
          // Allow natural head tilt up to ~23 degrees
          if (dy > Math.max(2.5, dx * 0.42)) continue;

          const mc = Math.round((lc + rc) * 0.5);
          const mr = Math.round((lr + rr) * 0.5);
          if (
            gridAlpha[mr][mc] < 0.5 ||
            gridSkin[mr][mc] < 0.30 ||
            gridLum[mr][mc] < Math.min(gridLum[lr][lc], gridLum[rr][rc]) + 7
          ) {
            continue;
          }

          const cheekR = Math.min(rows - 1, mr + Math.max(2, Math.floor(dx * 0.35)));
          const cheekLum = 0.5 * (gridLum[cheekR][lc] + gridLum[cheekR][rc]);
          const pairScore =
            ls +
            rs +
            0.45 * (cheekLum - 0.5 * (gridLum[lr][lc] + gridLum[rr][rc])) -
            dy * 4.5;

          if (pairScore > bestScore) {
            bestScore = pairScore;
            // Express almond proportions in virtual screen pixels, then convert to grid cells
            const rx = Math.max(2.2, dx * 0.24);
            const rxPx = rx * cellW;
            const ryPx = rxPx * 0.56;
            const ry = Math.max(1.3, ryPx / cellH);
            bestPair = [
              [lc, lr, rx, ry],
              [rc, rr, rx, ry],
            ];
          }
        }
      }
    }

    return bestPair;
  }

  function detectBindi(lcx, lcy, rcx, rcy, gridLum, gridAlpha, faceCellsSet, rows, cols, cellW, cellH) {
    const dxPx = (rcx - lcx) * cellW;
    const dyPx = (rcy - lcy) * cellH;
    const distPx = Math.hypot(dxPx, dyPx);
    if (distPx < 10) return new Set();

    // Rotate eye-line vector by -90 deg in screen space to point up toward forehead
    const ux = dyPx / distPx;
    const uy = -dxPx / distPx;
    const midX = 0.5 * (lcx + rcx) * cellW;
    const midY = 0.5 * (lcy + rcy) * cellH;

    const searchX = midX + ux * distPx * 0.36;
    const searchY = midY + uy * distPx * 0.36;
    const estC = Math.round(searchX / cellW);
    const estR = Math.round(searchY / cellH);

    let bestR = -1;
    let bestC = -1;
    let bestContrast = 0;

    for (let r = Math.max(1, estR - 2); r <= Math.min(rows - 2, estR + 2); r++) {
      for (let c = Math.max(1, estC - 3); c <= Math.min(cols - 2, estC + 3); c++) {
        const k = r * cols + c;
        if (!faceCellsSet.has(k) || gridAlpha[r][c] < 0.6) continue;
        const center = gridLum[r][c];
        if (center > 125) continue;

        let ringSum = 0;
        let ringCnt = 0;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            if (Math.abs(dr) <= 1 && Math.abs(dc) <= 1) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && faceCellsSet.has(nr * cols + nc)) {
              ringSum += gridLum[nr][nc];
              ringCnt++;
            }
          }
        }
        if (ringCnt < 6) continue;
        const contrast = ringSum / ringCnt - center;
        if (contrast > 24 && contrast > bestContrast) {
          bestContrast = contrast;
          bestR = r;
          bestC = c;
        }
      }
    }

    const bindiSet = new Set();
    if (bestR >= 0) {
      const centerLum = gridLum[bestR][bestC];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = bestR + dr;
          const nc = bestC + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
            const k = nr * cols + nc;
            if (faceCellsSet.has(k) && gridLum[nr][nc] <= centerLum + 26) {
              bindiSet.add(k);
            }
          }
        }
      }
    }
    return bindiSet;
  }

  // ---------------------------------------------------------------------------
  // Main Auto-Optimizing Portrait Data Generation Pipeline (RGBA -> PORTRAIT_DATA)
  // ---------------------------------------------------------------------------

  function generatePortraitDataFromRgba({
    width: w,
    height: h,
    rgba: inputRgba,
    cols = 0,
    rows = 0,
    srcW = DEFAULT_SRC_W,
    srcH = DEFAULT_SRC_H,
    keepBg = false,
    sharpen = null,
    faceCenterOverride = null,
    leftEyeOverride = null,
    rightEyeOverride = null,
  }) {
    // Work on a copy so caller's buffer isn't mutated unexpectedly
    const rgba = new Uint8Array(inputRgba);

    if (!keepBg) {
      maybeRemoveUniformBg(w, h, rgba);
    }

    // 1) Opaque bounding box
    let bx0 = w;
    let by0 = h;
    let bx1 = -1;
    let by1 = -1;
    for (let y = 0; y < h; y++) {
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        if (rgba[rowOff + x * 4 + 3] > 20) {
          if (x < bx0) bx0 = x;
          if (x > bx1) bx1 = x;
          if (y < by0) by0 = y;
          if (y > by1) by1 = y;
        }
      }
    }
    if (bx1 < bx0 || by1 < by0) {
      throw new Error('No opaque pixels found in input image.');
    }

    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    const aspect = bw / bh;

    // 2) Auto-choose optimal ASCII grid resolution for subject aspect ratio
    if (cols <= 0 || rows <= 0) {
      if (aspect < 0.85) {
        cols = 340;
        rows = 142;
      } else if (aspect < 1.15) {
        cols = 280;
        rows = 117;
      } else {
        cols = 260;
        rows = 109;
      }
    }

    const cellW = srcW / cols;
    const cellH = srcH / rows;

    // 3) Adaptive framing inside virtual canvas
    // Portrait/square subjects preserve dramatic widescreen left space while wide shots fill cleanly
    let activeX0 = 215.0;
    if (aspect >= 1.15) {
      activeX0 = Math.max(12.0, 145.0 - (aspect - 1.15) * 210.0);
    } else if (aspect >= 0.85) {
      activeX0 = 165.0;
    }
    const activeX1 = srcW - 12.0;
    const activeY0 = 18.0;
    const activeY1 = srcH;
    const availW = activeX1 - activeX0;
    const availH = activeY1 - activeY0;

    const fitScale = Math.min(availW / bw, availH / bh);
    const drawW = bw * fitScale;
    const drawH = bh * fitScale;
    const rightBias = aspect < 1.15 ? 0.62 : 0.5;
    const dx0 = activeX0 + (availW - drawW) * rightBias;
    const dy0 = activeY1 - drawH;

    // 4) Area-sample image onto ASCII grid
    const makeGrid = () => Array.from({ length: rows }, () => new Float64Array(cols));
    const gridLum = makeGrid();
    const gridAlpha = makeGrid();
    const gridSkin = makeGrid();
    const gridHair = makeGrid();

    for (let r = 0; r < rows; r++) {
      const sy0 = (r * cellH - dy0) / fitScale + by0;
      const sy1 = ((r + 1) * cellH - dy0) / fitScale + by0;
      const iy0 = Math.max(0, Math.floor(sy0));
      const iy1 = Math.min(h - 1, Math.ceil(sy1));
      if (iy1 < iy0 || iy1 < 0 || iy0 >= h) continue;
      const stepY = Math.max(1, Math.floor((iy1 - iy0) / 4));

      for (let c = 0; c < cols; c++) {
        const sx0 = (c * cellW - dx0) / fitScale + bx0;
        const sx1 = ((c + 1) * cellW - dx0) / fitScale + bx0;
        const ix0 = Math.max(0, Math.floor(sx0));
        const ix1 = Math.min(w - 1, Math.ceil(sx1));
        if (ix1 < ix0 || ix1 < 0 || ix0 >= w) continue;
        const stepX = Math.max(1, Math.floor((ix1 - ix0) / 4));

        let cnt = 0;
        let sa = 0.0;
        let sl = 0.0;
        let sskin = 0;
        let shair = 0;

        for (let py = iy0; py <= iy1; py += stepY) {
          const rowOff = py * w * 4;
          for (let px = ix0; px <= ix1; px += stepX) {
            const i = rowOff + px * 4;
            const rr = rgba[i];
            const gg = rgba[i + 1];
            const bb = rgba[i + 2];
            const aa = rgba[i + 3];
            cnt += 1;
            sa += aa;
            if (aa > 20) {
              sl += (0.299 * rr + 0.587 * gg + 0.114 * bb) * (aa / 255.0);
              if (isSkinRgb(rr, gg, bb)) {
                sskin += 1;
              } else if (isHairRgb(rr, gg, bb)) {
                shair += 1;
              }
            }
          }
        }

        if (cnt > 0) {
          gridAlpha[r][c] = sa / (cnt * 255.0);
          gridLum[r][c] = sl / cnt;
          gridSkin[r][c] = sskin / cnt;
          gridHair[r][c] = shair / cnt;
        }
      }
    }

    // 5) Analyze photo sharpness -> auto-select sharpen amount & apply unsharp mask
    const fgCoords = [];
    const blurGrid = makeGrid();
    let edgeEnergySum = 0.0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (gridAlpha[r][c] < 0.25) continue;
        let acc = 0.0;
        let wsum = 0.0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && gridAlpha[nr][nc] >= 0.25) {
              const wt = dr === 0 && dc === 0 ? 4.0 : dr === 0 || dc === 0 ? 2.0 : 1.0;
              acc += gridLum[nr][nc] * wt;
              wsum += wt;
            }
          }
        }
        const blur = wsum ? acc / wsum : gridLum[r][c];
        blurGrid[r][c] = blur;
        edgeEnergySum += Math.abs(gridLum[r][c] - blur);
        fgCoords.push([r, c]);
      }
    }

    if (fgCoords.length === 0) {
      throw new Error('Subject produced zero foreground ASCII cells.');
    }

    const avgEdgeEnergy = edgeEnergySum / fgCoords.length;
    const autoSharpen =
      sharpen !== null && sharpen !== undefined
        ? sharpen
        : avgEdgeEnergy < 9.0
        ? 0.82
        : avgEdgeEnergy < 16.0
        ? 0.65
        : 0.48;

    const sharp = makeGrid();
    const fgLums = [];
    let subjR0 = Infinity;
    let subjR1 = -Infinity;
    let subjC0 = Infinity;
    let subjC1 = -Infinity;

    for (const [r, c] of fgCoords) {
      let val = gridLum[r][c] + autoSharpen * (gridLum[r][c] - blurGrid[r][c]);
      val = clamp(val, 0.0, 255.0);
      sharp[r][c] = val;
      fgLums.push(val);
      if (r < subjR0) subjR0 = r;
      if (r > subjR1) subjR1 = r;
      if (c < subjC0) subjC0 = c;
      if (c > subjC1) subjC1 = c;
    }

    const fgSorted = fgLums.slice().sort((a, b) => a - b);
    const pLo = fgSorted[Math.floor(fgSorted.length * 0.02)];
    const pHi = fgSorted[Math.floor(fgSorted.length * 0.985)];
    const span = Math.max(10.0, pHi - pLo);
    const subjH = Math.max(1, subjR1 - subjR0 + 1);

    // 6) Skin segmentation -> Face(s) & Hands
    const skinMask = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (__, c) => gridAlpha[r][c] >= 0.35 && gridSkin[r][c] >= 0.25)
    );
    const skinComps = findConnectedComponents(
      skinMask,
      rows,
      cols,
      Math.max(8, Math.floor((cols * rows) / 3500))
    );

    const faceComps = [];
    const handComps = [];
    const faceCutoffR = subjR0 + subjH * 0.50;
    for (const comp of skinComps) {
      const meanR = comp.reduce((acc, p) => acc + p[0], 0) / comp.length;
      if (meanR <= faceCutoffR) faceComps.push(comp);
      else handComps.push(comp);
    }

    if (faceComps.length === 0) {
      const estR0 = subjR0 + Math.floor(subjH * 0.08);
      const estR1 = subjR0 + Math.floor(subjH * 0.36);
      const estC0 = subjC0 + Math.floor((subjC1 - subjC0) * 0.25);
      const estC1 = subjC0 + Math.floor((subjC1 - subjC0) * 0.75);
      const fallback = [];
      for (let r = estR0; r <= estR1; r++) {
        for (let c = estC0; c <= estC1; c++) {
          if (gridAlpha[r][c] >= 0.35) fallback.push([r, c]);
        }
      }
      faceComps.push(fallback);
    }

    const keyOf = (r, c) => r * cols + c;
    const faceCellsSet = new Set();
    for (const comp of faceComps) {
      for (const [r, c] of comp) faceCellsSet.add(keyOf(r, c));
    }

    // Morphological fill of interior face features (eyes, eyebrows, nostrils, lips)
    const rLimitFill = Math.min(rows - 2, Math.floor(faceCutoffR) + 4);
    for (let pass = 0; pass < 4; pass++) {
      const addPts = [];
      for (let r = subjR0; r <= rLimitFill; r++) {
        for (let c = subjC0; c <= subjC1; c++) {
          const k = keyOf(r, c);
          if (faceCellsSet.has(k) || gridAlpha[r][c] < 0.35 || gridHair[r][c] >= 0.62) {
            continue;
          }
          let nFace = 0;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              if (faceCellsSet.has(keyOf(r + dr, c + dc))) nFace += 1;
            }
          }
          if (nFace >= 5) addPts.push(k);
        }
      }
      if (addPts.length === 0) break;
      for (const k of addPts) faceCellsSet.add(k);
    }

    // Compute initial face bounds and perform horizontal+vertical interior enclosure fill (catches lipstick/mouth/teeth)
    let faceRMin = subjR0;
    let faceRMax = subjR0 + Math.floor(subjH * 0.35);
    let faceCMin = subjC0;
    let faceCMax = subjC1;
    if (faceCellsSet.size > 0) {
      faceRMin = Infinity;
      faceRMax = -Infinity;
      faceCMin = Infinity;
      faceCMax = -Infinity;
      for (const k of faceCellsSet) {
        const r = Math.floor(k / cols);
        const c = k % cols;
        if (r < faceRMin) faceRMin = r;
        if (r > faceRMax) faceRMax = r;
        if (c < faceCMin) faceCMin = c;
        if (c > faceCMax) faceCMax = c;
      }

      const enclosedPts = [];
      const maxSpanH = Math.max(8, Math.floor((faceCMax - faceCMin) * 0.32));
      const maxSpanV = Math.max(5, Math.floor((faceRMax - faceRMin) * 0.25));
      for (let r = faceRMin + 1; r < faceRMax; r++) {
        for (let c = faceCMin + 1; c < faceCMax; c++) {
          const k = keyOf(r, c);
          if (faceCellsSet.has(k) || gridAlpha[r][c] < 0.35 || gridHair[r][c] >= 0.58) {
            continue;
          }
          let hasL = false;
          let hasR = false;
          let hasU = false;
          let hasD = false;
          for (let dc = 1; dc <= maxSpanH && c - dc >= faceCMin; dc++) {
            if (gridAlpha[r][c - dc] < 0.25) break;
            if (faceCellsSet.has(keyOf(r, c - dc))) { hasL = true; break; }
          }
          if (!hasL) continue;
          for (let dc = 1; dc <= maxSpanH && c + dc <= faceCMax; dc++) {
            if (gridAlpha[r][c + dc] < 0.25) break;
            if (faceCellsSet.has(keyOf(r, c + dc))) { hasR = true; break; }
          }
          if (!hasR) continue;
          for (let dr = 1; dr <= maxSpanV && r - dr >= faceRMin; dr++) {
            if (gridAlpha[r - dr][c] < 0.25) break;
            if (faceCellsSet.has(keyOf(r - dr, c))) { hasU = true; break; }
          }
          if (!hasU) continue;
          for (let dr = 1; dr <= maxSpanV && r + dr <= faceRMax; dr++) {
            if (gridAlpha[r + dr][c] < 0.25) break;
            if (faceCellsSet.has(keyOf(r + dr, c))) { hasD = true; break; }
          }
          if (hasD) enclosedPts.push(k);
        }
      }
      for (const k of enclosedPts) faceCellsSet.add(k);
    }

    const handCellsSet = new Set();
    for (const comp of handComps) {
      for (const [r, c] of comp) handCellsSet.add(keyOf(r, c));
    }

    // Compute faceCenter (normalized 0..1 of srcW, srcH)
    let fcxNorm;
    let fcyNorm;
    if (faceCenterOverride !== null) {
      [fcxNorm, fcyNorm] = faceCenterOverride;
    } else {
      const allFacePts = [];
      for (const comp of faceComps) {
        for (const p of comp) allFacePts.push(p);
      }
      allFacePts.sort((a, b) => a[0] - b[0]);
      const upperCount = Math.max(1, Math.floor(allFacePts.length * 0.78));
      let sumFc = 0;
      let sumFr = 0;
      for (let i = 0; i < upperCount; i++) {
        sumFr += allFacePts[i][0];
        sumFc += allFacePts[i][1];
      }
      const meanFc = sumFc / upperCount;
      const meanFr = sumFr / upperCount;
      fcxNorm = ((meanFc + 0.5) * cellW) / srcW;
      fcyNorm = ((meanFr + 0.5) * cellH) / srcH;
    }

    // 7) Eye & Bindi detection
    let eyePair = null;
    if (leftEyeOverride !== null && rightEyeOverride !== null) {
      const le = leftEyeOverride;
      const re = rightEyeOverride;
      eyePair = [
        [le[0] * cols - 0.5, le[1] * rows - 0.5, le[2] * cols, le[3] * rows],
        [re[0] * cols - 0.5, re[1] * rows - 0.5, re[2] * cols, re[3] * rows],
      ];
    } else {
      for (const comp of faceComps) {
        eyePair = detectEyesInFace(comp, gridLum, gridAlpha, gridSkin, rows, cols, cellW, cellH);
        if (eyePair !== null) break;
      }
    }

    if (eyePair === null) {
      const fcG = fcxNorm * cols - 0.5;
      const frG = fcyNorm * rows - 0.5;
      eyePair = [
        [fcG - 5.0, frG - 2.0, 2.5, 1.5],
        [fcG + 5.0, frG - 2.0, 2.5, 1.5],
      ];
    }

    const [[lcx, lcy, lrx, lry], [rcx, rcy, rrx, rry]] = eyePair;
    const eyeMidR = 0.5 * (lcy + rcy);
    const bindiCellsSet = detectBindi(
      lcx, lcy, rcx, rcy, gridLum, gridAlpha, faceCellsSet, rows, cols, cellW, cellH
    );

    // 8) Hair segmentation (supports both short hair and long flowing hair over shoulders/chest)
    const hairMaxR = Math.min(subjR1, Math.floor(faceRMax + subjH * 0.60));
    const hairSeedMask = Array.from({ length: rows }, () => new Array(cols).fill(false));
    for (let r = subjR0; r <= hairMaxR; r++) {
      for (let c = subjC0; c <= subjC1; c++) {
        if (gridAlpha[r][c] < 0.25 || faceCellsSet.has(keyOf(r, c))) continue;
        if (gridHair[r][c] >= 0.40 && gridSkin[r][c] < 0.26) {
          hairSeedMask[r][c] = true;
        }
      }
    }

    const hairComps = findConnectedComponents(hairSeedMask, rows, cols, 10);
    const hairCellsSet = new Set();
    const hairMaxStartR = faceRMax + Math.max(5, Math.floor(subjH * 0.08));
    for (const comp of hairComps) {
      let compMinR = Infinity;
      for (const [r] of comp) {
        if (r < compMinR) compMinR = r;
      }
      if (compMinR <= hairMaxStartR) {
        for (const [r, c] of comp) hairCellsSet.add(keyOf(r, c));
      }
    }

    // 9) Adaptive photo-specific tone optimization (face-aware gamma + hair strand sheen)
    const faceLums = [];
    const hairLums = [];
    for (const k of faceCellsSet) {
      const r = Math.floor(k / cols);
      const c = k % cols;
      if (gridAlpha[r][c] >= 0.35) faceLums.push(sharp[r][c]);
    }
    for (const k of hairCellsSet) {
      const r = Math.floor(k / cols);
      const c = k % cols;
      if (gridAlpha[r][c] >= 0.35) hairLums.push(sharp[r][c]);
    }

    const faceMedian = faceLums.length > 0 ? medianOf(faceLums) : fgSorted[Math.floor(fgSorted.length * 0.55)];
    const hairMean =
      hairLums.length > 0
        ? hairLums.reduce((a, b) => a + b, 0) / hairLums.length
        : pLo + span * 0.15;
    const faceT = clamp((faceMedian - pLo) / span, 0.18, 0.86);
    const gamma = clamp(Math.log(0.62) / Math.log(faceT), 0.68, 1.28);

    // 10) Build cells array matching wallpaper.js schema:
    //     [col, row, idx, lum, reg, hairWeight, hairStrand, hairZone, uOrEdge, vInt]
    const cells = [];
    const faceCenterC = 0.5 * (faceCMin + faceCMax);
    const outLums = [];
    let hairCount = 0;

    for (const [r, c] of fgCoords) {
      const k = keyOf(r, c);
      const alpha = gridAlpha[r][c];
      let t = clamp((sharp[r][c] - pLo) / span, 0.0, 1.0);
      t = Math.pow(t, gamma);

      const isHair = hairCellsSet.has(k);
      if (isHair) {
        // Subtle hair strand sheen boost so dark hair retains crisp wave detail
        const strandBoost = ((sharp[r][c] - hairMean) / span) * 0.28;
        t = clamp(t * 1.06 + strandBoost, 0.0, 1.0);
      }

      let lum = Math.round(58 + t * 192);
      if (alpha < 0.65) {
        lum = Math.max(57, Math.round(lum * (0.55 + 0.45 * alpha)));
      }
      const idx = clamp(
        Math.floor(((lum - 57) / 198.0) * (RAMP_LEN - 1)),
        1,
        RAMP_LEN - 1
      );

      let reg = R_BODY;
      let hw = 0;
      const hs = (c * 3 + r) % 13;
      let hz = 0;
      let uOrEdge = 0;
      let vInt = 0;

      const duL = (c - lcx) / Math.max(0.5, lrx);
      const dvL = (r - lcy) / Math.max(0.5, lry);
      const duR = (c - rcx) / Math.max(0.5, rrx);
      const dvR = (r - rcy) / Math.max(0.5, rry);

      if (duL * duL + dvL * dvL <= 1.0) {
        reg = R_EYE_L;
        uOrEdge = clamp(Math.round(duL * 100), -100, 100);
        vInt = clamp(Math.round(dvL * 100), -100, 100);
      } else if (duR * duR + dvR * dvR <= 1.0) {
        reg = R_EYE_R;
        uOrEdge = clamp(Math.round(duR * 100), -100, 100);
        vInt = clamp(Math.round(dvR * 100), -100, 100);
      } else if (bindiCellsSet.has(k)) {
        reg = R_BINDI;
      } else if (isHair) {
        reg = R_HAIR;
        hairCount++;
        if (r < eyeMidR - 2) {
          hz = 0;
        } else if (r < faceRMax) {
          hz = c < faceCenterC ? 1 : 2;
        } else {
          hz = c < faceCenterC ? 3 : 4;
        }

        const distFromFace = Math.hypot(
          (c - faceCenterC) / Math.max(1.0, (faceCMax - faceCMin) * 0.5),
          Math.max(0.0, r - eyeMidR) / Math.max(1.0, subjH * 0.25)
        );
        hw = clamp(Math.round(14 + Math.min(1.0, distFromFace * 0.72) * 86), 12, 100);

        let isOuter = false;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && gridAlpha[nr][nc] < 0.25) {
            isOuter = true;
            break;
          }
        }
        if (isOuter && (r + c) % 3 === 0) {
          uOrEdge = 1;
        }
      } else if (faceCellsSet.has(k)) {
        reg = R_FACE;
      } else if (handCellsSet.has(k)) {
        reg = R_HAND;
      } else {
        reg = R_BODY;
      }

      outLums.push(lum);
      cells.push([c, r, idx, lum, reg, hw, hs, hz, uOrEdge, vInt]);
    }

    // 11) Compute photo-optimized camera & visual profile for wallpaper.js
    const outSorted = outLums.slice().sort((a, b) => a - b);
    const p88Lum = outSorted[Math.floor(outSorted.length * 0.88)] || 190;
    const meanOutLum = outLums.reduce((a, b) => a + b, 0) / outLums.length;

    const bounds = {
      x0: subjC0 * cellW,
      y0: subjR0 * cellH,
      x1: (subjC1 + 1) * cellW,
      y1: (subjR1 + 1) * cellH,
    };
    const faceBox = {
      x0: faceCMin * cellW,
      y0: faceRMin * cellH,
      x1: (faceCMax + 1) * cellW,
      y1: (faceRMax + 1) * cellH,
    };

    const subjWPx = Math.max(1, bounds.x1 - bounds.x0);
    const subjHPx = Math.max(1, bounds.y1 - bounds.y0);
    const faceHPx = Math.max(1, faceBox.y1 - faceBox.y0);
    const eyeDistPx = Math.hypot((rcx - lcx) * cellW, (rcy - lcy) * cellH);
    const estHeadHPx = eyeDistPx > 6 ? Math.min(faceHPx, eyeDistPx * 2.75) : faceHPx;
    const faceHeightRatio = estHeadHPx / subjHPx;

    // Auto-tune Phase 2 zoom factor so tight close-ups stay comfortable and portraits zoom gracefully
    let zoomFactor = 1.32;
    if (faceHeightRatio >= 0.45) zoomFactor = 1.12;
    else if (faceHeightRatio >= 0.32) zoomFactor = 1.24;
    else if (faceHeightRatio >= 0.20) zoomFactor = 1.34;
    else zoomFactor = 1.46;

    const eyeMidXPx = 0.5 * (lcx + rcx + 1) * cellW;
    const eyeMidYPx = 0.5 * (lcy + rcy + 1) * cellH;
    const faceCxPx = fcxNorm * srcW;
    const faceCyPx = fcyNorm * srcH;
    const focusX = faceCxPx * 0.55 + eyeMidXPx * 0.45;
    const focusY = faceCyPx * 0.55 + eyeMidYPx * 0.45;

    return {
      cols,
      rows,
      srcW,
      srcH,
      ramp: RAMP,
      faceCenter: [fcxNorm, fcyNorm],
      eyes: {
        left: {
          cx: ((lcx + 0.5) * cellW) / srcW,
          cy: ((lcy + 0.5) * cellH) / srcH,
          rx: (lrx * cellW) / srcW,
          ry: (lry * cellH) / srcH,
        },
        right: {
          cx: ((rcx + 0.5) * cellW) / srcW,
          cy: ((rcy + 0.5) * cellH) / srcH,
          rx: (rrx * cellW) / srcW,
          ry: (rry * cellH) / srcH,
        },
      },
      bounds,
      faceBox,
      profile: {
        subjectAspect: subjWPx / subjHPx,
        faceHeightRatio,
        zoomFactor,
        focusX,
        focusY,
        autoSharpen,
        gamma: Number(gamma.toFixed(3)),
        meanLum: Math.round(meanOutLum),
        glowThreshold: clamp(Math.round(p88Lum), 165, 222),
        glowAlpha: meanOutLum > 145 ? 0.24 : 0.30,
        hairRatio: hairCount / cells.length,
        sourceDims: [w, h],
      },
      cells,
    };
  }

  function generatePortraitData(opts) {
    if (!isNode) {
      throw new Error('generatePortraitData(file) requires Node.js; use generatePortraitDataFromRgba in browser.');
    }
    const fs = require('fs');
    const { inputPath, outputPath } = opts;
    const { width, height, rgba } = readPngRgba(inputPath);
    const data = generatePortraitDataFromRgba({
      ...opts,
      width,
      height,
      rgba,
    });

    if (outputPath) {
      const payload =
        '// Auto-generated by generate_portrait.js\nwindow.PORTRAIT_DATA = ' +
        JSON.stringify(data) +
        ';\n';
      fs.writeFileSync(outputPath, payload, 'utf8');
    }
    return data;
  }

  // ---------------------------------------------------------------------------
  // Node.js CLI, Watch Mode & Static Server
  // ---------------------------------------------------------------------------

  function parseFloats(s, expectedCount, label) {
    const parts = s.split(',').map((x) => Number(x.trim()));
    if (parts.length !== expectedCount || parts.some((n) => Number.isNaN(n))) {
      throw new Error(`Expected ${expectedCount} comma-separated floats for ${label}`);
    }
    return parts;
  }

  function printHelp() {
    console.log(`Usage: node generate_portrait.js [options]

Options:
  -i, --input <path>        Input PNG image (default: source.png)
  -o, --output <path>       Output JS file (default: portrait-data.js)
  --cols <number>           ASCII grid columns (0 = auto)
  --rows <number>           ASCII grid rows (0 = auto)
  --keep-bg                 Do not auto-remove uniform solid background
  --sharpen <number>        Override auto-sharpen boost amount
  --face-center <x,y>       Optional normalized face center x,y
  --left-eye <cx,cy,rx,ry>  Optional normalized left eye cx,cy,rx,ry
  --right-eye <cx,cy,rx,ry> Optional normalized right eye cx,cy,rx,ry
  -w, --watch               Watch input image and auto-regenerate on change
  -s, --serve               Start HTTP server + auto-watcher (implies --watch)
  -p, --port <number>       HTTP port for --serve (default: 3000)
  -h, --help                Show this help message`);
  }

  function parseArgs(argv) {
    const opts = {
      input: 'source.png',
      output: 'portrait-data.js',
      cols: 0,
      rows: 0,
      keepBg: false,
      sharpen: null,
      faceCenter: null,
      leftEye: null,
      rightEye: null,
      watch: false,
      serve: false,
      port: 3000,
    };

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      const next = () => {
        if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
        return argv[++i];
      };

      if (arg === '-h' || arg === '--help') {
        printHelp();
        process.exit(0);
      } else if (arg === '-i' || arg === '--input') {
        opts.input = next();
      } else if (arg === '-o' || arg === '--output') {
        opts.output = next();
      } else if (arg === '--cols') {
        opts.cols = parseInt(next(), 10);
      } else if (arg === '--rows') {
        opts.rows = parseInt(next(), 10);
      } else if (arg === '--keep-bg') {
        opts.keepBg = true;
      } else if (arg === '--sharpen') {
        opts.sharpen = parseFloat(next());
      } else if (arg === '--face-center') {
        opts.faceCenter = parseFloats(next(), 2, '--face-center');
      } else if (arg === '--left-eye') {
        opts.leftEye = parseFloats(next(), 4, '--left-eye');
      } else if (arg === '--right-eye') {
        opts.rightEye = parseFloats(next(), 4, '--right-eye');
      } else if (arg === '-w' || arg === '--watch') {
        opts.watch = true;
      } else if (arg === '-s' || arg === '--serve') {
        opts.serve = true;
        opts.watch = true;
      } else if (arg === '-p' || arg === '--port') {
        opts.port = parseInt(next(), 10) || 3000;
      } else {
        throw new Error(`Unknown argument: ${arg}`);
      }
    }

    return opts;
  }

  function runOnce(args) {
    const data = generatePortraitData({
      inputPath: args.input,
      outputPath: args.output,
      cols: args.cols,
      rows: args.rows,
      keepBg: args.keepBg,
      sharpen: args.sharpen,
      faceCenterOverride: args.faceCenter,
      leftEyeOverride: args.leftEye,
      rightEyeOverride: args.rightEye,
    });

    const regs = {};
    for (const c of data.cells) {
      regs[c[4]] = (regs[c[4]] || 0) + 1;
    }

    console.log(`Generated ${args.output} from ${args.input}`);
    console.log(`  Grid: ${data.cols}x${data.rows}, Cells: ${data.cells.length}`);
    console.log(
      `  Face center: (${data.faceCenter[0].toFixed(3)}, ${data.faceCenter[1].toFixed(3)}), Zoom: ${data.profile.zoomFactor}`
    );
    console.log(
      `  Eyes: L=(${data.eyes.left.cx.toFixed(3)}, ${data.eyes.left.cy.toFixed(3)}), ` +
        `R=(${data.eyes.right.cx.toFixed(3)}, ${data.eyes.right.cy.toFixed(3)})`
    );
    console.log(
      `  Tone: gamma=${data.profile.gamma}, sharpen=${data.profile.autoSharpen}, glowThresh=${data.profile.glowThreshold}`
    );
    console.log(`  Regions:`, regs);
    return data;
  }

  function startWatcher(args) {
    const fs = require('fs');
    const crypto = require('crypto');
    let lastHash = '';
    let timer = null;

    const tryGenerate = () => {
      try {
        if (!fs.existsSync(args.input)) return;
        const buf = fs.readFileSync(args.input);
        if (buf.length < 32) return;
        const hash = crypto.createHash('md5').update(buf).digest('hex');
        if (hash === lastHash) return;
        lastHash = hash;
        runOnce(args);
      } catch (err) {
        console.error(`[watch] Waiting for valid image (${err.message})`);
      }
    };

    tryGenerate();
    console.log(`Watching ${args.input} for changes...`);
    fs.watchFile(args.input, { interval: 700 }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(tryGenerate, 200);
    });
  }

  function startServer(port) {
    const http = require('http');
    const fs = require('fs');
    const path = require('path');
    const rootDir = process.cwd();

    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.txt': 'text/plain; charset=utf-8',
    };

    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || '/').split('?')[0];
      const relPath = reqUrl === '/' ? 'index.html' : reqUrl.replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, relPath);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.stat(fullPath, (err, stat) => {
        if (err || !stat.isFile()) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const headers = {
          'Content-Type': mimeTypes[ext] || 'application/octet-stream',
          'Content-Length': stat.size,
          'Last-Modified': stat.mtime.toUTCString(),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        };
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(fullPath).pipe(res);
      });
    });

    server.listen(port, () => {
      console.log(`Serving Living ASCII Portrait at http://localhost:${port}/`);
    });
  }

  function main() {
    const fs = require('fs');
    const args = parseArgs(process.argv.slice(2));

    if (!fs.existsSync(args.input) && !args.watch) {
      console.error(`Input image not found: ${args.input}`);
      process.exit(1);
    }

    if (args.serve) {
      startWatcher(args);
      startServer(args.port);
    } else if (args.watch) {
      startWatcher(args);
    } else {
      runOnce(args);
    }
  }

  if (isNode && typeof require !== 'undefined' && require.main === module) {
    main();
  }

  return {
    readPngRgba,
    maybeRemoveUniformBg,
    generatePortraitDataFromRgba,
    generatePortraitData,
  };
});
