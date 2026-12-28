/** Pixel effects on canvases. No ctx.filter: iPhone browsers ignore it. */
import { applyAdjustInPlace, releaseCanvas } from '../imageproc.js';
import { clamp, hexToRgba } from '../util.js';

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function copyCanvas(src, w = src.width, h = src.height) {
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/* ------------------------------------------------------------------ blur */
/** Gaussian blur in place. Large radii run on a smaller copy, which looks the same. */
export function gaussian(canvas, sigma) {
  if (sigma < 0.3) return canvas;
  const f = Math.min(1, 6 / sigma);
  if (f === 1) {
    applyAdjustInPlace(canvas, {}, sigma);
    return canvas;
  }
  const small = copyCanvas(canvas, canvas.width * f, canvas.height * f);
  applyAdjustInPlace(small, {}, sigma * f);
  replace(canvas, small);
  return canvas;
}

function replace(canvas, src) {
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'copy';
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  releaseCanvas(src);
}

/** Averages shifted copies of the image: any flat blur kernel is a list of offsets. */
function averageOffsets(canvas, radius, makeOffsets) {
  const f = Math.min(1, 12 / radius);
  const small = copyCanvas(canvas, canvas.width * f, canvas.height * f);
  const { width: w, height: h } = small;
  const ctx = small.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const sum = new Float32Array(d.length);
  const offsets = makeOffsets(radius * f);
  for (const [ox, oy] of offsets) {
    for (let y = 0; y < h; y++) {
      const sy = y + oy;
      if (sy < 0 || sy >= h) continue;
      for (let x = Math.max(0, -ox), end = Math.min(w, w - ox); x < end; x++) {
        const i = (y * w + x) * 4;
        const j = (sy * w + x + ox) * 4;
        const a = d[j + 3];
        sum[i] += d[j] * a;
        sum[i + 1] += d[j + 1] * a;
        sum[i + 2] += d[j + 2] * a;
        sum[i + 3] += a;
      }
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    const a = sum[i + 3];
    if (a > 0) {
      d[i] = sum[i] / a;
      d[i + 1] = sum[i + 1] / a;
      d[i + 2] = sum[i + 2] / a;
    }
    d[i + 3] = a / offsets.length;
  }
  ctx.putImageData(img, 0, 0);
  replace(canvas, small);
}

const unique = (list) => [...new Map(list.map((o) => [o.join(), o])).values()];

function pixelate(canvas, size) {
  const { width: w, height: h } = canvas;
  const small = copyCanvas(canvas, Math.max(1, w / size), Math.max(1, h / size));
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(small, 0, 0, w, h);
  ctx.restore();
  releaseCanvas(small);
}

/** type: gaussian | bokeh | box | disc | motion | pixelate. radius is in canvas pixels. */
export function blurCanvas(canvas, type, radius, angle = 0) {
  if (radius < 0.5) return;
  if (type === 'gaussian') gaussian(canvas, radius);
  else if (type === 'pixelate') pixelate(canvas, Math.max(2, radius * 1.5));
  else if (type === 'motion') {
    const a = (angle * Math.PI) / 180;
    averageOffsets(canvas, radius, (r) => {
      const n = Math.ceil(r * 2);
      return unique(Array.from({ length: n + 1 }, (_, i) => [Math.round(Math.cos(a) * (i - n / 2)), Math.round(Math.sin(a) * (i - n / 2))]));
    });
  } else {
    averageOffsets(canvas, radius, (r) => {
      const out = [];
      const n = Math.ceil(r);
      const step = Math.max(1, Math.floor(n / 6));
      for (let y = -n; y <= n; y += step) {
        for (let x = -n; x <= n; x += step) {
          const dist = Math.hypot(x, y);
          // Bokeh keeps a brighter rim by sampling the edge of the disc twice.
          if (type === 'box' || dist <= r) out.push([x, y]);
          if (type === 'bokeh' && dist <= r && dist > r * 0.75) out.push([x, y]);
        }
      }
      return out.length ? out : [[0, 0]];
    });
  }
}

/* ------------------------------------------------------- adjust + filters */
export const FILTERS = ['none', 'noir', 'fade', 'mono', 'process', 'tonal', 'chrome', 'sepia'];

const curve = (c, k) => clamp((c - 127.5) * k + 127.5, 0, 255);
const FILTER_FN = {
  noir: (r, g, b, l) => { const v = curve(l, 1.55); return [v, v, v]; },
  mono: (r, g, b, l) => [l, l, l],
  tonal: (r, g, b, l) => { const v = curve(l, 0.78) + 6; return [v, v, v]; },
  fade: (r, g, b, l) => [(r * 0.72 + l * 0.12) + 36, (g * 0.72 + l * 0.12) + 34, (b * 0.72 + l * 0.12) + 34],
  process: (r, g, b) => [curve(r, 0.95) - 6, curve(g, 1.08) + 6, curve(b, 0.88) + 22],
  chrome: (r, g, b, l) => [curve(l + (r - l) * 1.35, 1.12), curve(l + (g - l) * 1.35, 1.12), curve(l + (b - l) * 1.35, 1.12)],
  sepia: (r, g, b) => [0.393 * r + 0.769 * g + 0.189 * b, 0.349 * r + 0.686 * g + 0.168 * b, 0.272 * r + 0.534 * g + 0.131 * b],
};

const ADJUST_KEYS = ['brightness', 'contrast', 'saturation', 'warmth', 'hue', 'highlights', 'shadows'];

/** adjust values are -100..100 (sharpen 0..100); filter = { name, amount 0..100 }; gain = [r, g, b]. */
export function colorPass(canvas, adjust = {}, filter = null, gain = null) {
  const fn = filter && filter.name !== 'none' ? FILTER_FN[filter.name] : null;
  if (fn || gain || ADJUST_KEYS.some((k) => adjust[k])) {
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    const br = 1 + (adjust.brightness || 0) / 100;
    const co = 1 + (adjust.contrast || 0) / 100;
    const tone = new Float32Array(256);
    for (let i = 0; i < 256; i++) tone[i] = clamp((clamp(i * br, 0, 255) - 127.5) * co + 127.5, 0, 255);
    const sat = 1 + (adjust.saturation || 0) / 100;
    const warm = (adjust.warmth || 0) * 0.45;
    const hi = (adjust.highlights || 0) / 100;
    const lo = (adjust.shadows || 0) / 100;
    const amount = fn ? (filter.amount ?? 100) / 100 : 0;
    const t = ((adjust.hue || 0) * 1.8 * Math.PI) / 180;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const m = t
      ? [
          0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
          0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
          0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
        ]
      : null;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      let r = tone[d[i]] + warm;
      let g = tone[d[i + 1]];
      let b = tone[d[i + 2]] - warm;
      if (gain) {
        r *= gain[0];
        g *= gain[1];
        b *= gain[2];
      }
      let l = 0.213 * r + 0.715 * g + 0.072 * b;
      if (hi || lo) {
        const n = clamp(l / 255, 0, 1);
        const shift = hi * 90 * n * n * (1.25 - n) * 2 + lo * 90 * (1 - n) * (1 - n) * Math.min(1, n * 4 + 0.15);
        r += shift;
        g += shift;
        b += shift;
        l += shift;
      }
      if (sat !== 1) {
        r = l + (r - l) * sat;
        g = l + (g - l) * sat;
        b = l + (b - l) * sat;
      }
      if (m) [r, g, b] = [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
      if (fn) {
        const o = fn(r, g, b, 0.213 * r + 0.715 * g + 0.072 * b);
        r += (o[0] - r) * amount;
        g += (o[1] - g) * amount;
        b += (o[2] - b) * amount;
      }
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
    ctx.putImageData(img, 0, 0);
  }
  if (adjust.sharpen > 0) sharpen(canvas, (adjust.sharpen / 100) * 1.6, 1.2);
}

export function sharpen(canvas, amount, sigma = 1.2) {
  const soft = copyCanvas(canvas);
  gaussian(soft, sigma);
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const s = soft.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 250) continue; // leave cut-out edges alone: no halos
    for (let k = 0; k < 3; k++) d[i + k] += (d[i + k] - s[i + k]) * amount;
  }
  ctx.putImageData(img, 0, 0);
  releaseCanvas(soft);
}

/** Stretches the tones between the 1st and 99th percentile. Returns adjust values. */
export function autoAdjust(canvas) {
  const c = copyCanvas(canvas, Math.min(200, canvas.width), Math.min(200, canvas.height));
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const lum = [];
  let sat = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    lum.push(0.213 * d[i] + 0.715 * d[i + 1] + 0.072 * d[i + 2]);
    sat += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
  }
  releaseCanvas(c);
  if (!lum.length) return {};
  sat /= lum.length;
  lum.sort((a, b) => a - b);
  const lo = lum[Math.floor(lum.length * 0.01)];
  const hi = lum[Math.floor(lum.length * 0.99)];
  const k = clamp(235 / Math.max(40, hi - lo), 1, 1.35);
  const mid = lum[lum.length >> 1];
  return {
    contrast: Math.round((k - 1) * 100),
    brightness: Math.round(clamp((125 - mid) / 6, -8, 16)),
    saturation: Math.round(clamp((70 - sat) / 5, 0, 12)),
    sharpen: 25,
  };
}

