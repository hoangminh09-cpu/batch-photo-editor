import { clamp } from './util.js';
import { findSubject } from './matte.js';
import { applyLight, measureLight } from './light.js';

export const MAX_ITEMS = 250;
export const CONCURRENCY = window.matchMedia('(pointer: coarse)').matches ? 2 : 3;
export const MAX_EXPORT_SIDE = 4096;
/** Cut-outs are made and stored at this size. Exports use them as a mask on the full photo. */
const CUTOUT_SIDE = 1400;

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

/** The look every new batch photo starts with: centred on a white square, with a soft shadow. */
export function defaultDoc() {
  return {
    background: { type: 'color', color: [255, 255, 255, 1], presetId: 'white' },
    placement: { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false },
    outputSize: { type: 'custom', width: 1512, height: 1512 },
    adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
    shadow: { type: 'soft', intensity: 35, blur: 18, dx: 0, dy: 12 },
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
 * Cuts out the subject. Plain backdrops are removed by colour, which is instant and
 * exact; everything else goes to the on-device model.
 * ai: 'auto' (default), 'always' or 'never'.
 * ok is false when there is nothing sensible to remove, such as a close-up that
 * fills the frame. Callers then keep the whole photo. asked: see findSubject().
 */
export function computeCutout(sourceBlob, { maxSide = CUTOUT_SIDE, ai = 'auto', asked } = {}) {
  return cutOut(sourceBlob, maxSide, async (img, canvas) => {
    const plain = ai === 'always' ? null : plainBackdropMask(img);
    if (plain || ai === 'never') return { alpha: plain, method: 'plain' };
    const found = await findSubject((c, side) => c.drawImage(canvas, 0, 0, side, side), asked);
    return { alpha: isSubject(found) ? refineMask(img, found) : null, method: 'model' };
  });
}

/**
 * For close-ups the model cannot read: removes what looks like the background of
 * other photos from the same shoot. refs: [{ source, cutout }] blobs.
 */
export async function cutoutLikeOthers(sourceBlob, refs, { maxSide = CUTOUT_SIDE } = {}) {
  const likely = await learnBackground(refs);
  return cutOut(sourceBlob, maxSide, async (img, canvas) => {
    const alpha = backgroundAtEdges(canvas, likely);
    return { alpha: alpha && refineMask(img, { alpha, side: LEARN_SIDE }), method: 'colour' };
  });
}

/** The cut-out for a mask made by hand: a canvas whose alpha covers the whole photo. */
export const cutoutFromMask = (sourceBlob, mask, { maxSide = CUTOUT_SIDE } = {}) =>
  cutOut(sourceBlob, maxSide, async ({ width, height }) => {
    const c = makeCanvas(width, height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(mask, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    releaseCanvas(c);
    return { alpha: Uint8Array.from({ length: width * height }, (_, p) => data[p * 4 + 3]), method: 'manual' };
  });

/** The same cut-out for another version of its photo, such as an enlarged one. cutout: a blob. */
export async function moveCutout(sourceBlob, cutout) {
  const mask = await acquireImage(cutout);
  try {
    return await cutoutFromMask(sourceBlob, mask.src);
  } finally {
    mask.release();
  }
}

/**
 * Full-size alpha for an area the user tapped. With `rest`, it is the alpha of
 * everything else instead. Either way the edge is pulled slightly inwards, so no
 * rim of the removed part stays. Only the piece under the tap (x and y from 0 to 1)
 * counts: the model sometimes adds a similar-looking part of the product elsewhere.
 */
export function pickedAlpha(img, { alpha, side }, { x, y }, rest) {
  const a = alpha.slice();
  const speck = side * side * 0.0015;
  const at = Math.min(side - 1, Math.floor(y * side)) * side + Math.min(side - 1, Math.floor(x * side));
  const { best } = largestPatch((p) => alpha[p] > 127, side, side);
  const keep = (patch) => (alpha[at] ? patch.includes(at) : patch.length >= Math.min(speck, best));
  const fill = (inside, value, stays) =>
    eachPatch(inside, side, side, (patch) => {
      if (!stays(patch)) for (const p of patch) a[p] = value;
      return 0;
    });
  fill((p) => alpha[p] > 127, 0, keep);
  fill((p) => alpha[p] <= 127, 255, (hole) => hole.length >= speck);
  if (rest) for (let p = 0; p < a.length; p++) a[p] = 255 - a[p];
  return refineMask(img, { alpha: a, side });
}

/**
 * The box around the subject, or null if nothing is left. Specks far smaller than the
 * biggest piece do not count, so a crumb of floor cannot push the product off centre.
 * Pieces are found on a coarse grid, which is quick; the box itself is exact.
 */
function subjectBox(alpha, W, H) {
  const S = 8;
  const gw = Math.ceil(W / S);
  const gh = Math.ceil(H / S);
  const solid = new Uint8Array(gw * gh); // solid pixels per cell, at most 64
  const cell = (x, y) => Math.floor(y / S) * gw + Math.floor(x / S);
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) if (alpha[p] > 127) solid[cell(x, y)]++;
  const area = (patch) => patch.reduce((sum, c) => sum + solid[c], 0);
  const pieces = [];
  eachPatch((c) => solid[c] > 0, gw, gh, (patch) => {
    pieces.push({ cells: patch.slice(), area: area(patch) });
    return 0;
  });
  const most = Math.max(0, ...pieces.map((p) => p.area));
  for (const p of pieces) if (p.area < most * 0.003) for (const c of p.cells) solid[c] = 0;
  let [x0, y0, x1, y1] = [W, H, -1, -1];
  for (let y = 0, p = 0; y < H; y++) {
    for (let x = 0; x < W; x++, p++) {
      if (alpha[p] < 128 || !solid[cell(x, y)]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Decodes the photo, applies the alpha that find() returns, and measures the result. */
async function cutOut(sourceBlob, maxSide, find) {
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
  try {
    const img = ctx.getImageData(0, 0, W, H);
    const { alpha, method } = await find(img, canvas);
    const ok = !!alpha;
    let kept = 0;
    if (ok) {
      const d = img.data;
      for (let p = 0; p < W * H; p++) {
        d[p * 4 + 3] = alpha[p];
        if (alpha[p] > 127) kept++;
      }
      ctx.putImageData(img, 0, 0);
    }
    return {
      blob: await canvasToBlob(canvas, 'image/png'),
      srcWidth: srcW,
      srcHeight: srcH,
      width: W,
      height: H,
      coverage: ok ? 1 - kept / (W * H) : 0,
      ok,
      method,
      box: (ok && subjectBox(alpha, W, H)) || { x: 0, y: 0, w: W, h: H },
    };
  } finally {
    releaseCanvas(canvas);
  }
}

const LEARN_SIDE = 512;

/** Colour cell of a pixel: coarse brightness (8 steps), finer colour (32 x 32 steps). */
function colourCell(d, i) {
  const y = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  const u = Math.min(31, Math.max(0, (d[i] - y + 128) >> 3));
  const v = Math.min(31, Math.max(0, (d[i + 2] - y + 128) >> 3));
  return ((y >> 5) << 10) | (u << 5) | v;
}

/** Per colour cell: how much likelier it is in the backgrounds than in the subjects (log ratio, capped). */
async function learnBackground(refs) {
  const side = 256;
  const back = new Float32Array(8192);
  const front = new Float32Array(8192);
  const canvas = makeCanvas(side, side);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = async (blob) => {
    const bmp = await acquireImage(blob, 512);
    ctx.clearRect(0, 0, side, side);
    ctx.drawImage(bmp.src, 0, 0, side, side);
    bmp.release();
    return ctx.getImageData(0, 0, side, side).data;
  };
  for (const { source, cutout } of refs) {
    const s = await pixels(source);
    const c = await pixels(cutout);
    for (let i = 0; i < s.length; i += 4) {
      if (c[i + 3] < 8) back[colourCell(s, i)]++;
      else if (c[i + 3] > 247) front[colourCell(s, i)]++;
    }
  }
  releaseCanvas(canvas);
  // Neighbouring cells count too, because light differs a little between photos.
  const spread = (a) => {
    for (const step of [1024, 32, 1]) {
      const size = step === 1024 ? 8 : 32;
      const from = a.slice();
      for (let k = 0; k < a.length; k++) {
        const at = Math.floor(k / step) % size;
        a[k] = from[k] * 0.5 + (at ? from[k - step] : 0) * 0.25 + (at < size - 1 ? from[k + step] : 0) * 0.25;
      }
    }
    const total = a.reduce((m, x) => m + x, 0) || 1;
    return a.map((x) => x / total);
  };
  const [b, f] = [spread(back), spread(front)];
  // The colour must also belong to the background at any brightness. Otherwise a white
  // or black part of the product could pass for a highlight or a shadow on the floor.
  const anyLight = (a) => {
    const sum = new Float32Array(1024);
    a.forEach((x, k) => (sum[k & 1023] += x));
    return sum;
  };
  const [bc, fc] = [anyLight(b), anyLight(f)];
  // The constants keep colours that were hardly ever seen from counting as evidence.
  const ratio = (x, y, rare) => Math.min(4, Math.max(-4, Math.log((x + rare) / (y + rare))));
  return b.map((x, k) => Math.min(ratio(x, f[k], 3e-4), ratio(bc[k & 1023], fc[k & 1023], 2e-3)));
}

/** A square mask without the background areas that touch the frame, or null if there are none. */
function backgroundAtEdges(photo, likely) {
  const S = LEARN_SIDE;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, 0, 0, S, S);
  const { data } = ctx.getImageData(0, 0, S, S);
  releaseCanvas(canvas);
  const score = new Float32Array(S * S);
  for (let p = 0; p < S * S; p++) score[p] = likely[colourCell(data, p * 4)];
  boxMean(score, S, S, 3, new Float32Array(S * S));

  const alpha = new Uint8Array(S * S).fill(255);
  const removed = eachPatch((p) => score[p] > 1, S, S, (patch, atEdge) => {
    // Small or doubtful areas stay: a leftover is easier to fix than a hole in the product.
    const mean = patch.reduce((m, p) => m + score[p], 0) / patch.length;
    if (!atEdge || patch.length < S * S * 0.003 || mean < 2.5) return 0;
    for (const p of patch) alpha[p] = 0;
    return patch.length;
  });
  if (!removed || removed > S * S * 0.8) return null;
  // Specks left inside the removed area are floor details, not product.
  eachPatch((p) => alpha[p] > 0, S, S, (patch) => {
    if (patch.length < S * S * 0.01) for (const p of patch) alpha[p] = 0;
    return 0;
  });
  return alpha;
}

/** Calls visit(pixels, reachesFrame) for every connected patch where inside(p) is true. Returns the sum of its results. */
function eachPatch(inside, w, h, visit) {
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let sum = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || !inside(s)) continue;
    let tail = 0;
    let edge = false;
    seen[s] = 1;
    queue[tail++] = s;
    for (let head = 0; head < tail; head++) {
      const p = queue[head];
      const x = p % w;
      if (x === 0 || x === w - 1 || p < w || p >= w * (h - 1)) edge = true;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= w * h || seen[q] || !inside(q)) continue;
        seen[q] = 1;
        queue[tail++] = q;
      }
    }
    sum += visit(queue.subarray(0, tail), edge);
  }
  return sum;
}

/** Area of the largest connected patch where inside(p) is true, the total, and whether that patch reaches the frame. */
function largestPatch(inside, w, h) {
  let best = 0;
  let bestAtEdge = false;
  const total = eachPatch(inside, w, h, (patch, atEdge) => {
    if (patch.length > best) {
      best = patch.length;
      bestAtEdge = atEdge;
    }
    return patch.length;
  });
  return { best, total, bestAtEdge };
}

/**
 * Alpha for a photo with a plain backdrop, or null if the backdrop is not plain:
 * nearly the whole frame edge must be one colour, and removing that colour must
 * leave mostly one object (its floor shadow may be a second, smaller patch).
 */
function plainBackdropMask({ data: d, width: W, height: H }, tolerance = 34) {
  const edge = [];
  for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x);
  for (let y = 1; y < H - 1; y++) edge.push(y * W, y * W + W - 1);
  const middle = (k) => edge.map((p) => d[p * 4 + k]).sort((m, n) => m - n)[edge.length >> 1];
  const [r, g, b] = [middle(0), middle(1), middle(2)];
  const near = (p) => (d[p * 4] - r) ** 2 + (d[p * 4 + 1] - g) ** 2 + (d[p * 4 + 2] - b) ** 2 <= tolerance ** 2;
  const seeds = edge.filter(near);
  if (seeds.length < edge.length * 0.97) return null;

  const alpha = new Uint8Array(W * H).fill(255);
  const queue = new Int32Array(W * H);
  let tail = 0;
  const push = (p) => {
    if (!alpha[p] || !near(p)) return;
    alpha[p] = 0;
    queue[tail++] = p;
  };
  seeds.forEach(push);
  for (let head = 0; head < tail; head++) {
    const p = queue[head];
    const x = p % W;
    if (x > 0) push(p - 1);
    if (x < W - 1) push(p + 1);
    if (p >= W) push(p - W);
    if (p < W * (H - 1)) push(p + W);
  }
  const removed = tail / (W * H);
  if (removed < 0.01 || removed > 0.985) return null;
  const { best, total } = largestPatch((p) => alpha[p] > 0, W, H);
  return best > total * 0.7 ? alpha : null;
}

/**
 * Is this a product, or a close-up where the model only picked out a print or a seam?
 * Small finds count only if they are one separate object away from the frame.
 */
function isSubject({ alpha, side, model }) {
  const { best, total, bestAtEdge } = largestPatch((p) => alpha[p] > 127, side, side);
  const area = total / (side * side);
  if (area > 0.985 || area < 0.004) return false;
  if (area >= (model === 'best' ? 0.08 : 0.2)) return true;
  return best > total * 0.85 && !bestAtEdge;
}

/** Mean over a (2r + 1) square, in place, using running sums. */
function boxMean(a, w, h, r, tmp) {
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const o = y * w;
    for (let x = 0; x < Math.min(r, w); x++) sum += a[o + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) sum += a[o + x + r];
      if (x - r - 1 >= 0) sum -= a[o + x - r - 1];
      tmp[o + x] = sum / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y < Math.min(r, h); y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) sum += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) sum -= tmp[(y - r - 1) * w + x];
      a[y * w + x] = sum / (Math.min(h - 1, y + r) - Math.max(0, y - r) + 1);
    }
  }
}

