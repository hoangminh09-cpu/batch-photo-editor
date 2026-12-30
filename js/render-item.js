/** Draws a batch photo with its look. */
import { dropShadow, fillBackground, layerShadow, matchGain, needsShadow, paintBackdrop, paintLayer, placeLayer } from './draw.js';
import { MAX_EXPORT_SIDE, acquireImage, applyAdjustInPlace, releaseCanvas } from './imageproc.js';
import { FONTS, drawShape, drawText } from './layers.js';
import { applyLight, measureLight } from './light.js';
import { OLD_SHADOW, addedLayers, editorBackground, isWhole, layOut, lookOf, wholeAdjusted } from './look.js';
import { copyCanvas, makeCanvas } from './studio/fx.js';
import { sdb } from './studio/db.js';
import { clamp } from './util.js';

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

const lightOf = new WeakMap(); // blob -> gain, so previews and exports of a photo always agree
/** How much "Improve lighting" brightens this photo. */
function lightFor(blob, bmp) {
  if (!lightOf.has(blob)) lightOf.set(blob, measureLight(bmp.src, bmp.width, bmp.height));
  return lightOf.get(blob);
}

const isPlainBackdrop = (bg) => bg.zoom === 100 && bg.px === 50 && bg.py === 50 && !bg.blur && !Object.values(bg.adjust).some(Boolean);

/** Without effects, the photo can be drawn in one go, together with its shadow. */
function isPlain({ fx, opacity, blend }) {
  const { light: _, ...sliders } = fx.adjust;
  return opacity === 100 && blend === 'normal' && !fx.gain && !fx.match && !Object.values(sliders).some(Boolean) && fx.filter.name === 'none' && !fx.blur.amount
    && !fx.outline.on && !fx.persp.h && !fx.persp.v && !fx.reflection.on && !fx.tile.on && ['none', 'drop'].includes(fx.shadow.type);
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
  const { doc } = item;
  const srcBlob = getBlob(item.sourceBlobId);
  if (!srcBlob) throw new Error('Source image blob missing');
  const photo = await load(srcBlob, side);
  const original = doc.background?.type === 'original';
  /** A preview leaves out a picture that cannot be read. An export without it would be wrong, so that one fails. */
  const loadPart = async (id, max = side) => {
    try {
      const blob = getBlob(id);
      if (!blob) throw new Error('An image of this photo is missing');
      return await load(blob, max);
    } catch (e) {
      if (!maxDim) throw e;
      return null;
    }
  };
  // A "Product only" picture magnifies the cut-out, so it needs every pixel.
  const cut = !isWhole(doc) && item.cutoutBlobId ? await loadPart(item.cutoutBlobId, doc.outputSize?.type === 'subjectBox' ? 0 : side) : null;
  const { w: outW, h: outH, layer, box } = layOut(item, photo, cut);

  let scale = upscale;
  if (maxDim) scale = Math.min(scale, maxDim / Math.max(outW, outH));
  scale *= Math.min(1, MAX_EXPORT_SIDE / Math.max(outW * scale, outH * scale));
  const cw = Math.max(1, Math.round(outW * scale));
  const ch = Math.max(1, Math.round(outH * scale));
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d');
  const devScale = cw / outW; // includes upscale and preview scaling

  if (!original) await drawBackground(ctx, editorBackground(doc.background), cw, ch, loadPart);

  const quality = !maxDim ? 900 : maxDim <= 480 ? 200 : 420;
  const own = { srcId: item.sourceBlobId, maskId: item.cutoutBlobId, photo };
  if (doc.layers?.some((o) => o.own === 'cut') && item.cutoutBlobId) own.cut = cut || (await loadPart(item.cutoutBlobId));
  const added = addedLayers(item, outW, outH, own).filter((o) => !o.hidden);
  const bitmaps = new Map();
  for (const id of added.flatMap((o) => [o.blobId, o.srcId, o.maskId])) {
    if (!id || bitmaps.has(id)) continue;
    const image = await loadPart(id);
    if (image) bitmaps.set(id, image);
  }
  await loadFonts(added);
  const drawAdded = (layers) => {
    for (const o of layers) {
      if (o.design) drawDesignLayer(ctx, o, devScale, bitmaps, { quality, docW: outW, docH: outH });
      else {
        ctx.save();
        ctx.scale(devScale, devScale);
        drawOverlayLayer(ctx, o, outW, outH, getBlob, bitmaps);
        ctx.restore();
      }
    }
  };

  const l = { ...layer, flipV: !!doc.photo?.flipV, fx: lookOf(item, layer), opacity: doc.opacity ?? 100, blend: doc.blend || 'normal' };
  if (!cut && !doc.photo?.shadow) l.fx.shadow.type = 'none'; // a whole photo is a scene of its own
  if (l.fx.match && !original) l.fx.gain = matchGain(canvas);
  drawAdded(added.filter((o) => o.below));
  if (!doc.photo?.hidden) {
    drawPhoto(ctx, l, { photo, cut, box, crop: !!doc.photo?.crop, gain: l.fx.adjust.light ? lightFor(cut ? getBlob(item.cutoutBlobId) : srcBlob, cut || photo) : 1 }, devScale, {
      outW, outH, full: !maxDim, quality, oldShadow: cut && !doc.fx?.shadow ? doc.shadow : null,
    });
  }
  drawAdded(added.filter((o) => !o.below));

  return wholeAdjusted(doc) ? adjustWhole(canvas, doc.adjust, devScale) : canvas;
}