export function meanColor(canvas) {
  const c = copyCanvas(canvas, 24, 24);
  const d = c.getContext('2d').getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    r += d[i] * a;
    g += d[i + 1] * a;
    b += d[i + 2] * a;
    n += a;
  }
  releaseCanvas(c);
  return n > 1 ? [r / n, g / n, b / n] : null;
}

/** Distinct dominant colours as hex, most common first. */
export function extractPalette(canvas, count = 5) {
  const c = copyCanvas(canvas, 80, 80);
  const d = c.getContext('2d').getImageData(0, 0, 80, 80).data;
  const bins = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const bin = bins.get(key) || [0, 0, 0, 0];
    bin[0] += d[i];
    bin[1] += d[i + 1];
    bin[2] += d[i + 2];
    bin[3]++;
    bins.set(key, bin);
  }
  releaseCanvas(c);
  const out = [];
  for (const [r, g, b, n] of [...bins.values()].sort((x, y) => y[3] - x[3])) {
    const col = [r / n, g / n, b / n];
    if (out.every((o) => Math.hypot(o[0] - col[0], o[1] - col[1], o[2] - col[2]) > 48)) out.push(col);
    if (out.length >= count) break;
  }
  return out.map((col) => '#' + col.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''));
}

/* ------------------------------------------------------------ silhouettes */
export function tint(src, color) {
  const c = copyCanvas(src);
  const ctx = c.getContext('2d');
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

/** An outline behind the subject. The source must already have `radius` px of padding. */
export function outlineCanvas(src, radius, color, blur = 0) {
  const flat = tint(src, color);
  const out = makeCanvas(src.width, src.height);
  const ctx = out.getContext('2d');
  ctx.drawImage(flat, 0, 0);
  for (const r of radius > 12 ? [radius / 2, radius] : [radius]) {
    const n = clamp(Math.ceil(r * 2.2), 12, 72);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ctx.drawImage(flat, Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  releaseCanvas(flat);
  return gaussian(out, blur);
}

/** Tilts the image around its vertical (h) or horizontal (v) axis; values -100..100. */
export function perspective(src, h, v) {
  let cur = src;
  for (const [amount, vertical] of [[h, false], [v, true]]) {
    if (!amount) continue;
    const { width: W, height: H } = cur;
    const out = makeCanvas(W, H);
    const ctx = out.getContext('2d');
    const k = (Math.abs(amount) / 100) * 0.6;
    const long = vertical ? H : W;
    const shrink = 1 - k * 0.35;
    const size = long * shrink;
    const start = (long - size) / 2;
    for (let i = 0; i < size; i++) {
      const t = i / size;
      const p = amount > 0 ? t : 1 - t;
      const s = 1 - k * p;
      // The far side is compressed as well, as in a real tilt.
      const u = amount > 0 ? t / (1 + k * (1 - t)) * 1 : 1 - (1 - t) / (1 + k * t);
      const at = clamp(u * long, 0, long - 1);
      if (vertical) ctx.drawImage(cur, 0, at, W, 1, (W * (1 - s)) / 2, start + i, W * s, 1.6);
      else ctx.drawImage(cur, at, 0, 1, H, start + i, (H * (1 - s)) / 2, 1.6, H * s);
    }
    if (cur !== src) releaseCanvas(cur);
    cur = out;
  }
  return cur;
}

/* -------------------------------------------------------------- selection */
/** Magic wand: mask canvas of the connected area that looks like the tapped pixel. */
export function floodMask(source, x, y, tolerance) {
  const { width: w, height: h } = source;
  const d = source.getContext('2d').getImageData(0, 0, w, h).data;
  const sx = clamp(Math.round(x), 0, w - 1);
  const sy = clamp(Math.round(y), 0, h - 1);
  const o = (sy * w + sx) * 4;
  const [r, g, b] = [d[o], d[o + 1], d[o + 2]];
  const t2 = tolerance * tolerance * 3;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (p) => {
    if (seen[p]) return;
    const i = p * 4;
    if ((d[i] - r) ** 2 + (d[i + 1] - g) ** 2 + (d[i + 2] - b) ** 2 > t2) return;
    seen[p] = 1;
    stack[top++] = p;
  };
  push(sy * w + sx);
  while (top) {
    const p = stack[--top];
    const px = p % w;
    if (px > 0) push(p - 1);
    if (px < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < w * (h - 1)) push(p + w);
  }
  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let p = 0; p < seen.length; p++) if (seen[p]) img.data[p * 4 + 3] = 255;
  ctx.putImageData(img, 0, 0);
  // Grow by a pixel so anti-aliased fringes go with the area.
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) ctx.drawImage(out, dx, dy);
  return out;
}

/**
 * Removes the photo's own floor shadow from an automatic cut-out, in place.
 * A shadow is a darker version of the backdrop that fades smoothly into it, so
 * the search spreads inwards from the cut edge and stops at any real edge.
 */
export function dropCastShadow(cut, source) {
  const { width: w, height: h } = cut;
  const soft = gaussian(copyCanvas(source, w, h), 1);
  const s = soft.getContext('2d').getImageData(0, 0, w, h).data;
  releaseCanvas(soft);
  const ctx = cut.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const bg = [0, 0, 0];
  let n = 0;
  let subject = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 127) {
      subject++;
      continue;
    }
    for (let k = 0; k < 3; k++) bg[k] += s[i + k];
    n++;
  }
  if (!n || !subject) return;
  for (let k = 0; k < 3; k++) bg[k] = Math.max(1, bg[k] / n);
  const shade = (i) => {
    const f = [s[i] / bg[0], s[i + 1] / bg[1], s[i + 2] / bg[2]];
    const m = (f[0] + f[1] + f[2]) / 3;
    return m > 0.35 && m < 1.02 && Math.max(...f) - Math.min(...f) < 0.07;
  };
  const gone = new Uint8Array(w * h);
  const stack = [];
  for (let p = 0; p < w * h; p++) if (d[p * 4 + 3] < 128) stack.push(p);
  let removed = 0;
  while (stack.length) {
    const p = stack.pop();
    const x = p % w;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
      if (q < 0 || q >= w * h || gone[q] || d[q * 4 + 3] < 128) continue;
      const i = p * 4;
      const j = q * 4;
      if (Math.max(Math.abs(s[i] - s[j]), Math.abs(s[i + 1] - s[j + 1]), Math.abs(s[i + 2] - s[j + 2])) > 5 || !shade(j)) continue;
      gone[q] = 1;
      removed++;
      stack.push(q);
    }
  }
  // Most of the "subject" being shadow means the subject itself is grey: leave it alone.
  if (removed > subject * 0.45) return;
  for (let p = 0; p < gone.length; p++) if (gone[p]) d[p * 4 + 3] = 0;
  ctx.putImageData(img, 0, 0);
}

