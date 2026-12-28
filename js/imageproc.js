import { clamp } from './util.js';

export const MAX_ITEMS = 250;
export const CONCURRENCY = window.matchMedia('(pointer: coarse)').matches ? 2 : 3;
export const MAX_EXPORT_SIDE = 4096;

export const BG_PRESETS = [
  { id: 'transparent', group: 'essentials', label: 'Transparent', bg: { type: 'color', color: [0, 0, 0, 0] }, swatch: 'checker' },
  { id: 'white', group: 'essentials', label: 'White', bg: { type: 'color', color: [255, 255, 255, 1] }, swatch: '#ffffff' },
  { id: 'neutral01', group: 'essentials', label: 'Neutral 01', bg: { type: 'color', color: [250, 250, 250, 1] }, swatch: '#fafafa' },
  { id: 'neutral02', group: 'essentials', label: 'Neutral 02', bg: { type: 'color', color: [242, 242, 242, 1] }, swatch: '#f2f2f2' },
  { id: 'neutral03', group: 'essentials', label: 'Neutral 03', bg: { type: 'color', color: [230, 230, 230, 1] }, swatch: '#e6e6e6' },
  { id: 'neutral04', group: 'essentials', label: 'Neutral 04', bg: { type: 'color', color: [212, 212, 212, 1] }, swatch: '#d4d4d4' },
  { id: 'neutral05', group: 'essentials', label: 'Neutral 05', bg: { type: 'color', color: [189, 189, 189, 1] }, swatch: '#bdbdbd' },
  { id: 'neutral06', group: 'essentials', label: 'Neutral 06', bg: { type: 'color', color: [154, 154, 154, 1] }, swatch: '#9a9a9a' },
  { id: 'neutral07', group: 'essentials', label: 'Neutral 07', bg: { type: 'color', color: [110, 110, 110, 1] }, swatch: '#6e6e6e' },
  { id: 'neutral08', group: 'essentials', label: 'Neutral 08', bg: { type: 'color', color: [71, 71, 71, 1] }, swatch: '#474747' },
  { id: 'darkgrey', group: 'essentials', label: 'Dark grey', bg: { type: 'color', color: [56, 56, 60, 1] }, swatch: '#38383c' },
  { id: 'black', group: 'essentials', label: 'Black', bg: { type: 'color', color: [0, 0, 0, 1] }, swatch: '#000000' },
  { id: 'studioWhite', group: 'studio', label: 'Studio white', bg: { type: 'gradient', from: [255, 255, 255], to: [232, 232, 236] }, swatch: 'linear-gradient(#ffffff,#e8e8ec)' },
  { id: 'studioGrey', group: 'studio', label: 'Studio grey', bg: { type: 'gradient', from: [232, 232, 234], to: [191, 191, 196] }, swatch: 'linear-gradient(#e8e8ea,#bfbfc4)' },
  { id: 'studioBeige', group: 'studio', label: 'Studio beige', bg: { type: 'gradient', from: [243, 233, 220], to: [219, 198, 174] }, swatch: 'linear-gradient(#f3e9dc,#dbc6ae)' },
  { id: 'pastelYellow', group: 'studio', label: 'Studio pastel yellow', bg: { type: 'gradient', from: [255, 247, 214], to: [255, 231, 154] }, swatch: 'linear-gradient(#fff7d6,#ffe79a)' },
  { id: 'pastelOrange', group: 'studio', label: 'Studio pastel orange', bg: { type: 'gradient', from: [255, 234, 219], to: [255, 199, 158] }, swatch: 'linear-gradient(#ffeadb,#ffc79e)' },
  { id: 'pastelGreen', group: 'studio', label: 'Studio pastel green', bg: { type: 'gradient', from: [229, 247, 230], to: [181, 230, 187] }, swatch: 'linear-gradient(#e5f7e6,#b5e6bb)' },
  { id: 'pastelBlue', group: 'studio', label: 'Studio pastel blue', bg: { type: 'gradient', from: [229, 241, 255], to: [181, 212, 255] }, swatch: 'linear-gradient(#e5f1ff,#b5d4ff)' },
  { id: 'pastelPink', group: 'studio', label: 'Studio pastel pink', bg: { type: 'gradient', from: [255, 232, 241], to: [255, 192, 216] }, swatch: 'linear-gradient(#ffe8f1,#ffc0d8)' },
];

