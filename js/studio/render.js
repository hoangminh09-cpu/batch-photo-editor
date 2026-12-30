/**
 * Draws a design. Positions and sizes are in document pixels; `scale` maps them
 * to the output. preload() fetches images, after which drawing is synchronous,
 * so dragging and video recording stay smooth.
 */
import { MAX_EXPORT_SIDE, acquireImage, releaseCanvas } from '../imageproc.js';
import { measureLight } from '../light.js';
import { fillBackground, layerShadow, needsShadow, paintBackdrop, paintLayer, placeLayer } from '../draw.js';
import { host } from '../host.js';
import { drawShape, drawText } from '../layers.js';
import { clamp, uid } from '../util.js';
import { sdb } from './db.js';
import { copyCanvas, css, gaussian, isOpaque, makeCanvas } from './fx.js';

const coarse = window.matchMedia('(pointer: coarse)').matches;
/** Longest side of photos while they are edited: keeps phones within their canvas memory. Designs store them at this size, batches keep the original. */
export const MAX_SIDE = coarse ? 2048 : host ? MAX_EXPORT_SIDE : 3000;

/* --------------------------------------------------------------- assets */
const images = new Map(); // blob id -> canvas, least recently used first
const loading = new Map();
const MAX_IMAGES = coarse ? 10 : 30;

export async function blobToCanvas(blob, maxSide = MAX_SIDE) {
  const img = await acquireImage(blob);
  try {
    const s = Math.min(1, maxSide / Math.max(img.width, img.height));
    return copyCanvas(img.src, img.width * s, img.height * s);
  } finally {
    img.release();
  }
}

export const canvasBlob = (canvas, type = 'image/png', quality = 0.92) =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the image'))), type, quality));

function remember(id, canvas) {
  images.delete(id);
  images.set(id, canvas);
}

/** The stored file of an image: from the batch, or from the designs. */
export const imageBlob = (id) => (host && id.startsWith('blob_') ? host.getBlob(id) : sdb.getBlob(id));

export async function loadImage(id) {
  if (images.has(id)) {
    remember(id, images.get(id));
    return images.get(id);
  }
  if (!loading.has(id)) {
    loading.set(id, (async () => {
      const blob = await imageBlob(id);
      if (!blob) throw new Error('An image of this design is missing');
      const canvas = await blobToCanvas(blob, host ? MAX_SIDE : 4096);
      remember(id, canvas);
      return canvas;
    })().finally(() => loading.delete(id)));
  }
  return loading.get(id);
}

/** Stores a canvas (or blob) and returns its id. */
export async function storeImage(source, type) {
  const id = uid('img');
  const isBlob = source instanceof Blob;
  await sdb.putBlob(id, isBlob ? source : await canvasBlob(source, type));
  if (!isBlob) remember(id, source);
  return id;
}

/** Stores a file as it is, with the canvas to edit it on. */
export async function storeFile(blob, canvas) {
  const id = uid('img');
  await sdb.putBlob(id, blob);
  remember(id, canvas);
  return id;
}

/**
 * Stores a photo after it was retouched. Large photos are retouched on a smaller copy, so only
 * what was painted comes from there: the rest keeps every pixel. id: the photo before.
 */
export async function storeRetouched(id, before, after) {
  const type = isOpaque(after) ? 'image/jpeg' : 'image/png';
  const blob = host && (await imageBlob(id));
  const img = blob && (await acquireImage(blob));
  try {
    const s = img ? Math.min(1, MAX_EXPORT_SIDE / Math.max(img.width, img.height)) : 0;
    if (img && img.width * s > before.width + 1 && before.width === after.width && before.height === after.height) {
      const full = copyCanvas(img.src, img.width * s, img.height * s);
      const patch = painted(before, after);
      const ctx = full.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(patch, 0, 0, full.width, full.height);
      const file = await canvasBlob(full, type, 0.95);
      releaseCanvas(full);
      releaseCanvas(patch);
      return await storeFile(file, after);
    }
  } finally {
    img?.release();
  }
  return storeImage(after, type);
}

/** The pixels of `after` that differ from `before`, with a soft edge. */
function painted(before, after) {
  const { width: w, height: h } = after;
  const [a, b] = [before, after].map((c) => c.getContext('2d').getImageData(0, 0, w, h).data);
  const mask = makeCanvas(w, h);
  const m = mask.getContext('2d', { willReadFrequently: true });
  const img = m.createImageData(w, h);
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) img.data[i + 3] = 255;
  }
  m.putImageData(img, 0, 0);
  const wide = makeCanvas(w, h);
  const x = wide.getContext('2d', { willReadFrequently: true });
  for (const [dx, dy] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]]) x.drawImage(mask, dx, dy);
  gaussian(wide, 1);
  releaseCanvas(mask);
  x.globalCompositeOperation = 'source-in';
  x.drawImage(after, 0, 0);
  return wide;
}

export const docBlobIds = (doc) =>
  [doc.bg.blobId, ...doc.layers.flatMap((l) => [l.srcId, l.maskId])].filter(Boolean);

export async function preload(doc) {
  const ids = docBlobIds(doc);
  await Promise.all(ids.map((id) => loadImage(id).catch(() => null)));
  const keep = new Set(ids);
  for (const id of images.keys()) {
    if (images.size <= MAX_IMAGES) break;
    if (!keep.has(id)) images.delete(id);
  }
}