/** Bounding box of visible pixels as fractions of the canvas, or null when empty. */
export function alphaBox(canvas, threshold = 24) {
  const f = Math.min(1, 500 / Math.max(canvas.width, canvas.height));
  const c = copyCanvas(canvas, canvas.width * f, canvas.height * f);
  const { width: w, height: h } = c;
  const d = c.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  releaseCanvas(c);
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - 1);
  y0 = Math.max(0, y0 - 1);
  x1 = Math.min(w, x1 + 2);
  y1 = Math.min(h, y1 + 2);
  return { x: x0 / w, y: y0 / h, w: (x1 - x0) / w, h: (y1 - y0) / h };
}

/* ------------------------------------------------------- retouch / expand */
function runInpaint(rgb, hole, w, h) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./inpaint-worker.js', import.meta.url), { type: 'module' });
    const finish = (fn, v) => {
      worker.terminate();
      fn(v);
    };
    worker.onmessage = (e) => finish(resolve, e.data);
    worker.onerror = (e) => finish(reject, new Error(e.message || 'Retouch failed'));
    worker.postMessage({ rgb, hole, w, h }, [rgb.buffer, hole.buffer]);
  });
}

/**
 * Fills the opaque area of `mask` with content that fits its surroundings.
 * Works on a reduced copy, then copies full-resolution pixels from where the
 * match was found, so the fill stays as sharp as the photo.
 */