async function drawBackground(ctx, bg, W, H, load) {
  if (bg.type !== 'image') {
    fillBackground(ctx, bg, W, H);
    return;
  }
  const img = await load(bg.blobId);
  if (!img) return;
  if (isPlainBackdrop(bg)) {
    const s = Math.max(W / img.width, H / img.height);
    ctx.drawImage(img.src, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
    return;
  }
  const c = paintBackdrop(bg, W, H, img);
  ctx.drawImage(c, 0, 0);
  releaseCanvas(c);
}

const fonts = new Map(); // name -> being loaded
/** Loads fonts that were added in the photo editor. A font that is gone since then is replaced by the usual one. */
async function loadFonts(layers) {
  const names = new Set(layers.filter((o) => o.design && o.type === 'text' && !FONTS[o.font]).map((o) => o.font));
  await Promise.all([...names].map((name) => {
    if (!fonts.has(name)) {
      fonts.set(name, (async () => {
        const font = (await sdb.get('brand', 'main'))?.fonts.find((f) => f.name === name);
        if (font) document.fonts.add(await new FontFace(name, await (await sdb.getBlob(font.blobId)).arrayBuffer()).load());
      })().catch(() => fonts.delete(name)));
    }
    return fonts.get(name);
  }));
}

/** Draws a layer that was made in the photo editor, as drawLayer() does there. */
function drawDesignLayer(ctx, l, scale, bitmaps, { quality, docW, docH }) {
  let picture = null;
  if (l.type === 'photo') {
    const src = bitmaps.get(l.srcId);
    if (!src) return;
    const mask = l.maskId && bitmaps.get(l.maskId);
    picture = src.src;
    if (mask || l.fx.adjust?.light) {
      picture = copyCanvas(src.src, src.src.naturalWidth || src.src.width, src.src.naturalHeight || src.src.height); // can be smaller than the photo
      if (mask) {
        const x = picture.getContext('2d');
        x.globalCompositeOperation = 'destination-in';
        x.drawImage(mask.src, 0, 0, picture.width, picture.height);
      }
    }
  }
  const light = picture && l.fx.adjust?.light ? measureLight(picture, picture.width, picture.height) : 1;
  const bmp = paintLayer(l, scale, (x, w, h) => {
    if (picture) {
      const c = l.crop || { x: 0, y: 0, w: 1, h: 1 };
      const [W, H] = [picture.naturalWidth || picture.width, picture.naturalHeight || picture.height];
      x.drawImage(picture, c.x * W, c.y * H, c.w * W, c.h * H, -w / 2, -h / 2, w, h);
      return;
    }
    x.scale(scale, scale);
    if (l.type === 'text') drawText(x, l);
    else drawShape(x, l);
  }, light);
  const shadow = needsShadow(l) ? layerShadow(l, bmp, scale, quality) : null;
  placeLayer(ctx, l, scale, bmp, { shadow, docW, docH });
  releaseCanvas(bmp.canvas);
  if (shadow) releaseCanvas(shadow.canvas);
  if (picture instanceof HTMLCanvasElement && picture !== bitmaps.get(l.srcId).src) releaseCanvas(picture);
}

/** pic: { photo, cut, box, crop, gain }; box is the part of the cut-out or photo that the layer covers. crop: nothing outside it shows. */
function drawPhoto(ctx, l, { photo, cut, box, crop, gain }, scale, { outW, outH, full, quality, oldShadow }) {
  let image = cut || photo;
  const kx = l.w / box.w;
  const ky = l.h / box.h;
  let own = null; // a canvas of our own, which can be changed
  // Exports that need more pixels than the cut-out has take them from the photo.
  if (full && cut) own = fullSizeCutout(photo, cut, cut.width * kx * scale);
  const plain = isPlain(l) && !crop && !l.flipV;
  if (plain && gain > 1) {
    if (!own) {
      const s = cut ? 1 : Math.min(1, kx * scale);
      own = makeCanvas(image.width * s, image.height * s);
      const x = own.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(image.src, 0, 0, own.width, own.height);
    }
    applyLight(own, gain);
  }
  const { width, height } = image;
  image = own || image.src;
  /** Draws all of it around the middle of the layer: soft edges can reach a little outside the box. */
  const paint = (x, s) => {
    if (crop) {
      x.beginPath();
      x.rect((-l.w / 2) * s, (-l.h / 2) * s, l.w * s, l.h * s);
      x.clip();
    }
    x.drawImage(image, -(box.x + box.w / 2) * kx * s, -(box.y + box.h / 2) * ky * s, width * kx * s, height * ky * s);
  };

  if (plain) {
    ctx.save();
    ctx.translate(l.x * scale, l.y * scale);
    ctx.rotate((l.rot * Math.PI) / 180);
    if (oldShadow?.type in OLD_SHADOW) {
      const k = OLD_SHADOW[oldShadow.type] * scale;
      ctx.shadowColor = `rgba(0,0,0,${clamp((oldShadow.intensity ?? 35) / 100, 0, 1)})`;
      ctx.shadowBlur = (oldShadow.blur ?? 18) * k;
      ctx.shadowOffsetX = (oldShadow.dx ?? 0) * k;
      ctx.shadowOffsetY = (oldShadow.dy ?? 12) * k;
    } else if (l.fx.shadow.type === 'drop') dropShadow(ctx, l, scale);
    if (l.flipH) ctx.scale(-1, 1);
    paint(ctx, scale);
    ctx.restore();
  } else {
    const bmp = paintLayer(l, scale, (x) => paint(x, scale), gain);
    const shadow = needsShadow(l) ? layerShadow(l, bmp, scale, quality) : null;
    placeLayer(ctx, l, scale, bmp, { shadow, docW: outW, docH: outH });
    releaseCanvas(bmp.canvas);
    if (shadow) releaseCanvas(shadow.canvas);
  }
  if (own) releaseCanvas(own);
}

/** Older settings that change the finished picture. */
function adjustWhole(canvas, adjust, scale) {
  const blur = Math.max(0, adjust.blur || 0) * scale;
  if (!canvasFilterWorks()) {
    applyAdjustInPlace(canvas, adjust, blur);
    return canvas;
  }
  const out = makeCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  const [b, c, s] = ['brightness', 'contrast', 'saturation'].map((k) => 1 + (adjust[k] || 0) / 100);
  ctx.filter = `brightness(${b}) contrast(${c}) saturate(${s})${blur ? ` blur(${blur}px)` : ''}`;
  ctx.drawImage(canvas, 0, 0);
  releaseCanvas(canvas);
  return out;
}