export function defaultDoc() {
  return {
    background: { type: 'color', color: [0, 0, 0, 0] },
    placement: { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false },
    outputSize: { type: 'original', width: 1080, height: 1080 },
    adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
    shadow: { type: 'none', intensity: 35, blur: 18, dx: 0, dy: 12 },
    layers: [],
  };
}

export function defaultTextLayer() {
  return {
    id: 'lyr_' + Math.random().toString(36).slice(2, 10),
    type: 'text',
    name: 'Text',
    text: 'Your text',
    font: 'Inter',
    size: 0.08,
    color: '#111111',
    bold: true,
    italic: false,
    align: 'center',
    letterSpacing: 0,
    lineHeight: 1.15,
    x: 0.5,
    y: 0.5,
    rot: 0,
    opacity: 1,
  };
}

export function defaultShapeLayer(shape = 'rectangle') {
  return {
    id: 'lyr_' + Math.random().toString(36).slice(2, 10),
    type: 'shape',
    shape,
    name: shape === 'rectangle' ? 'Rectangle' : shape === 'ellipse' ? 'Ellipse' : 'Star',
    fill: '#2563eb',
    w: 0.28,
    h: 0.28,
    radius: 0.12,
    points: 5,
    innerRatio: 0.45,
    x: 0.5,
    y: 0.5,
    rot: 0,
    opacity: 1,
  };
}

export function defaultImageLayer(blobId, aspect = 1) {
  return {
    id: 'lyr_' + Math.random().toString(36).slice(2, 10),
    type: 'image',
    name: 'Image',
    blobId,
    w: 0.25,
    aspect: aspect || 1,
    x: 0.5,
    y: 0.5,
    rot: 0,
    opacity: 1,
  };
}

async function decodeBitmap(blob) {
  try {
    return await createImageBitmap(blob);
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('Could not decode image'));
        img.src = url;
      });
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }
}

/*
 * Decoded photos are huge (a 12 MP photo is ~48 MB of RAM), so they are kept in
 * an LRU cache with a pixel budget. Users hold a lease while drawing; only
 * images without a lease are evicted. Previews use downscaled copies.
 */
const PIXEL_BUDGET = window.matchMedia('(pointer: coarse)').matches ? 40e6 : 200e6;
const imageCache = new Map(); // key -> { refs, pixels, ready, image }
const blobKeys = new WeakMap();
let nextBlobKey = 1;
let cachedPixels = 0;

function trimCache() {
  for (const [key, entry] of imageCache) {
    if (cachedPixels <= PIXEL_BUDGET) return;
    if (entry.refs > 0 || !entry.image) continue;
    imageCache.delete(key);
    cachedPixels -= entry.pixels;
    entry.image.src.close?.();
  }
}

export const imageCacheStats = () => ({ pixels: cachedPixels, budget: PIXEL_BUDGET, entries: imageCache.size });

async function decodeAt(blob, side) {
  if (!side) {
    const src = await decodeBitmap(blob);
    return { src, width: src.naturalWidth || src.width, height: src.naturalHeight || src.height };
  }
  const full = await acquireImage(blob);
  try {
    const { width, height } = full;
    const s = Math.min(1, side / Math.max(width, height));
    const canvas = makeCanvas(width * s, height * s);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full.src, 0, 0, canvas.width, canvas.height);
    let src = canvas;
    try {
      src = await createImageBitmap(canvas);
      releaseCanvas(canvas);
    } catch {
      /* keep the canvas itself */
    }
    return { src, width, height };
  } finally {
    full.release();
  }
}

/**
 * Leases a decoded image: { src, width, height, release }. width / height are
 * always the original size; src may be smaller when a max side is given.
 */