export async function inpaint(canvas, mask, { workSide = 360 } = {}) {
  const W = canvas.width;
  const H = canvas.height;
  const box = alphaBox(mask, 8);
  if (!box) return copyCanvas(canvas);
  const bw = box.w * W;
  const bh = box.h * H;
  const pad = Math.max(48, Math.max(bw, bh) * 0.9);
  const x0 = Math.floor(clamp(box.x * W - pad, 0, W));
  const y0 = Math.floor(clamp(box.y * H - pad, 0, H));
  const cw = Math.ceil(clamp(box.x * W + bw + pad, 0, W)) - x0;
  const ch = Math.ceil(clamp(box.y * H + bh + pad, 0, H)) - y0;
  const s = Math.min(1, workSide / Math.max(cw, ch));
  const w = Math.max(8, Math.round(cw * s));
  const h = Math.max(8, Math.round(ch * s));

  const crop = (src) => {
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, x0, y0, cw, ch, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    releaseCanvas(c);
    return data;
  };
  const px = crop(canvas);
  const mk = crop(mask);
  const rgb = new Float32Array(w * h * 3);
  const hole = new Uint8Array(w * h); // 1 = fill, 2 = transparent: neither filled nor copied from
  for (let p = 0; p < w * h; p++) {
    for (let k = 0; k < 3; k++) rgb[p * 3 + k] = px[p * 4 + k];
    hole[p] = mk[p * 4 + 3] > 8 ? 1 : px[p * 4 + 3] < 200 ? 2 : 0;
  }
  const res = await runInpaint(rgb, hole, w, h);

  const out = copyCanvas(canvas);
  const octx = out.getContext('2d');
  const src = octx.getImageData(x0, y0, cw, ch);
  const mctx = makeCanvas(cw, ch).getContext('2d');
  mctx.drawImage(mask, -x0, -y0);
  const m = mctx.getImageData(0, 0, cw, ch).data;
  const fill = new ImageData(cw, ch);
  const f = fill.data;
  const sx = cw / w;
  const sy = ch / h;
  const { nnf, low } = res;
  for (let y = 0; y < ch; y++) {
    const ly = Math.min(h - 1, Math.floor(y / sy));
    for (let x = 0; x < cw; x++) {
      const i = (y * cw + x) * 4;
      if (!m[i + 3]) continue;
      const lx = Math.min(w - 1, Math.floor(x / sx));
      let r = 0, g = 0, b = 0, n = 0;
      if (nnf) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const q = (ly + dy) * w + lx + dx;
            if (ly + dy < 0 || ly + dy >= h || lx + dx < 0 || lx + dx >= w || nnf[q] < 0) continue;
            const qx = nnf[q] % w;
            const qy = (nnf[q] - qx) / w;
            const X = Math.round(x + (qx - lx - dx) * sx);
            const Y = Math.round(y + (qy - ly - dy) * sy);
            if (X < 0 || Y < 0 || X >= cw || Y >= ch) continue;
            const j = (Y * cw + X) * 4;
            if (m[j + 3] || src.data[j + 3] < 200) continue;
            const wt = dx || dy ? 1 : 3;
            r += src.data[j] * wt;
            g += src.data[j + 1] * wt;
            b += src.data[j + 2] * wt;
            n += wt;
          }
        }
      }
      const o = (ly * w + lx) * 3;
      f[i] = n ? r / n : low[o];
      f[i + 1] = n ? g / n : low[o + 1];
      f[i + 2] = n ? b / n : low[o + 2];
      // Keep a cut-out's own transparency, except where the whole image is being extended.
      f[i + 3] = m[i + 3];
    }
  }
  mctx.putImageData(fill, 0, 0);
  octx.drawImage(mctx.canvas, x0, y0);
  releaseCanvas(mctx.canvas);
  return out;
}

/** 2x / 4x resampling with edge-aware clean-up. Not AI: it cannot invent detail. */
export function upscale(canvas, factor, maxSide = 4096) {
  let cur = copyCanvas(canvas);
  const f = Math.min(factor, maxSide / Math.max(canvas.width, canvas.height));
  let left = f;
  while (left > 1.01) {
    const step = Math.min(2, left);
    const next = copyCanvas(cur, cur.width * step, cur.height * step);
    releaseCanvas(cur);
    sharpen(next, 0.7, 1.4);
    cur = next;
    left /= step;
  }
  return cur;
}

export const css = (hex, a = 1) => {
  const [r, g, b] = hexToRgba(hex);
  return `rgba(${r},${g},${b},${a})`;
};