/** Enlarges the model's small mask and snaps its edge to the photo's (a guided filter). */
function refineMask({ data: d, width: W, height: H }, { alpha, side }) {
  const small = makeCanvas(side, side);
  const m = new ImageData(side, side);
  for (let p = 0; p < side * side; p++) m.data[p * 4 + 3] = alpha[p];
  small.getContext('2d').putImageData(m, 0, 0);
  const big = makeCanvas(W, H);
  const ctx = big.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, W, H);
  const up = ctx.getImageData(0, 0, W, H).data;
  releaseCanvas(small);
  releaseCanvas(big);

  const n = W * H;
  const guide = new Float32Array(n);
  const mask = new Float32Array(n);
  const gm = new Float32Array(n);
  const gg = new Float32Array(n);
  const tmp = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    guide[p] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
    mask[p] = up[i + 3] / 255;
    gm[p] = guide[p] * mask[p];
    gg[p] = guide[p] * guide[p];
  }
  const g = guide.slice();
  const r = Math.max(2, Math.round((Math.max(W, H) / side) * 2));
  for (const a of [guide, mask, gm, gg]) boxMean(a, W, H, r, tmp);
  // Per window: mask = a * guide + b. gm holds a, mask holds b.
  for (let p = 0; p < n; p++) {
    gm[p] = (gm[p] - guide[p] * mask[p]) / (gg[p] - guide[p] * guide[p] + 1e-3);
    mask[p] -= gm[p] * guide[p];
  }
  boxMean(gm, W, H, r, tmp);
  boxMean(mask, W, H, r, tmp);
  const out = new Uint8Array(n);
  // The steeper curve pulls the edge slightly inwards, which hides the old background's colour.
  for (let p = 0; p < n; p++) out[p] = Math.round(255 * Math.min(1, Math.max(0, (gm[p] * g[p] + mask[p] - 0.35) / 0.5)));
  return out;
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