/* ---------------------------------------------------------- layer bitmap */
const bitmaps = new Map(); // layer id -> { key, canvas, pad }
const shadows = new Map(); // layer id -> { key, canvas, margin }
const cuts = new Map(); // `${src}:${mask}` -> canvas

/** The photo with its cut-out mask applied, at full size. */
export function photoCanvas(l) {
  const src = images.get(l.srcId);
  if (!src || !l.maskId) return src || null;
  const key = `${l.srcId}:${l.maskId}`;
  let cut = cuts.get(key);
  if (!cut) {
    const mask = images.get(l.maskId);
    if (!mask) return src;
    cut = copyCanvas(src);
    const ctx = cut.getContext('2d');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0, cut.width, cut.height);
    cuts.set(key, cut);
    if (cuts.size > (coarse ? 3 : 8)) cuts.delete(cuts.keys().next().value);
  }
  return cut;
}

const CONTENT = ['type', 'w', 'h', 'srcId', 'maskId', 'crop', 'flipH', 'flipV', 'text', 'font', 'size', 'color', 'bold', 'italic', 'align', 'spacing', 'lineHeight', 'wrapW', 'curve', 'box', 'shape', 'fill', 'fillOn', 'stroke', 'strokeW', 'radius'];
const EFFECTS = ['adjust', 'filter', 'blur', 'outline', 'persp', 'gain'];

const lights = new WeakMap(); // photo canvas -> gain
/** Measured on the whole photo, so that cropping it does not change its brightness. */
function lightFor(l) {
  const photo = l.type === 'photo' && l.fx.adjust?.light && photoCanvas(l);
  if (!photo) return 1;
  if (!lights.has(photo)) lights.set(photo, measureLight(photo, photo.width, photo.height));
  return lights.get(photo);
}

/** Rasterises one layer with its own effects. Cached until something it depends on changes. */
export function layerBitmap(l, scale) {
  const f = l.fx || {};
  const key = JSON.stringify([scale, CONTENT.map((k) => l[k]), EFFECTS.map((k) => f[k]), !!images.get(l.srcId), !!images.get(l.maskId)]);
  const hit = bitmaps.get(l.id);
  if (hit?.key === key) return hit;
  const entry = paintLayer(l, scale, (ctx, w, h) => {
    if (l.type === 'photo') {
      const img = photoCanvas(l);
      if (img) {
        const c = l.crop || { x: 0, y: 0, w: 1, h: 1 };
        ctx.drawImage(img, c.x * img.width, c.y * img.height, c.w * img.width, c.h * img.height, -w / 2, -h / 2, w, h);
      }
    } else {
      ctx.scale(scale, scale);
      if (l.type === 'text') drawText(ctx, l);
      else drawShape(ctx, l);
    }
  }, lightFor(l));
  entry.key = key;
  if (hit) releaseCanvas(hit.canvas);
  bitmaps.set(l.id, entry);
  return entry;
}

/** Frees everything belonging to layers that are no longer on screen. */
export function dropCaches(keepIds = []) {
  for (const cache of [bitmaps, shadows]) {
    for (const [id, e] of cache) {
      if (keepIds.includes(id)) continue;
      releaseCanvas(e.canvas);
      cache.delete(id);
    }
  }
}

/* ------------------------------------------------------------------ doc */
function shadowOf(l, bmp, scale, quality) {
  const key = JSON.stringify([bmp.key, l.fx.shadow, quality]);
  const hit = shadows.get(l.id);
  if (hit?.key === key) return hit;
  const entry = layerShadow(l, bmp, scale, quality);
  entry.key = key;
  if (hit) releaseCanvas(hit.canvas);
  shadows.set(l.id, entry);
  return entry;
}

export function drawLayer(ctx, l, scale, { quality = 420, docW = 0, docH = 0 } = {}) {
  const bmp = layerBitmap(l, scale);
  placeLayer(ctx, l, scale, bmp, { shadow: needsShadow(l) && shadowOf(l, bmp, scale, quality), docW, docH });
}

const bgCache = { key: '', canvas: null };

export function drawBackground(ctx, doc, scale) {
  const { bg } = doc;
  const W = doc.w * scale;
  const H = doc.h * scale;
  if (bg.type !== 'image') {
    fillBackground(ctx, bg, W, H);
    return;
  }
  const img = images.get(bg.blobId);
  if (!img) return;
  const key = JSON.stringify([bg, W, H]);
  if (bgCache.key !== key) {
    if (bgCache.canvas) releaseCanvas(bgCache.canvas);
    Object.assign(bgCache, { key, canvas: paintBackdrop(bg, W, H, img) });
  }
  ctx.drawImage(bgCache.canvas, 0, 0);
}

/** Synchronous; images must be preloaded. */
export function drawDoc(ctx, doc, scale, opts = {}) {
  drawBackground(ctx, doc, scale);
  for (const l of doc.layers) if (!l.hidden) drawLayer(ctx, l, scale, { ...opts, docW: doc.w, docH: doc.h });
}

export async function renderDoc(doc, { scale = 1, matte = null, quality = 900 } = {}) {
  await preload(doc);
  const s = Math.min(scale, 4096 / Math.max(doc.w, doc.h));
  const canvas = makeCanvas(doc.w * s, doc.h * s);
  const ctx = canvas.getContext('2d');
  if (matte) {
    ctx.fillStyle = matte;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  drawDoc(ctx, doc, s, { quality });
  return canvas;
}

export { css };