export async function acquireImage(blob, side = 0) {
  if (!blob) throw new Error('Missing image blob');
  if (!blobKeys.has(blob)) blobKeys.set(blob, nextBlobKey++);
  const key = `${blobKeys.get(blob)}:${side}`;
  let entry = imageCache.get(key);
  if (entry) {
    imageCache.delete(key); // re-insert as most recently used
    imageCache.set(key, entry);
  } else {
    entry = { refs: 0, pixels: 0, image: null, ready: null };
    imageCache.set(key, entry);
    const created = entry;
    created.ready = decodeAt(blob, side).then(
      (image) => {
        created.image = image;
        created.pixels = (image.src.naturalWidth || image.src.width) * (image.src.naturalHeight || image.src.height);
        cachedPixels += created.pixels;
        return image;
      },
      (e) => {
        imageCache.delete(key); // do not cache failures
        throw e;
      },
    );
  }
  entry.refs++;
  try {
    const image = await entry.ready;
    let released = false;
    return {
      ...image,
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        trimCache();
      },
    };
  } catch (e) {
    entry.refs--;
    throw e;
  }
}

/** Frees a canvas' pixels now; iOS otherwise keeps them until a later GC. */
export function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function drawCover(ctx, bmp, w, h) {
  const bw = bmp.width;
  const bh = bmp.height;
  const s = Math.max(w / bw, h / bh);
  const dw = bw * s;
  const dh = bh * s;
  ctx.drawImage(bmp.src, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function drawContain(ctx, bmp, w, h) {
  const bw = bmp.width;
  const bh = bmp.height;
  const s = Math.min(w / bw, h / bh);
  const dw = bw * s;
  const dh = bh * s;
  ctx.drawImage(bmp.src, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/**
 * Border flood-fill cutout approximation for product shots on plain backgrounds.
 * Returns { blob, width, height, coverage, ok, box }.
 */
export async function computeCutout(sourceBlob, { tolerance = 34, maxSide = 1400 } = {}) {
  const bmp = await acquireImage(sourceBlob);
  const srcW = bmp.width;
  const srcH = bmp.height;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const W = Math.max(1, Math.round(srcW * scale));
  const H = Math.max(1, Math.round(srcH * scale));
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp.src, 0, 0, W, H);
  bmp.release();
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;

  // Mean border colour
  let br = 0;
  let bg = 0;
  let bb = 0;
  let bn = 0;
  const add = (x, y) => {
    const i = (y * W + x) * 4;
    br += d[i];
    bg += d[i + 1];
    bb += d[i + 2];
    bn++;
  };
  for (let x = 0; x < W; x += Math.max(1, Math.floor(W / 120))) {
    add(x, 0);
    add(x, H - 1);
  }
  for (let y = 0; y < H; y += Math.max(1, Math.floor(H / 120))) {
    add(0, y);
    add(W - 1, y);
  }
  const mr = br / bn;
  const mg = bg / bn;
  const mb = bb / bn;

  const dist2 = (i) => {
    const dr = d[i] - mr;
    const dg = d[i + 1] - mg;
    const db = d[i + 2] - mb;
    return dr * dr + dg * dg + db * db;
  };

  const attempt = (tol) => {
    const t2 = tol * tol;
    const visited = new Uint8Array(W * H);
    const queue = new Int32Array(W * H);
    let head = 0;
    let tail = 0;
    const push = (p) => {
      if (visited[p]) return;
      const i = p * 4;
      if (dist2(i) > t2) return;
      visited[p] = 1;
      queue[tail++] = p;
    };
    for (let x = 0; x < W; x++) {
      push(x);
      push((H - 1) * W + x);
    }
    for (let y = 0; y < H; y++) {
      push(y * W);
      push(y * W + W - 1);
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % W;
      const y = (p - x) / W;
      if (x > 0) push(p - 1);
      if (x < W - 1) push(p + 1);
      if (y > 0) push(p - W);
      if (y < H - 1) push(p + W);
    }
    let count = 0;
    for (let p = 0; p < W * H; p++) if (visited[p]) count++;
    return { visited, coverage: count / (W * H) };
  };

  let res = attempt(tolerance);
  if (res.coverage < 0.01) res = attempt(tolerance * 1.8);
  const { visited, coverage } = res;
  const ok = coverage > 0.01 && coverage < 0.93;

  // Subject bounding box (unvisited pixels)
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!visited[y * W + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const box =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : { x: 0, y: 0, w: W, h: H };

  const out = new ImageData(new Uint8ClampedArray(d), W, H);
  const od = out.data;
  for (let p = 0; p < W * H; p++) {
    if (visited[p]) od[p * 4 + 3] = 0;
  }
  const outCanvas = makeCanvas(W, H);
  outCanvas.getContext('2d').putImageData(out, 0, 0);
  const blob = await canvasToBlob(outCanvas, 'image/png');
  releaseCanvas(canvas);
  releaseCanvas(outCanvas);
  return { blob, srcWidth: srcW, srcHeight: srcH, width: W, height: H, coverage, ok, box };
}

let filterWorks = null;
/** WebKit (every iPhone browser) can accept ctx.filter and silently ignore it. */
function canvasFilterWorks() {
  if (filterWorks === null) {
    const src = makeCanvas(1, 1);
    const sctx = src.getContext('2d');
    sctx.fillStyle = '#fff';
    sctx.fillRect(0, 0, 1, 1);
    const ctx = makeCanvas(1, 1).getContext('2d');
    ctx.filter = 'brightness(0)';
    ctx.drawImage(src, 0, 0);
    filterWorks = ctx.getImageData(0, 0, 1, 1).data[0] < 10;
  }
  return filterWorks;
}

/** One horizontal box-blur pass over premultiplied RGBA rows. */
function boxBlurRows(src, dst, w, h, size) {
  const lead = Math.floor(size / 2); // pixels ahead of the centre
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let x = 0; x < Math.min(w, lead); x++) sum += src[row + x * 4 + c];
      for (let x = 0; x < w; x++) {
        const add = x + lead;
        const drop = add - size;
        if (add < w) sum += src[row + add * 4 + c];
        if (drop >= 0) sum -= src[row + drop * 4 + c];
        dst[row + x * 4 + c] = sum / size;
      }
    }
  }
}

function transpose(src, dst, w, h) {
  const s = new Uint32Array(src.buffer);
  const d = new Uint32Array(dst.buffer);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[x * h + y] = s[y * w + x];
}

/** Three box passes per axis approximate the Gaussian used by CSS blur(). */
function blurPremultiplied(data, w, h, sigma) {
  const ideal = Math.sqrt(4 * sigma * sigma + 1);
  let lo = Math.floor(ideal);
  if (lo % 2 === 0) lo--;
  const small = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  const sizes = [0, 1, 2].map((i) => (i < small ? lo : lo + 2));
  let a = data;
  let b = new Uint8ClampedArray(data.length);
  for (const [rw, rh] of [[w, h], [h, w]]) {
    for (const size of sizes) {
      boxBlurRows(a, b, rw, rh, size);
      [a, b] = [b, a];
    }
    transpose(a, b, rw, rh);
    [a, b] = [b, a];
  }
  if (a !== data) data.set(a);
}

/** Same result as the ctx.filter pass, computed on the pixels. */
export function applyAdjustInPlace(canvas, adjust = {}, blurPx = 0) {
  const b = 1 + (adjust.brightness || 0) / 100;
  const c = 1 + (adjust.contrast || 0) / 100;
  const s = 1 + (adjust.saturation || 0) / 100;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const tone = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) tone[i] = (clamp(i * b, 0, 255) - 127.5) * c + 127.5;
  for (let i = 0; i < d.length; i += 4) {
    const r = tone[d[i]];
    const g = tone[d[i + 1]];
    const bl = tone[d[i + 2]];
    const grey = (0.213 * r + 0.715 * g + 0.072 * bl) * (1 - s);
    d[i] = grey + r * s;
    d[i + 1] = grey + g * s;
    d[i + 2] = grey + bl * s;
  }
  if (blurPx >= 0.3) {
    for (let i = 0; i < d.length; i += 4) {
      const al = d[i + 3] / 255;
      if (al < 1) for (let k = 0; k < 3; k++) d[i + k] *= al;
    }
    blurPremultiplied(d, canvas.width, canvas.height, blurPx);
    for (let i = 0; i < d.length; i += 4) {
      const al = d[i + 3] / 255;
      if (al > 0 && al < 1) for (let k = 0; k < 3; k++) d[i + k] /= al;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function adjustFilterString(adjust = {}) {
  const b = 1 + (adjust.brightness || 0) / 100;
  const c = 1 + (adjust.contrast || 0) / 100;
  const s = 1 + (adjust.saturation || 0) / 100;
  const blur = Math.max(0, adjust.blur || 0);
  const parts = [];
  if (b !== 1) parts.push(`brightness(${b})`);
  if (c !== 1) parts.push(`contrast(${c})`);
  if (s !== 1) parts.push(`saturate(${s})`);
  if (blur > 0) parts.push(`blur(${blur}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

function fontStack(font) {
  switch (font) {
    case 'Georgia':
      return 'Georgia, "Times New Roman", serif';
    case 'Arial':
      return 'Arial, Helvetica, sans-serif';
    case 'Impact':
      return 'Impact, "Arial Black", sans-serif';
    case 'Courier New':
      return '"Courier New", Courier, monospace';
    case 'Times New Roman':
      return '"Times New Roman", Times, serif';
    default:
      return '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
  }
}

function drawStar(ctx, cx, cy, outer, inner, points) {
  ctx.beginPath();
  const n = Math.max(3, Math.round(points)) * 2;
  for (let i = 0; i < n; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI / points) * i - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawOverlayLayer(ctx, layer, outW, outH, getBlob, bitmaps) {
  const cx = (layer.x ?? 0.5) * outW;
  const cy = (layer.y ?? 0.5) * outH;
  ctx.save();
  ctx.globalAlpha = clamp(layer.opacity ?? 1, 0, 1);
  ctx.translate(cx, cy);
  ctx.rotate(((layer.rot || 0) * Math.PI) / 180);

  if (layer.type === 'text') {
    const px = Math.max(1, (layer.size ?? 0.08) * outH);
    const weight = layer.bold ? '700' : '400';
    const style = layer.italic ? 'italic ' : '';
    ctx.font = `${style}${weight} ${px}px ${fontStack(layer.font)}`;
    ctx.textAlign = layer.align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = layer.color || '#111111';
    try {
      ctx.letterSpacing = `${(layer.letterSpacing || 0) * px}px`;
    } catch {
      /* ignore */
    }
    const lines = String(layer.text ?? '').split('\n');
    const lh = px * (layer.lineHeight || 1.15);
    const startY = -((lines.length - 1) * lh) / 2;
    lines.forEach((line, i) => ctx.fillText(line, 0, startY + i * lh));
  } else if (layer.type === 'shape') {
    const w = (layer.w ?? 0.28) * outW;
    const h = (layer.h ?? 0.28) * outH;
    ctx.fillStyle = layer.fill || '#2563eb';
    if (layer.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (layer.shape === 'star') {
      drawStar(ctx, 0, 0, Math.min(w, h) / 2, (Math.min(w, h) / 2) * clamp(layer.innerRatio ?? 0.45, 0.1, 0.95), layer.points || 5);
      ctx.fill();
    } else {
      roundedRectPath(ctx, -w / 2, -h / 2, w, h, (layer.radius ?? 0.12) * Math.min(w, h));
      ctx.fill();
    }
  } else if (layer.type === 'image') {
    const bmp = bitmaps?.get(layer.blobId) || null;
    if (bmp) {
      const w = (layer.w ?? 0.25) * outW;
      const h = w / (layer.aspect || 1);
      ctx.drawImage(bmp.src, -w / 2, -h / 2, w, h);
    }
  }
  ctx.restore();
}

/**
 * Renders an item to a canvas using its doc.
 * opts: { maxDim, upscale }
 */
export async function renderItem(item, getBlob, opts = {}) {
  const leases = [];
  const load = async (blob, side) => {
    const image = await acquireImage(blob, side);
    leases.push(image);
    return image;
  };
  try {
    return await composeItem(item, getBlob, opts, load);
  } finally {
    for (const l of leases) l.release();
  }
}

async function composeItem(item, getBlob, { maxDim, upscale = 1 }, load) {
  // Previews draw from downscaled copies instead of the full-size photo.
  const side = !maxDim ? 0 : maxDim <= 480 ? 512 : maxDim <= 1100 ? 1200 : 0;
  const doc = item.doc;
  const srcBlob = getBlob(item.sourceBlobId);
  if (!srcBlob) throw new Error('Source image blob missing');
  const srcBmp = await load(srcBlob, side);
  const srcW = srcBmp.width;
  const srcH = srcBmp.height;

  const bgType = doc.background?.type || 'color';
  let cutBmp = null;
  if (bgType !== 'original' && item.cutoutBlobId) {
    const cb = getBlob(item.cutoutBlobId);
    if (cb) {
      try {
        // A subject-box crop magnifies the cut-out, so it needs every pixel.
        cutBmp = await load(cb, doc.outputSize?.type === 'subjectBox' ? 0 : side);
      } catch {
        cutBmp = null;
      }
    }
  }

  // Output canvas size in document space
  let outW = srcW;
  let outH = srcH;
  const os = doc.outputSize || { type: 'original' };
  if (os.type === 'custom' && os.width > 0 && os.height > 0) {
    outW = Math.round(os.width);
    outH = Math.round(os.height);
  } else if (os.type === 'subjectBox' && item.cutoutBox && cutBmp) {
    outW = item.cutoutBox.w;
    outH = item.cutoutBox.h;
  }

  let scale = upscale;
  if (maxDim) scale = Math.min(scale, maxDim / Math.max(outW, outH));
  const cap = Math.min(1, MAX_EXPORT_SIDE / Math.max(outW * scale, outH * scale));
  scale *= cap;

  const cw = Math.max(1, Math.round(outW * scale));
  const ch = Math.max(1, Math.round(outH * scale));
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d');
  const devScale = cw / outW; // includes upscale + preview scaling

  const bg = doc.background || { type: 'color', color: [0, 0, 0, 0] };

  if (bgType === 'original') {
    ctx.save();
    ctx.scale(devScale, devScale);
    drawCover(ctx, srcBmp, outW, outH);
    ctx.restore();
  } else {
    // Background fill
    ctx.save();
    ctx.scale(devScale, devScale);
    if (bg.type === 'color') {
      const [r, g, b, a = 1] = bg.color || [0, 0, 0, 0];
      if (a > 0) {
        ctx.fillStyle = `rgba(${r},${g},${b},${a})`;
        ctx.fillRect(0, 0, outW, outH);
      }
    } else if (bg.type === 'gradient') {
      const { from = [255, 255, 255], to = [220, 220, 220] } = bg;
      const g = ctx.createLinearGradient(0, 0, 0, outH);
      g.addColorStop(0, `rgb(${from.join(',')})`);
      g.addColorStop(1, `rgb(${to.join(',')})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, outW, outH);
    } else if (bg.type === 'image') {
      const blob = getBlob(bg.blobId);
      if (blob) {
        try {
          const bmp = await load(blob, side);
          drawCover(ctx, bmp, outW, outH);
        } catch {
          /* ignore */
        }
      }
    }
    ctx.restore();

    // Subject
    ctx.save();
    ctx.scale(devScale, devScale);
    const placement = doc.placement || { type: 'center', insetPct: 4, mode: 'fit' };
    const sh = doc.shadow || { type: 'none' };
    if (cutBmp) {
      if (sh.type && sh.type !== 'none') {
        const intensity = clamp((sh.intensity ?? 35) / 100, 0, 1);
        const mult = sh.type === 'floating' ? 1.8 : sh.type === 'hard' ? 0.5 : 1;
        ctx.shadowColor = `rgba(0,0,0,${intensity})`;
        ctx.shadowBlur = (sh.blur ?? 18) * mult * devScale;
        ctx.shadowOffsetX = (sh.dx ?? 0) * mult * devScale;
        ctx.shadowOffsetY = (sh.dy ?? 12) * mult * devScale;
      }
      const cwCut = cutBmp.width;
      const chCut = cutBmp.height;

      // Rotation / flip about the subject's centre
      const rot = placement.rotation || 0;
      const flipH = !!placement.flipH;
      let drawFn;
      if (os.type === 'subjectBox' && item.cutoutBox) {
        const b = item.cutoutBox;
        drawFn = () => ctx.drawImage(cutBmp.src, b.x, b.y, b.w, b.h, 0, 0, outW, outH);
        // box crop is already centred
      } else if (placement.type === 'original' && outW === srcW && outH === srcH) {
        drawFn = () => ctx.drawImage(cutBmp.src, 0, 0, outW, outH);
      } else if (placement.type === 'original') {
        const s = placement.mode === 'fill' ? Math.max(outW / cwCut, outH / chCut) : Math.min(outW / cwCut, outH / chCut);
        const dw = cwCut * s;
        const dh = chCut * s;
        drawFn = () => ctx.drawImage(cutBmp.src, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      } else {
        const inset = clamp(placement.insetPct ?? 4, 0, 45) / 100;
        const availW = outW * (1 - 2 * inset);
        const availH = outH * (1 - 2 * inset);
        const s = placement.mode === 'fill' ? Math.max(availW / cwCut, availH / chCut) : Math.min(availW / cwCut, availH / chCut);
        const dw = cwCut * s;
        const dh = chCut * s;
        drawFn = () => ctx.drawImage(cutBmp.src, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      }
      if (rot || flipH) {
        ctx.translate(outW / 2, outH / 2);
        ctx.rotate((rot * Math.PI) / 180);
        if (flipH) ctx.scale(-1, 1);
        ctx.translate(-outW / 2, -outH / 2);
      }
      drawFn();
    } else {
      // No cutout: show the source photo fitted into the canvas
      ctx.save();
      const inset = clamp(placement.insetPct ?? 4, 0, 45) / 100;
      ctx.translate(outW * inset, outH * inset);
      drawContain(ctx, srcBmp, outW * (1 - 2 * inset), outH * (1 - 2 * inset));
      ctx.restore();
    }
    ctx.restore();
  }

  // Overlay layers
  ctx.save();
  ctx.scale(devScale, devScale);
  const bitmaps = new Map();
  for (const layer of doc.layers || []) {
    if (layer.type === 'image' && layer.blobId && !bitmaps.has(layer.blobId)) {
      const b = getBlob(layer.blobId);
      if (b) {
        try {
          bitmaps.set(layer.blobId, await load(b, side));
        } catch {
          /* ignore */
        }
      }
    }
  }
  for (const layer of doc.layers || []) drawOverlayLayer(ctx, layer, outW, outH, getBlob, bitmaps);
  ctx.restore();

  // Adjust filter pass
  const filter = adjustFilterString(doc.adjust || {});
  if (filter !== 'none') {
    const blurAmount = Math.max(0, doc.adjust?.blur || 0) * devScale;
    if (!canvasFilterWorks()) {
      applyAdjustInPlace(canvas, doc.adjust, blurAmount);
      return canvas;
    }
    const tmp = makeCanvas(cw, ch);
    const tctx = tmp.getContext('2d');
    const blurPx = blurAmount;
    const b = 1 + (doc.adjust?.brightness || 0) / 100;
    const c = 1 + (doc.adjust?.contrast || 0) / 100;
    const s = 1 + (doc.adjust?.saturation || 0) / 100;
    tctx.filter = `brightness(${b}) contrast(${c}) saturate(${s})${blurPx ? ` blur(${blurPx}px)` : ''}`;
    tctx.drawImage(canvas, 0, 0);
    releaseCanvas(canvas);
    return tmp;
  }
  return canvas;
}

export function canvasToBlob(canvas, mime = 'image/png', quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas encoding failed'))), mime, quality);
  });
}

export function docHasTransparency(doc) {
  const bg = doc.background || {};
  if (bg.type === 'original') return false;
  if (bg.type === 'color') return (bg.color?.[3] ?? 1) < 1;
  if (bg.type === 'gradient' || bg.type === 'image') return false;
  return true;
}

export function mimeForFormat(format, doc) {
  if (format === 'png') return 'image/png';
  if (format === 'jpg' || format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  // auto
  return docHasTransparency(doc) ? 'image/png' : 'image/jpeg';
}

export function extForMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  return 'jpg';
}

export function isSupportedImage(file) {
  return /^image\/(png|jpe?g|webp|avif|gif|bmp|hei[cf])$/i.test(file.type || '') || /\.(png|jpe?g|webp|avif|gif|bmp|hei[cf])$/i.test(file.name || '');
}

export async function renderThumbnail(item, getBlob, maxDim = 220) {
  const canvas = await renderItem(item, getBlob, { maxDim });
  return canvas;
}
