/**
 * The look of a photo in Batch: where it goes and which effects it has. Effects are the
 * same settings as those of a layer in the photo editor (defaultFx). A batch photo only
 * stores the ones that were changed, in doc.fx.
 *
 * Batches saved before December 2026 have shadows in doc.shadow, measured in pixels, and
 * colour changes for the whole picture in doc.adjust. They are drawn as they always were,
 * and a shadow is converted when someone changes it.
 *
 * What only the photo editor can do is stored so that it fits other photos too ("Apply to all"):
 * doc.photo, all of it optional:
 *   x, y, s     where the photo was put by hand: its middle and its longer side, as shares of the picture
 *   stretch     how much wider than it really is
 *   crop        the part that shows, as shares of the product (or of the whole photo): { x, y, w, h }
 *   whole       shows the whole photo although there is a cut-out
 *   flipV, hidden, locked
 *   shadow      a whole photo gets its shadow as well
 * doc.layers: those with design: true are layers of the photo editor, see packLayer(). own: 'cut' or
 *   'whole' marks a second copy of the photo itself. Any layer with below: true is behind the photo.
 */
import { CUTOUT_SIDE, placeSubject } from './imageproc.js';
import { unpackLayer } from './layers.js';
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

/** Whether the photo is shown with its own background. */
export const isWhole = (doc) => doc.background?.type === 'original' || !!doc.photo?.whole;

/** The part of `box` that a crop leaves, and never more than the image has. */
function cropped(box, crop, W, H) {
  if (!crop) return box;
  const x = Math.min(W - 1, Math.max(0, box.x + crop.x * box.w));
  const y = Math.min(H - 1, Math.max(0, box.y + crop.y * box.h));
  return { x, y, w: Math.max(1, Math.min(W, box.x + (crop.x + crop.w) * box.w) - x), h: Math.max(1, Math.min(H, box.y + (crop.y + crop.h) * box.h) - y) };
}

/** Width and height of something with this shape whose longer side, compared to the picture's, is s. */
function sized(ratio, s, w, h) {
  const k = s / Math.max(ratio / w, 1 / h);
  return { w: ratio * k, h: k };
}

/**
 * The size of an item's picture and where its photo goes in it, as a layer of the photo
 * editor: { w, h, layer: { x, y, w, h, rot, flipH }, box }. The layer covers the product;
 * box is that part of the cut-out, or of the photo if it is shown whole.
 * photo, cut: their sizes, or cut = null without a cut-out.
 */
export function layOut(item, photo = item.sourceDims, cut = item.cutoutBlobId ? cutoutSize(photo) : null) {
  const { doc } = item;
  const at = layOutPlain(item, photo, cut);
  const p = doc.photo;
  if (!p?.s) return at;
  const turn = { rot: doc.placement?.rotation || 0, flipH: !!doc.placement?.flipH };
  return { ...at, layer: { x: p.x * at.w, y: p.y * at.h, ...sized((at.box.w / at.box.h) * (p.stretch || 1), p.s, at.w, at.h), ...turn } };
}

/** Where the settings in Batch put the photo. */
function layOutPlain(item, photo, cut) {
  const { doc } = item;
  const os = doc.outputSize || { type: 'original' };
  const place = doc.placement || { type: 'center', insetPct: 4, mode: 'fit' };
  const original = doc.background?.type === 'original';
  const crop = doc.photo?.crop;
  if (isWhole(doc)) cut = null;
  const box = cut ? cropped(item.cutoutBox || { x: 0, y: 0, w: cut.width, h: cut.height }, crop, cut.width, cut.height) : cropped({ x: 0, y: 0, w: photo.width, h: photo.height }, crop, photo.width, photo.height);
  const tight = os.type === 'subjectBox' && item.cutoutBox && cut; // the picture is just the product
  let [w, h] = [photo.width, photo.height];
  if (os.type === 'custom' && os.width > 0 && os.height > 0) [w, h] = [Math.round(os.width), Math.round(os.height)];
  // The box is measured on the cut-out, which can be smaller than the photo.
  else if (tight) [w, h] = [box.w, box.h].map((v) => Math.round((v * photo.width) / cut.width));

  if (!cut) {
    // The whole photo covers the picture, or stands inside the padding. It is not turned.
    const inset = original ? 0 : Math.min(45, Math.max(0, place.insetPct ?? 4)) / 100;
    const s = Math[original ? 'max' : 'min']((w * (1 - 2 * inset)) / box.w, (h * (1 - 2 * inset)) / box.h);
    return { w, h, box, layer: { x: w / 2, y: h / 2, w: box.w * s, h: box.h * s, rot: 0, flipH: false } };
  }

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

/** Puts a photo that was moved by hand back where the settings want it. */
export function unplace(doc) {
  if (!doc.photo) return;
  for (const k of ['x', 'y', 's', 'stretch']) delete doc.photo[k];
  if (!Object.keys(doc.photo).length) delete doc.photo;
}

/** Ends "whole": the photo shows its cut-out again, centred, as it was placed for its whole size. */
export function showCut(doc) {
  if (!doc.photo?.whole) return;
  delete doc.photo.whole;
  unplace(doc);
}

/** Whether it was moved by hand. */
export const isPlaced = (doc) => !!doc.photo?.s;

/**
 * The layers that were added to a batch photo, in the size of its picture. Those made in Batch
 * itself stay as they are. own: { srcId, maskId, photo, cut }, for copies of the photo; photo and cut are sizes.
 */
export function addedLayers(item, W, H, own) {
  return (item.doc.layers || []).map((o) => {
    if (!o.design) return o;
    const l = unpackLayer(o, W, H);
    if (!o.own) return l;
    const cut = o.own === 'cut' && own.cut;
    const size = cut || own.photo;
    const box = cropped((cut && item.cutoutBox) || { x: 0, y: 0, w: size.width, h: size.height }, o.crop, size.width, size.height);
    return Object.assign(l, sized((box.w / box.h) * (o.stretch || 1), o.s, W, H), {
      srcId: own.srcId, maskId: cut ? own.maskId : null,
      crop: { x: box.x / size.width, y: box.y / size.height, w: box.w / size.width, h: box.h / size.height },
    });
  });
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
  for (const [k, v] of Object.entries(doc.fx || {})) fx[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...fx[k], ...v } : v;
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
    if (part === 'match') delete doc.fx.gain; // as set in the photo editor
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

/** The opposite: a background of the photo editor as Batch stores it. */
export function batchBackground(bg) {
  if (bg.type === 'color') return { type: 'color', color: hexToRgba(bg.color) };
  if (bg.type === 'gradient') return { type: 'gradient', from: hexToRgba(bg.from).slice(0, 3), to: hexToRgba(bg.to).slice(0, 3), angle: bg.angle ?? 180, radial: !!bg.radial };
  if (bg.type === 'image') return { type: 'image', blobId: bg.blobId, zoom: bg.zoom ?? 100, px: bg.px ?? 50, py: bg.py ?? 50, blur: bg.blur || 0, adjust: { ...bg.adjust }, name: 'Background' };
  return { type: 'color', color: [0, 0, 0, 0] };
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
