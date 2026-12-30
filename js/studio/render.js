/**
 * Draws a design. Positions and sizes are in document pixels; `scale` maps them
 * to the output. preload() fetches images, after which drawing is synchronous,
 * so dragging and video recording stay smooth.
 */
import { acquireImage, releaseCanvas } from '../imageproc.js';
import { applyLight, measureLight } from '../light.js';
import { clamp, uid } from '../util.js';
import { sdb } from './db.js';
import { alphaBox, blurCanvas, colorPass, copyCanvas, css, gaussian, makeCanvas, outlineCanvas, perspective, tint } from './fx.js';

const coarse = window.matchMedia('(pointer: coarse)').matches;
/** Longest side of stored photos: keeps phones within their canvas memory. */
export const MAX_SIDE = coarse ? 2048 : 3000;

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

export async function loadImage(id) {
  if (images.has(id)) {
    remember(id, images.get(id));
    return images.get(id);
  }
  if (!loading.has(id)) {
    loading.set(id, (async () => {
      const blob = await sdb.getBlob(id);
      if (!blob) throw new Error('An image of this design is missing');
      const canvas = await blobToCanvas(blob, 4096);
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

/* ----------------------------------------------------------------- text */
export const FONTS = {
  Inter: '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif',
  Arial: 'Arial, Helvetica, sans-serif',
  'Arial Black': '"Arial Black", "Arial Bold", Gadget, sans-serif',
  Impact: 'Impact, "Haettenschweiler", "Arial Narrow Bold", sans-serif',
  Verdana: 'Verdana, Geneva, sans-serif',
  'Trebuchet MS': '"Trebuchet MS", "Lucida Grande", sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  Didot: 'Didot, "Bodoni MT", "Playfair Display", Georgia, serif',
  'Courier New': '"Courier New", Courier, monospace',
  Script: '"Segoe Script", "Snell Roundhand", "Dancing Script", cursive',
};
const fontOf = (l, px) => `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${px}px ${FONTS[l.font] || `"${l.font}", sans-serif`}`;

const measure = makeCanvas(1, 1).getContext('2d');

/** Line breaks and box of a text layer, in document pixels. */
export function layoutText(l) {
  measure.font = fontOf(l, l.size);
  const spacing = (l.spacing || 0) * l.size;
  const width = (s) => measure.measureText(s).width + spacing * Math.max(0, [...s].length - 1);
  const lines = [];
  for (const raw of String(l.text || ' ').split('\n')) {
    if (!l.wrapW) {
      lines.push(raw);
      continue;
    }
    let cur = '';
    for (const word of raw.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && width(next) > l.wrapW) {
        lines.push(cur);
        cur = word;
      } else cur = next;
    }
    lines.push(cur);
  }
  const widths = lines.map(width);
  const lh = l.size * (l.lineHeight || 1.15);
  const textW = Math.max(l.wrapW || 0, 1, ...widths);
  const pad = l.box?.on ? l.box.pad * l.size : 0;
  let w = textW;
  let h = lh * lines.length;
  let arc = null;
  if (l.curve) {
    // Bend a single line around a circle; the sign picks which way.
    const total = widths.reduce((a, b) => a + b, 0) || 1;
    const angle = (Math.abs(l.curve) / 100) * Math.PI * 1.9;
    const r = total / angle;
    arc = { r, angle, total };
    w = angle >= Math.PI ? 2 * (r + l.size) : 2 * (r + l.size / 2) * Math.sin(angle / 2) + l.size;
    h = r * (1 - Math.cos(Math.min(Math.PI, angle / 2))) + l.size * 1.5;
  }
  return { lines, widths, lh, textW, pad, spacing, arc, w: w + pad * 2, h: h + pad * 2 };
}

function drawText(ctx, l) {
  const t = layoutText(l);
  const { w, h, pad } = t;
  const xOf = (i) => (l.align === 'left' ? -t.textW / 2 : l.align === 'right' ? t.textW / 2 - t.widths[i] : -t.widths[i] / 2);
  const yOf = (i) => (i - (t.lines.length - 1) / 2) * t.lh;
  if (l.box?.on) {
    ctx.fillStyle = l.box.color;
    const r = (l.box.radius / 100) * (t.lh / 2 + pad);
    if (l.box.perLine && !t.arc) {
      t.lines.forEach((line, i) => {
        if (!line.trim()) return;
        ctx.beginPath();
        ctx.roundRect(xOf(i) - pad, yOf(i) - t.lh / 2 - pad * 0.4, t.widths[i] + pad * 2, t.lh + pad * 0.8, r);
        ctx.fill();
      });
    } else {
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, r);
      ctx.fill();
    }
    if (l.box.knockout) ctx.globalCompositeOperation = 'destination-out';
  }
  ctx.font = fontOf(l, l.size);
  ctx.fillStyle = l.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const each = (line, fn) => {
    let x = 0;
    for (const ch of line) {
      const cw = ctx.measureText(ch).width;
      fn(ch, x, cw);
      x += cw + t.spacing;
    }
  };
  if (t.arc) {
    const { r, total } = t.arc;
    const up = l.curve > 0;
    const cy = up ? -h / 2 + pad + l.size * 0.75 + r : h / 2 - pad - l.size * 0.75 - r;
    each(t.lines.join(' '), (ch, x, cw) => {
      const a = (x + cw / 2 - total / 2) / r;
      ctx.save();
      ctx.translate(Math.sin(a) * r, up ? cy - Math.cos(a) * r : cy + Math.cos(a) * r);
      ctx.rotate(up ? a : -a);
      ctx.fillText(ch, -cw / 2, 0);
      ctx.restore();
    });
  } else {
    t.lines.forEach((line, i) => {
      if (!t.spacing) ctx.fillText(line, xOf(i), yOf(i));
      else each(line, (ch, x) => ctx.fillText(ch, xOf(i) + x, yOf(i)));
    });
  }
  ctx.globalCompositeOperation = 'source-over';
}

/* --------------------------------------------------------------- shapes */
export const SHAPES = ['rect', 'ellipse', 'triangle', 'star', 'badge', 'heart', 'line', 'arrow', 'bubble'];

function shapePath(l, w, h) {
  const p = new Path2D();
  const x = -w / 2;
  const y = -h / 2;
  const poly = (pts) => {
    pts.forEach(([a, b], i) => (i ? p.lineTo(a, b) : p.moveTo(a, b)));
    p.closePath();
  };
  const spikes = (n, inner) =>
    poly(Array.from({ length: n * 2 }, (_, i) => {
      const a = (Math.PI / n) * i - Math.PI / 2;
      const r = i % 2 ? inner : 1;
      return [(Math.cos(a) * r * w) / 2, (Math.sin(a) * r * h) / 2];
    }));
  switch (l.shape) {
    case 'ellipse': p.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'triangle': poly([[0, y], [w / 2, h / 2], [x, h / 2]]); break;
    case 'star': spikes(5, 0.45); break;
    case 'badge': spikes(18, 0.86); break;
    case 'heart':
      p.moveTo(0, h / 2);
      p.bezierCurveTo(x * 1.5, 0, x * 0.9, y * 1.35, 0, y * 0.45);
      p.bezierCurveTo(-x * 0.9, y * 1.35, -x * 1.5, 0, 0, h / 2);
      p.closePath();
      break;
    case 'arrow': {
      const head = Math.min(w * 0.45, h);
      poly([[x, -h / 6], [w / 2 - head, -h / 6], [w / 2 - head, y], [w / 2, 0], [w / 2 - head, h / 2], [w / 2 - head, h / 6], [x, h / 6]]);
      break;
    }
    case 'bubble': {
      const b = h * 0.8;
      p.roundRect(x, y, w, b, Math.min(w, b) * 0.22);
      p.moveTo(x + w * 0.2, y + b - 1);
      p.lineTo(x + w * 0.18, h / 2);
      p.lineTo(x + w * 0.42, y + b - 1);
      p.closePath();
      break;
    }
    default: p.roundRect(x, y, w, h, l.shape === 'line' ? h / 2 : ((l.radius || 0) / 100) * (Math.min(w, h) / 2));
  }
  return p;
}

function drawShape(ctx, l) {
  const inset = l.strokeW || 0;
  const path = shapePath(l, Math.max(1, l.w - inset), Math.max(1, l.h - inset));
  if (l.fillOn !== false) {
    ctx.fillStyle = l.fill;
    ctx.fill(path);
  }
  if (inset) {
    ctx.strokeStyle = l.stroke;
    ctx.lineWidth = inset;
    ctx.lineJoin = 'round';
    ctx.stroke(path);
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

  const short = Math.min(l.w, l.h);
  const outline = f.outline?.on ? (f.outline.width / 100) * short * 0.12 * scale : 0;
  const outBlur = f.outline?.on ? ((f.outline.blur || 0) / 100) * short * 0.08 * scale : 0;
  const radius = f.blur?.amount ? (f.blur.amount / 100) * short * 0.08 * scale : 0;
  const pad = Math.ceil(outline + outBlur * 2.5 + radius * 2.2 + 2);
  const w = l.w * scale;
  const h = l.h * scale;
  let canvas = makeCanvas(w + pad * 2, h + pad * 2);
  let ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(l.flipH ? -1 : 1, l.flipV ? -1 : 1);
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
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (f.adjust?.light) applyLight(canvas, lightFor(l));
  colorPass(canvas, f.adjust, f.filter, f.gain);
  if (radius) blurCanvas(canvas, f.blur.type, radius, f.blur.angle);
  if (f.persp?.h || f.persp?.v) {
    const tilted = perspective(canvas, f.persp.h || 0, f.persp.v || 0);
    releaseCanvas(canvas);
    canvas = tilted;
  }
  if (outline) {
    const o = outlineCanvas(canvas, outline, f.outline.color, outBlur);
    o.getContext('2d').drawImage(canvas, 0, 0);
    releaseCanvas(canvas);
    canvas = o;
  }
  const entry = { key, canvas, pad };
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

/** Distance in pixels from the layer's lower edge up to its lowest visible pixel. */
function footGap(bmp) {
  if (bmp.gap === undefined) {
    const b = alphaBox(bmp.canvas);
    bmp.gap = b ? Math.max(0, (1 - b.y - b.h) * bmp.canvas.height - bmp.pad) : 0;
  }
  return bmp.gap;
}

/* --------------------------------------------------------------- shadows */
const DIRS = { back: [0.35, 1], front: [-0.35, -1], left: [-1, 0.3], right: [1, 0.3] };

function layerShadow(l, bmp, scale, quality) {
  const s = l.fx.shadow;
  const key = JSON.stringify([bmp.key, s, quality]);
  const hit = shadows.get(l.id);
  if (hit?.key === key) return hit;
  const w = l.w * scale;
  const h = l.h * scale;
  const long = Math.max(w, h);
  const q = Math.min(1, quality / long);
  const margin = long * 0.8 * q;
  const W = w * q;
  const H = h * q;
  const canvas = makeCanvas(W + margin * 2, H + margin * 2);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const ink = tint(copyCanvas(bmp.canvas, bmp.canvas.width * q, bmp.canvas.height * q), s.color || '#000000');
  const p = bmp.pad * q;
  const size = long * q;
  const F = H - footGap(bmp) * q; // where the subject touches the ground
  const foot = margin + F;
  const k = (s.intensity ?? 45) / 100;
  const spread = (s.spread ?? 35) / 100;
  const soft = 1 - (s.hardness ?? 20) / 100;
  const [kx, ky] = DIRS[s.dir] || DIRS.right;

  if (s.type === 'drop') {
    ctx.globalAlpha = k;
    ctx.drawImage(ink, margin - p + ((s.dx || 0) / 100) * size * 0.5, margin - p + ((s.dy || 0) / 100) * size * 0.5);
    // Without this, wide blurs apply the intensity twice. Saved designs were made with that look, so only shadows from Batch are exact.
    if (s.exact) ctx.globalAlpha = 1;
    gaussian(canvas, ((s.blur ?? 20) / 100) * size * 0.1);
  } else if (s.type === 'floating') {
    // Hovering product: a soft pool on the ground below it.
    const y = foot + size * (0.05 + spread * 0.18);
    ctx.fillStyle = s.color || '#000000';
    ctx.globalAlpha = k;
    ctx.beginPath();
    ctx.ellipse(margin + W / 2, y, W * (0.42 - spread * 0.08), Math.max(2, size * 0.028), 0, 0, Math.PI * 2);
    ctx.fill();
    gaussian(canvas, size * (0.012 + soft * 0.03));
  } else if (s.flat) {
    // Lying flat, seen from above: the shadow peeks out on one side.
    ctx.globalAlpha = k;
    const d = size * (0.015 + spread * 0.1);
    ctx.drawImage(ink, margin - p + kx * d, margin - p - ky * d * 0.8);
    gaussian(canvas, size * (0.002 + soft * 0.035));
  } else {
    // Standing: lay the silhouette on the floor, hinged at the feet.
    const len = 0.12 + spread * 0.75;
    const cast = (sx, sy, alpha) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.setTransform(1, 0, -sx, sy, margin - p + sx * F, foot - sy * F);
      ctx.drawImage(ink, 0, -p);
      ctx.restore();
    };
    cast(kx * len, ky * len * 0.75, k);
    const g = Math.abs(kx) > Math.abs(ky)
      ? ctx.createLinearGradient(margin + W / 2, 0, margin + W / 2 + Math.sign(kx) * (W / 2 + H * len), 0)
      : ctx.createLinearGradient(0, foot, 0, foot - ky * len * 0.75 * H);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, `rgba(0,0,0,${0.55 - soft * 0.5})`);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';
    gaussian(canvas, size * (0.0015 + soft * 0.03));
    // Contact shadow: without it, objects seem to float.
    const contact = makeCanvas(canvas.width, canvas.height);
    const c2 = contact.getContext('2d', { willReadFrequently: true });
    c2.globalAlpha = Math.min(1, k * 1.2);
    c2.setTransform(1, 0, 0, 0.05, margin - p, foot - F * 0.05 + size * 0.006);
    c2.drawImage(ink, 0, -p);
    gaussian(contact, size * (0.004 + soft * 0.006));
    ctx.drawImage(contact, 0, 0);
    releaseCanvas(contact);
  }
  releaseCanvas(ink);
  if (hit) releaseCanvas(hit.canvas);
  const entry = { key, canvas, margin: margin / q, q };
  shadows.set(l.id, entry);
  return entry;
}

/* ------------------------------------------------------------------ doc */
const BLEND = { normal: 'source-over', multiply: 'multiply', darken: 'darken', screen: 'screen', lighten: 'lighten' };

function drawReflection(ctx, l, bmp, scale) {
  const r = l.fx.reflection;
  const W = bmp.canvas.width;
  const full = l.h * scale;
  const h = Math.max(1, full - footGap(bmp));
  const H = Math.max(1, h * clamp((r.length ?? 45) / 100, 0.05, 1));
  const c = makeCanvas(W, H);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.save();
  x.scale(1, -1);
  x.drawImage(bmp.canvas, 0, -(h + bmp.pad));
  x.restore();
  x.globalCompositeOperation = 'destination-in';
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#000');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  gaussian(c, ((r.blur || 0) / 100) * h * 0.03);
  ctx.save();
  ctx.globalAlpha *= (r.opacity ?? 40) / 100;
  ctx.drawImage(c, -W / 2, h - full / 2 + ((r.gap || 0) / 100) * h * 0.2);
  ctx.restore();
  releaseCanvas(c);
}

export function drawLayer(ctx, l, scale, { quality = 420, docW = 0, docH = 0 } = {}) {
  const bmp = layerBitmap(l, scale);
  const f = l.fx || {};
  const w = l.w * scale;
  const h = l.h * scale;
  ctx.save();
  ctx.globalAlpha *= clamp((l.opacity ?? 100) / 100, 0, 1);
  ctx.translate(l.x * scale, l.y * scale);
  ctx.rotate(((l.rot || 0) * Math.PI) / 180);
  if (f.shadow?.type && f.shadow.type !== 'none') {
    const sh = layerShadow(l, bmp, scale, quality);
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(sh.canvas, -w / 2 - sh.margin, -h / 2 - sh.margin, sh.canvas.width / sh.q, sh.canvas.height / sh.q);
    ctx.restore();
  }
  if (f.reflection?.on) drawReflection(ctx, l, bmp, scale);
  ctx.globalCompositeOperation = BLEND[l.blend] || 'source-over';
  if (f.tile?.on) {
    const gap = 1 + (f.tile.gap ?? 20) / 100;
    const reach = Math.hypot(docW, docH) * scale;
    const nx = Math.min(40, Math.ceil(reach / (w * gap)));
    const ny = Math.min(40, Math.ceil(reach / (h * gap)));
    for (let j = -ny; j <= ny; j++) {
      const shift = f.tile.brick && j % 2 ? 0.5 : 0;
      for (let i = -nx; i <= nx; i++) ctx.drawImage(bmp.canvas, -bmp.canvas.width / 2 + (i + shift) * w * gap, -bmp.canvas.height / 2 + j * h * gap);
    }
  } else ctx.drawImage(bmp.canvas, -bmp.canvas.width / 2, -bmp.canvas.height / 2);
  ctx.restore();
}

const bgCache = { key: '', canvas: null };

export function drawBackground(ctx, doc, scale) {
  const bg = doc.bg;
  const W = doc.w * scale;
  const H = doc.h * scale;
  if (bg.type === 'color') {
    ctx.fillStyle = bg.color;
    ctx.fillRect(0, 0, W, H);
  } else if (bg.type === 'gradient') {
    const a = (((bg.angle ?? 180) - 90) * Math.PI) / 180;
    const r = (Math.abs(Math.cos(a)) * W + Math.abs(Math.sin(a)) * H) / 2;
    const g = bg.radial
      ? ctx.createRadialGradient(W / 2, H * 0.42, 0, W / 2, H * 0.42, Math.hypot(W, H) * 0.6)
      : ctx.createLinearGradient(W / 2 - Math.cos(a) * r, H / 2 - Math.sin(a) * r, W / 2 + Math.cos(a) * r, H / 2 + Math.sin(a) * r);
    g.addColorStop(0, bg.from);
    g.addColorStop(1, bg.to);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  } else if (bg.type === 'image') {
    const img = images.get(bg.blobId);
    if (!img) return;
    const key = JSON.stringify([bg, W, H]);
    if (bgCache.key !== key) {
      const c = makeCanvas(W, H);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      const s = Math.max(W / img.width, H / img.height) * ((bg.zoom ?? 100) / 100);
      const dw = img.width * s;
      const dh = img.height * s;
      x.drawImage(img, (W - dw) * ((bg.px ?? 50) / 100), (H - dh) * ((bg.py ?? 50) / 100), dw, dh);
      colorPass(c, bg.adjust, bg.filter);
      if (bg.blur) {
        // Blur an enlarged copy, or the edges would fade to transparent.
        const m = Math.ceil((bg.blur / 100) * Math.min(W, H) * 0.12);
        const big = makeCanvas(W + m * 2, H + m * 2);
        const b = big.getContext('2d', { willReadFrequently: true });
        b.drawImage(c, 0, 0, big.width, big.height);
        b.drawImage(c, m, m);
        blurCanvas(big, bg.blurType || 'gaussian', m / 2);
        x.clearRect(0, 0, c.width, c.height);
        x.drawImage(big, -m, -m);
        releaseCanvas(big);
      }
      if (bgCache.canvas) releaseCanvas(bgCache.canvas);
      Object.assign(bgCache, { key, canvas: c });
    }
    ctx.drawImage(bgCache.canvas, 0, 0);
  }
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
