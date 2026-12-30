/**
 * The look of a photo in Batch: where it goes and which effects it has. Effects are the
 * same settings as those of a layer in the photo editor (defaultFx). A batch photo only
 * stores the ones that were changed, in doc.fx.
 *
 * Batches saved before December 2026 have shadows in doc.shadow, measured in pixels, and
 * colour changes for the whole picture in doc.adjust. They are drawn as they always were,
 * and a shadow is converted when someone changes it.
 */
import { CUTOUT_SIDE, placeSubject } from './imageproc.js';
import { hexToRgba, rgbaToHex } from './util.js';

export const defaultFx = () => ({
  adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, highlights: 0, shadows: 0, sharpen: 0 },
  filter: { name: 'none', amount: 100 },
  blur: { type: 'gaussian', amount: 0, angle: 0 },
  outline: { on: false, width: 30, color: '#ffffff', blur: 0 },
  shadow: { type: 'none', exact: true, intensity: 45, spread: 35, hardness: 20, dir: 'right', flat: false, dx: 6, dy: 10, blur: 20, color: '#000000' },
  reflection: { on: false, opacity: 40, length: 45, gap: 0, blur: 0 },
  persp: { h: 0, v: 0 },
  tile: { on: false, gap: 20, brick: false },
  gain: null,
});

/* ------------------------------------------------------------- placement */
function cutoutSize({ width, height }) {
  const s = Math.min(1, CUTOUT_SIDE / Math.max(width, height));
  return { width: Math.round(width * s), height: Math.round(height * s) };
}

/**
 * The size of an item's picture and where its photo goes in it, as a layer of the photo
 * editor: { w, h, layer: { x, y, w, h, rot, flipH }, box }. The layer covers the product;
 * box is that part of the cut-out, or of the photo if it is shown whole.
 * photo, cut: their sizes, or cut = null without a cut-out.
 */
export function layOut(item, photo = item.sourceDims, cut = item.cutoutBlobId ? cutoutSize(photo) : null) {
  const { doc } = item;
  const os = doc.outputSize || { type: 'original' };
  const place = doc.placement || { type: 'center', insetPct: 4, mode: 'fit' };
  const original = doc.background?.type === 'original';
  if (original) cut = null;
  const tight = os.type === 'subjectBox' && item.cutoutBox && cut; // the picture is just the product
  let [w, h] = [photo.width, photo.height];
  if (os.type === 'custom' && os.width > 0 && os.height > 0) [w, h] = [Math.round(os.width), Math.round(os.height)];
  // The box is measured on the cut-out, which can be smaller than the photo.
  else if (tight) [w, h] = [item.cutoutBox.w, item.cutoutBox.h].map((v) => Math.round((v * photo.width) / cut.width));

  if (!cut) {
    // The whole photo covers the picture, or stands inside the padding. It is not turned.
    const inset = original ? 0 : Math.min(45, Math.max(0, place.insetPct ?? 4)) / 100;
    const s = Math[original ? 'max' : 'min']((w * (1 - 2 * inset)) / photo.width, (h * (1 - 2 * inset)) / photo.height);
    return { w, h, box: { x: 0, y: 0, w: photo.width, h: photo.height }, layer: { x: w / 2, y: h / 2, w: photo.width * s, h: photo.height * s, rot: 0, flipH: false } };
  }

  const box = item.cutoutBox || { x: 0, y: 0, w: cut.width, h: cut.height };
  const turn = { rot: place.rotation || 0, flipH: !!place.flipH };
  if (tight) return { w, h, box, layer: { x: w / 2, y: h / 2, w, h, ...turn } };
  // "Original" keeps the photo's own framing, so there the whole photo is placed and turned.
  const at = place.type === 'original'
    ? placeSubject(null, cut.width, cut.height, w, h, { mode: place.mode, insetPct: 0 })
    : placeSubject(box, cut.width, cut.height, w, h, place);
  const dx = (at.x + (box.x + box.w / 2) * at.s - at.cx) * (turn.flipH ? -1 : 1);
  const dy = at.y + (box.y + box.h / 2) * at.s - at.cy;
  const a = (turn.rot * Math.PI) / 180;
  return {
    w, h, box,
    layer: {
      x: (turn.flipH ? w - at.cx : at.cx) + dx * Math.cos(a) - dy * Math.sin(a), y: at.cy + dx * Math.sin(a) + dy * Math.cos(a),
      w: box.w * at.s, h: box.h * at.s, ...turn,
    },
  };
}

