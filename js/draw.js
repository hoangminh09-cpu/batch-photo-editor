/** Draws layers and backgrounds with their effects, for Batch and for the photo editor. */
import { releaseCanvas } from './imageproc.js';
import { applyLight } from './light.js';
import { alphaBox, blurCanvas, colorPass, copyCanvas, css, gaussian, makeCanvas, meanColor, outlineCanvas, perspective, tint } from './studio/fx.js';
import { clamp } from './util.js';

/**
 * Rasterises one layer with its own effects. paint(ctx, w, h) draws the picture itself around 0, 0.
 * light: how much "Improve lighting" brightens it.
 */
export function paintLayer(l, scale, paint, light = 1) {
  const f = l.fx || {};
  const short = Math.min(l.w, l.h);
  const outline = f.outline?.on ? (f.outline.width / 100) * short * 0.12 * scale : 0;
  const outBlur = f.outline?.on ? ((f.outline.blur || 0) / 100) * short * 0.08 * scale : 0;
  const radius = f.blur?.amount ? (f.blur.amount / 100) * short * 0.08 * scale : 0;
  const pad = Math.ceil(outline + outBlur * 2.5 + radius * 2.2 + 2);
  const w = l.w * scale;
  const h = l.h * scale;
  let canvas = makeCanvas(w + pad * 2, h + pad * 2);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(l.flipH ? -1 : 1, l.flipV ? -1 : 1);
  paint(ctx, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  applyLight(canvas, light);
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
  return { canvas, pad };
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

/**
 * Shadows marked "exact" show the intensity they are set to. Older ones lose some of it when
 * they are wide; saved designs were made with that look and keep it.
 */
const isDrop = (l) => l.fx?.shadow?.type === 'drop' && !!l.fx.shadow.exact;

/** Whether layerShadow() has to draw this layer's shadow; placeLayer() leaves exact 2D ones to the browser. */
export const needsShadow = (l) => !!l.fx?.shadow?.type && l.fx.shadow.type !== 'none' && !isDrop(l);

/** Lets the browser draw an exact 2D shadow, which is far quicker than blurring it here. It turns with the layer. */
export function dropShadow(ctx, l, scale, away = 0) {
  const s = l.fx.shadow;
  const size = Math.max(l.w, l.h) * scale;
  const m = ctx.getTransform(); // shadows ignore it
  const dx = ((s.dx || 0) / 100) * size * 0.5;
  const dy = ((s.dy || 0) / 100) * size * 0.5;
  ctx.shadowColor = css(s.color || '#000000', (s.intensity ?? 45) / 100);
  ctx.shadowBlur = 2 * ((s.blur ?? 20) / 100) * size * 0.1 * Math.hypot(m.c, m.d);
  ctx.shadowOffsetX = m.a * dx + m.c * dy + away;
  ctx.shadowOffsetY = m.b * dx + m.d * dy;
}

/** Softens a shape of one colour. The browser does it, as the shadow of that shape: far quicker than gaussian(). */
function soften(shape, sigma, color, alpha = 1) {
  if (sigma < 0.3) return shape;
  const out = makeCanvas(shape.width, shape.height);
  const ctx = out.getContext('2d');
  const away = 2 * shape.width;
  ctx.shadowColor = css(color, alpha);
  ctx.shadowBlur = 2 * sigma;
  ctx.shadowOffsetX = away;
  ctx.drawImage(shape, -away, 0);
  releaseCanvas(shape);
  return out;
}

export function layerShadow(l, bmp, scale, quality) {
  const s = l.fx.shadow;
  const color = s.color || '#000000';
  /** Wide blurs of older shadows apply the intensity a second time. */
  const again = (sigma, intensity) => (!s.exact && sigma > 6 ? intensity : 1);
  const w = l.w * scale;
  const h = l.h * scale;
  const long = Math.max(w, h);
  const q = Math.min(1, quality / long);
  const margin = long * 0.8 * q;
  const W = w * q;
  const H = h * q;
  let canvas = makeCanvas(W + margin * 2, H + margin * 2);
  const ctx = canvas.getContext('2d');
  const small = copyCanvas(bmp.canvas, bmp.canvas.width * q, bmp.canvas.height * q);
  const ink = tint(small, color);
  releaseCanvas(small);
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
    const sigma = ((s.blur ?? 20) / 100) * size * 0.1;
    canvas = soften(canvas, sigma, color, again(sigma, k));
  } else if (s.type === 'floating') {
    // Hovering product: a soft pool on the ground below it.
    const y = foot + size * (0.05 + spread * 0.18);
    ctx.fillStyle = color;
    ctx.globalAlpha = k;
    ctx.beginPath();
    ctx.ellipse(margin + W / 2, y, W * (0.42 - spread * 0.08), Math.max(2, size * 0.028), 0, 0, Math.PI * 2);
    ctx.fill();
    const sigma = size * (0.012 + soft * 0.03);
    canvas = soften(canvas, sigma, color, again(sigma, k));
  } else if (s.flat) {
    // Lying flat, seen from above: the shadow peeks out on one side.
    ctx.globalAlpha = k;
    const d = size * (0.015 + spread * 0.1);
    ctx.drawImage(ink, margin - p + kx * d, margin - p - ky * d * 0.8);
    const sigma = size * (0.002 + soft * 0.035);
    canvas = soften(canvas, sigma, color, again(sigma, k));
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
    canvas = soften(canvas, size * (0.0015 + soft * 0.03), color);
    // Contact shadow: without it, objects seem to float.
    let contact = makeCanvas(canvas.width, canvas.height);
    const c2 = contact.getContext('2d');
    const dark = Math.min(1, k * 1.2);
    c2.globalAlpha = dark;
    c2.setTransform(1, 0, 0, 0.05, margin - p, foot - F * 0.05 + size * 0.006);
    c2.drawImage(ink, 0, -p);
    const sigma = size * (0.004 + soft * 0.006);
    contact = soften(contact, sigma, color, again(sigma, dark));
    canvas.getContext('2d').drawImage(contact, 0, 0);
    releaseCanvas(contact);
  }
  releaseCanvas(ink);
  return { canvas, margin: margin / q, q };
}

/* ---------------------------------------------------------------- layers */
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

/** Puts a painted layer in its place, with its shadow, reflection, blending and pattern. */
export function placeLayer(ctx, l, scale, bmp, { shadow = null, docW = 0, docH = 0 } = {}) {
  const f = l.fx || {};
  const w = l.w * scale;
  const h = l.h * scale;
  ctx.save();
  ctx.globalAlpha *= clamp((l.opacity ?? 100) / 100, 0, 1);
  ctx.translate(l.x * scale, l.y * scale);
  ctx.rotate(((l.rot || 0) * Math.PI) / 180);
  if (shadow) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(shadow.canvas, -w / 2 - shadow.margin, -h / 2 - shadow.margin, shadow.canvas.width / shadow.q, shadow.canvas.height / shadow.q);
    ctx.restore();
  } else if (isDrop(l)) {
    // Only the shadow: the layer itself is drawn far outside the canvas.
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    const away = 3 * (ctx.canvas.width + bmp.canvas.width + bmp.canvas.height);
    const m = ctx.getTransform();
    dropShadow(ctx, l, scale, away);
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e - away, m.f);
    ctx.drawImage(bmp.canvas, -bmp.canvas.width / 2, -bmp.canvas.height / 2);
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

/* ----------------------------------------------------------- backgrounds */
/** Colours and gradients. */
export function fillBackground(ctx, bg, W, H) {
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
  }
}

/** A picture that covers the canvas, as a new canvas. */
export function paintBackdrop(bg, W, H, img) {
  const c = makeCanvas(W, H);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  const s = Math.max(W / img.width, H / img.height) * ((bg.zoom ?? 100) / 100);
  const dw = img.width * s;
  const dh = img.height * s;
  x.drawImage(img.src || img, (W - dw) * ((bg.px ?? 50) / 100), (H - dh) * ((bg.py ?? 50) / 100), dw, dh);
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
  return c;
}

/** "Match background": the factors for red, green and blue that move a photo towards this background. */
export function matchGain(background) {
  const m = meanColor(background);
  if (!m) return null;
  const lum = Math.max(1, 0.213 * m[0] + 0.715 * m[1] + 0.072 * m[2]);
  const level = clamp((lum / 170) ** 0.35, 0.6, 1.12);
  return m.map((v) => +(level * (1 + (v / lum - 1) * 0.4)).toFixed(3));
}