/** The photo itself with the cut-out as its mask, or null if the cut-out already has enough pixels for this width. */
function fullSizeCutout(photo, cutout, width) {
  const most = Math.min(1, MAX_EXPORT_SIDE / Math.max(photo.width, photo.height));
  const w = Math.min(Math.ceil(width), Math.round(photo.width * most));
  if (w <= cutout.width) return null;
  const canvas = makeCanvas(w, (w * photo.height) / photo.width);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo.src, 0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(cutout.src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Pixel size of a "Subject box" export at 1x. */
export function subjectBoxSize({ cutoutBox: b, sourceDims: d }) {
  const up = Math.max(1, Math.max(d.width, d.height) / CUTOUT_SIDE);
  const cap = Math.min(1, MAX_EXPORT_SIDE / (Math.max(b.w, b.h) * up));
  return { width: Math.round(b.w * up * cap), height: Math.round(b.h * up * cap) };
}

/** Which sides of the photo cut the subject off. The box is in cut-out pixels, w x h is the whole cut-out. */
export const croppedSides = (box, w, h) => ({
  left: box.x <= w * 0.005,
  right: box.x + box.w >= w * 0.995,
  top: box.y <= h * 0.005,
  bottom: box.y + box.h >= h * 0.995,
});

/** The names of the sides where the photo cuts this item's subject off. */
export function croppedSideNames({ cutoutBox: box, sourceDims: d }) {
  if (!box || !d) return [];
  const s = Math.min(1, CUTOUT_SIDE / Math.max(d.width, d.height));
  const cut = croppedSides(box, d.width * s, d.height * s);
  return ['left', 'right', 'top', 'bottom'].filter((side) => cut[side]);
}

/** Whether cropped sides go without padding. Fill never does, and it is off in photos saved with Fill. */
export const ignoresCropped = (placement) => placement?.mode !== 'fill' && placement?.ignoreCropped !== false;

/**
 * "Center": puts the box around the subject, not the photo, in the middle of the space
 * inside the padding. A side where the photo cuts the subject off gets no padding, and
 * if only one of two opposite sides is cut off, the subject sits flush against it.
 * Returns the scale, where the whole cut-out goes (x, y) and the subject's centre (cx, cy).
 */
export function placeSubject(box, cutW, cutH, outW, outH, placement) {
  const b = box || { x: 0, y: 0, w: cutW, h: cutH };
  const inset = clamp(placement?.insetPct ?? 4, 0, 45) / 100;
  const cut = ignoresCropped(placement) ? croppedSides(b, cutW, cutH) : {};
  const room = (from, to) => 1 - (from ? 0 : inset) - (to ? 0 : inset);
  const sx = (outW * room(cut.left, cut.right)) / b.w;
  const sy = (outH * room(cut.top, cut.bottom)) / b.h;
  const s = placement?.mode === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy);
  const start = (from, to, free) => (!!from === !!to ? free / 2 : from ? 0 : free);
  const x = start(cut.left, cut.right, outW - b.w * s);
  const y = start(cut.top, cut.bottom, outH - b.h * s);
  return { s, x: x - b.x * s, y: y - b.y * s, cx: x + (b.w * s) / 2, cy: y + (b.h * s) / 2 };
}

const lightOf = new WeakMap(); // blob -> gain, so previews and exports of a photo always agree
/** How much "Improve lighting" brightens this photo; 1 when it is off. */
function lightFor(doc, blob, bmp) {
  if (!doc.adjust?.light) return 1;
  if (!lightOf.has(blob)) lightOf.set(blob, measureLight(bmp.src, bmp.width, bmp.height));
  return lightOf.get(blob);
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
    // The box is measured on the cut-out, which can be smaller than the photo.
    outW = Math.round((item.cutoutBox.w * srcW) / cutBmp.width);
    outH = Math.round((item.cutoutBox.h * srcW) / cutBmp.width);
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
    applyLight(canvas, lightFor(doc, srcBlob, srcBmp));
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

      const rot = placement.rotation || 0;
      const flipH = !!placement.flipH;
      const box = os.type === 'subjectBox' && item.cutoutBox;
      // Size of the whole photo frame on the canvas
      let dw = outW;
      let dh = outH;
      let at = { x: 0, y: 0, cx: outW / 2, cy: outH / 2 };
      if (box) {
        dw = (outW * cwCut) / box.w;
      } else if (placement.type !== 'original' || outW !== srcW || outH !== srcH) {
        // "Original" keeps the photo's own framing, so there the whole photo is placed.
        at = placement.type === 'original'
          ? placeSubject(null, cwCut, chCut, outW, outH, { mode: placement.mode, insetPct: 0 })
          : placeSubject(item.cutoutBox, cwCut, chCut, outW, outH, placement);
        dw = cwCut * at.s;
        dh = chCut * at.s;
      }
      // Exports that need more pixels than the cut-out has take them from the photo.
      const sharp = !maxDim && fullSizeCutout(srcBmp, cutBmp, dw * devScale);
      const gain = lightFor(doc, getBlob(item.cutoutBlobId), cutBmp);
      let own = sharp; // a canvas of our own, which can be changed
      if (gain > 1 && !own) {
        own = makeCanvas(cwCut, chCut);
        own.getContext('2d').drawImage(cutBmp.src, 0, 0, cwCut, chCut);
      }
      if (own) applyLight(own, gain);
      const subject = own || cutBmp.src;
      const drawFn = () => {
        if (box) {
          const k = sharp ? sharp.width / cwCut : 1;
          ctx.drawImage(subject, box.x * k, box.y * k, box.w * k, box.h * k, 0, 0, outW, outH);
        } else ctx.drawImage(subject, at.x, at.y, dw, dh);
      };
      if (rot) {
        // About the subject's centre, which a flip moves to the other side.
        const cx = flipH ? outW - at.cx : at.cx;
        ctx.translate(cx, at.cy);
        ctx.rotate((rot * Math.PI) / 180);
        ctx.translate(-cx, -at.cy);
      }
      if (flipH) {
        ctx.translate(outW, 0);
        ctx.scale(-1, 1);
      }
      drawFn();
      if (own) releaseCanvas(own);
    } else {
      // No cutout: show the source photo fitted into the canvas
      ctx.save();
      const inset = clamp(placement.insetPct ?? 4, 0, 45) / 100;
      ctx.translate(outW * inset, outH * inset);
      const [w, h] = [outW * (1 - 2 * inset), outH * (1 - 2 * inset)];
      const gain = lightFor(doc, srcBlob, srcBmp);
      if (gain > 1) {
        const own = makeCanvas(w * devScale, h * devScale);
        const octx = own.getContext('2d');
        octx.imageSmoothingQuality = 'high';
        drawContain(octx, srcBmp, own.width, own.height);
        applyLight(own, gain);
        ctx.drawImage(own, 0, 0, w, h);
        releaseCanvas(own);
      } else drawContain(ctx, srcBmp, w, h);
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
  if (mime === 'image/jpeg') {
    // JPEG has no transparency: without this, see-through areas turn black.
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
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