/* --------------------------------------------------------------- effects */
/** How strongly the older shadow styles used their settings. */
export const OLD_SHADOW = { soft: 1, hard: 0.5, floating: 1.8 };

/** An older shadow, in pixels of the picture, as a 2D one: a share of the layer's longer side, turning with it. */
function convertShadow({ type = 'none', intensity = 35, blur = 18, dx = 0, dy = 12 } = {}, l) {
  if (type === 'none') return { type };
  const k = ((OLD_SHADOW[type] || 1) * 100) / Math.max(l.w, l.h);
  const a = (-l.rot * Math.PI) / 180;
  const round = (v) => Math.round(v * 10) / 10;
  return {
    type: 'drop', intensity, blur: round((blur * k) / 2 / 0.1),
    dx: round(((dx * Math.cos(a) - dy * Math.sin(a)) * k) / 0.5),
    dy: round(((dx * Math.sin(a) + dy * Math.cos(a)) * k) / 0.5),
  };
}

/** All effects of a batch photo, as in a layer's fx. layer: from layOut(). */
export function lookOf(item, layer = item.sourceDims ? layOut(item).layer : { w: 1512, h: 1512, rot: 0 }) {
  const { doc } = item;
  const fx = defaultFx();
  for (const [k, v] of Object.entries(doc.fx || {})) fx[k] = v && typeof v === 'object' ? { ...fx[k], ...v } : v;
  fx.adjust.light = !!(doc.fx?.adjust?.light ?? doc.adjust?.light);
  if (!doc.fx?.shadow) Object.assign(fx.shadow, convertShadow(doc.shadow, layer));
  return fx;
}

/** Changes one effect setting of a batch photo, such as ['shadow', 'type'] or ['match']. */
export function setLook(item, [part, key], value) {
  const { doc } = item;
  const now = lookOf(item);
  doc.fx ??= {};
  if (key === undefined) {
    doc.fx[part] = value;
    return;
  }
  doc.fx[part] = { ...now[part], [key]: value };
  if (part === 'shadow') delete doc.shadow;
  if (part === 'adjust' && doc.adjust) delete doc.adjust.light;
}

/** Puts one group of effects back: to how new photos start, or to nothing. */
export function resetLook(item, part, value = {}) {
  if (part === 'adjust') value = { light: lookOf(item).adjust.light }; // that switch is not one of the sliders
  item.doc.fx = { ...item.doc.fx, [part]: { ...value } };
  if (part === 'shadow') delete item.doc.shadow;
  if (part === 'adjust' && item.doc.adjust) delete item.doc.adjust.light;
}

/** Whether older settings change the colours or the blur of the whole picture. */
export const wholeAdjusted = (doc) => ['brightness', 'contrast', 'saturation', 'blur'].some((k) => doc.adjust?.[k]);

/* ------------------------------------------------------------ background */
/** A batch background as the photo editor writes it. */
export function editorBackground(bg = {}) {
  if (bg.type === 'color') return (bg.color?.[3] ?? 1) > 0 && bg.color ? { type: 'color', color: rgbaToHex(bg.color) } : { type: 'transparent' };
  if (bg.type === 'gradient') {
    return { type: 'gradient', from: rgbaToHex(bg.from || [255, 255, 255]), to: rgbaToHex(bg.to || [220, 220, 220]), angle: bg.angle ?? 180, radial: !!bg.radial };
  }
  if (bg.type === 'image') return { type: 'image', blobId: bg.blobId, zoom: bg.zoom ?? 100, px: bg.px ?? 50, py: bg.py ?? 50, blur: bg.blur || 0, adjust: { ...bg.adjust } };
  return { type: 'transparent' };
}

/** Changes one setting of a batch background, such as ['angle'] or ['adjust', 'warmth']. Colours come as hex. */
export function setBackground(doc, [key, sub], value) {
  const bg = { ...doc.background };
  if (key === 'color') bg.color = hexToRgba(value);
  else if (key === 'from' || key === 'to') bg[key] = hexToRgba(value).slice(0, 3);
  else if (sub) bg[key] = { ...bg[key], [sub]: value };
  else bg[key] = value;
  if (['color', 'from', 'to'].includes(key)) delete bg.presetId;
  doc.background = bg;
}
