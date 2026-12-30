/**
 * The photo editor on top of Batch: opens a batch photo as a design, and turns the design back
 * into the settings of that photo, so that Batch can still change, copy and export it.
 * What has a setting in Batch goes there; the rest is described in look.js.
 */
import { matchGain } from '../draw.js';
import { host } from '../host.js';
import { acquireImage, cutoutFromMask } from '../imageproc.js';
import { packLayer } from '../layers.js';
import { addedLayers, batchBackground, editorBackground, isWhole, layOut, lookOf, unplace, wholeAdjusted } from '../look.js';
import { VERSION_FIELDS, same } from '../merge.js';
import { deepClone, rgbaToHex } from '../util.js';
import { colorPass, makeCanvas } from './fx.js';
import { newDoc, photoLayer, shapeLayer, textLayer } from './model.js';
import { drawBackground, imageBlob, loadImage, preload } from './render.js';

/** The layer that is the batch photo itself. */
const PHOTO = 'photo';
const FULL = { x: 0, y: 0, w: 1, h: 1 };

/* -------------------------------------------------------- batch -> design */
/**
 * A batch photo as a design. Its images keep their ids from the batch; load them with prepare().
 * photo, cut: the sizes of both images; cut = null without a cut-out. z: how much larger the design is.
 */
export function toDesign(item, photo, cut, z = 1) {
  const d = item.doc;
  if (isWhole(d)) cut = null;
  const at = layOut(item, photo, cut);
  const doc = newDoc(item.name, at.w * z, at.h * z, editorBackground(d.background));
  const { x, y, w, h, rot, flipH } = at.layer;
  const size = cut || photo;
  const crop = { x: at.box.x / size.width, y: at.box.y / size.height, w: at.box.w / size.width, h: at.box.h / size.height };
  const { match, ...fx } = lookOf(item, at.layer);
  if (!cut && !d.photo?.shadow) fx.shadow.type = 'none'; // as in Batch
  const l = Object.assign(photoLayer(doc, item.sourceBlobId, photo.width, photo.height, item.name), {
    id: PHOTO, maskId: cut ? item.cutoutBlobId : null, crop: same(crop, FULL) ? null : crop,
    x: x * z, y: y * z, w: w * z, h: h * z, rot, flipH, flipV: !!d.photo?.flipV, hidden: !!d.photo?.hidden, locked: !!d.photo?.locked,
    opacity: d.opacity ?? 100, blend: d.blend || 'normal', fx,
  });
  const own = { srcId: item.sourceBlobId, maskId: item.cutoutBlobId, photo, cut };
  const added = addedLayers(item, doc.w, doc.h, own);
  const layer = (o) => Object.assign(o.design ? o : fromOverlay(doc, o), { id: o.id });
  doc.layers.push(...added.filter((o) => o.below).map(layer), l, ...added.filter((o) => !o.below).map(layer));
  for (const o of doc.layers) for (const k of ['design', 'below', 'own', 's', 'stretch']) delete o[k];
  if (wholeAdjusted(d)) spreadAdjust(doc, d.adjust, z);
  return { doc, match: match && d.background?.type !== 'original' };
}

/** A layer that was added in Batch, as one of the photo editor. */
function fromOverlay(doc, o) {
  const at = { x: o.x * doc.w, y: o.y * doc.h, rot: o.rot || 0, opacity: (o.opacity ?? 1) * 100 };
  if (o.type === 'text') {
    const t = textLayer(doc, { text: o.text, font: o.font, size: o.size * doc.h, color: o.color, bold: o.bold, italic: o.italic, align: o.align, spacing: o.letterSpacing || 0, lineHeight: o.lineHeight });
    // Batch anchors text at its aligned edge, the Studio at its centre.
    at.x += o.align === 'left' ? t.w / 2 : o.align === 'right' ? -t.w / 2 : 0;
    return Object.assign(t, at);
  }
  if (o.type === 'shape') {
    const s = { rectangle: 'rect' }[o.shape] || o.shape;
    const side = Math.min(o.w * doc.w, o.h * doc.h);
    return shapeLayer(doc, s, { ...at, fill: o.fill, w: s === 'star' ? side : o.w * doc.w, h: s === 'star' ? side : o.h * doc.h, radius: (o.radius || 0) * 200 });
  }
  const w = o.w * doc.w;
  const h = w / (o.aspect || 1);
  return { ...photoLayer(doc, o.blobId, w, h, 'Image'), ...at, w, h, sticker: true };
}

/** Older batches can change the whole picture. Here that is one layer each. */
function spreadAdjust(doc, settings, z) {
  const { blur = 0, light: _, ...adjust } = settings;
  const add = (a = {}) => ({ ...a, ...Object.fromEntries(Object.entries(adjust).map(([k, v]) => [k, Math.max(-100, Math.min(100, (a[k] || 0) + v))])) });
  for (const o of doc.layers) {
    o.fx.adjust = add(o.fx.adjust);
    if (blur) o.fx.blur.amount = Math.min(100, Math.round((blur * z * 100) / (Math.min(o.w, o.h) * 0.08))); // see paintLayer()
  }
  if (doc.bg.type === 'image') {
    doc.bg.adjust = add(doc.bg.adjust);
    if (blur) doc.bg.blur = Math.min(100, Math.round((blur * z * 200) / (Math.min(doc.w, doc.h) * 0.12))); // see paintBackdrop()
  }
  for (const k of ['color', 'from', 'to']) if (doc.bg[k]) doc.bg[k] = adjustColor(doc.bg[k], adjust);
}

function adjustColor(hex, adjust) {
  const c = makeCanvas(1, 1);
  const ctx = c.getContext('2d');
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, 1, 1);
  colorPass(c, adjust);
  return rgbaToHex(ctx.getImageData(0, 0, 1, 1).data);
}

const gainFor = (doc) => {
  const c = makeCanvas(64, 64);
  drawBackground(c.getContext('2d'), doc, 64 / Math.max(doc.w, doc.h));
  return matchGain(c);
};

/** What needs the images of the design: their sizes, and "Match background". */
export async function prepare({ doc, match }) {
  await preload(doc);
  if (match) doc.layers.find((l) => l.id === PHOTO).fx.gain = gainFor(doc);
  for (const l of doc.layers) {
    const img = l.type === 'photo' && (await loadImage(l.srcId).catch(() => null));
    if (img) Object.assign(l, { iw: img.width, ih: img.height });
  }
  return doc;
}

/* -------------------------------------------------------- design -> batch */
const near = (a, b, slack) => Math.abs(a - b) <= slack;
const turn = (a) => ((a % 360) + 360) % 360;

/** The part `c` of an image, as shares of the part `of`. */
const within = (c, of) => ({ x: (c.x - of.x) / of.w, y: (c.y - of.y) / of.h, w: c.w / of.w, h: c.h / of.h });
const isFull = (c, slack) => ['x', 'y', 'w', 'h'].every((k) => near(c[k], FULL[k], slack));

/** Shows another part of the photo without moving what stays visible. See also setCrop() in editor.js. */
function showPart(l, from, to) {
  const [fw, fh] = [l.w / from.w, l.h / from.h];
  const dx = (to.x + to.w / 2 - from.x - from.w / 2) * fw * (l.flipH ? -1 : 1);
  const dy = (to.y + to.h / 2 - from.y - from.h / 2) * fh * (l.flipV ? -1 : 1);
  const a = (l.rot * Math.PI) / 180;
  return { ...l, x: l.x + dx * Math.cos(a) - dy * Math.sin(a), y: l.y + dx * Math.sin(a) + dy * Math.cos(a), w: fw * to.w, h: fh * to.h };
}

/** The box of the cut-out, as shares of the photo. */
const boxOf = (item, cut) => (cut && item.cutoutBox
  ? { x: item.cutoutBox.x / cut.width, y: item.cutoutBox.y / cut.height, w: item.cutoutBox.w / cut.width, h: item.cutoutBox.h / cut.height }
  : FULL);

/** Place and size of a copy of the photo, so that they fit other photos too. */
function sizeOf(l, crop, photo, doc) {
  const natural = (crop.w * photo.width) / (crop.h * photo.height);
  const stretch = l.w / l.h / natural;
  return { s: Math.max(l.w / doc.w, l.h / doc.h), ...(near(stretch, 1, 0.002) ? {} : { stretch }) };
}

/**
 * The settings of a batch photo that was edited as a design.
 * item: the photo when it was opened; opened: its design then; now: the design now.
 * version: the images as they are now, if the photo or its cut-out changed (see makeVersion());
 * photo, cut: their sizes; grown: how much larger the photo is now.
 * matched: whether the photo's colours match the background as it is now.
 * image(id): the id in the batch for an image of the design.
 */
export function toSettings(item, opened, now, { version, photo, cut, grown = 1, matched, image }) {
  if (same(opened, now)) return deepClone(item.doc);
  const after = { ...item, ...version, doc: deepClone(item.doc) };
  const d = after.doc;
  const p = (d.photo = { ...d.photo });
  const was = opened.layers.find((l) => l.id === PHOTO);
  // If it was cut and pasted, the copy takes its place.
  let l = now.layers.find((o) => o.id === PHOTO) || now.layers.find((o) => o.type === 'photo' && o.srcId === was.srcId);
  if (l) delete p.hidden;
  if (!l || l.hidden) p.hidden = true; // deleted: it can be shown again from Layers
  const behind = opened.layers.slice(0, opened.layers.indexOf(was)).map((o) => o.id);
  const at = l ? now.layers.indexOf(l) : now.layers.filter((o) => behind.includes(o.id)).length;
  const slot = l?.id;
  l ||= was;

  // Settings that change the finished picture are part of its layers here. Once these change, they stay so.
  const baked = wholeAdjusted(d) && !(same(opened.bg, now.bg) && same(was.fx, l.fx) && same(opened.layers.filter((o) => o !== was), now.layers.filter((o) => o !== l)));
  if (baked) {
    const { light } = d.adjust;
    d.adjust = light === undefined ? undefined : { light };
    if (!d.adjust) delete d.adjust;
  }

  // Background
  const uncut = !l.maskId;
  if (baked || !same(opened.bg, now.bg) || (d.background?.type === 'original' && !uncut)) {
    d.background = batchBackground({ ...now.bg, ...(now.bg.blobId && { blobId: image(now.bg.blobId) }) });
  }
  delete p.whole;
  if (uncut && after.cutoutBlobId && d.background?.type !== 'original') p.whole = true;
  if (uncut) cut = null;

  // Effects
  const fx = { ...d.fx };
  for (const k of Object.keys(l.fx)) {
    if (k === 'gain' || (!(baked && ['adjust', 'blur'].includes(k)) && same(was.fx[k], l.fx[k]))) continue;
    fx[k] = deepClone(l.fx[k]);
    if (k === 'shadow') delete d.shadow;
    if (k === 'adjust' && d.adjust) delete d.adjust.light;
  }
  if (!uncut && !was.maskId) {
    // Batch leaves out the shadow of a whole photo, which is why there was none here.
    fx.shadow = deepClone(l.fx.shadow);
    delete d.shadow;
  }
  if (!same(was.fx.gain, l.fx.gain) || (l.fx.gain && fx.match && !matched)) {
    delete fx.gain;
    fx.match = !!l.fx.gain && matched;
    if (l.fx.gain && !matched) fx.gain = l.fx.gain;
  }
  if (Object.keys(fx).length) d.fx = fx;
  if (uncut) {
    delete p.shadow;
    if (l.fx.shadow.type !== 'none') p.shadow = true;
  }
  for (const [k, plain] of [['opacity', 100], ['blend', 'normal']]) if (l[k] !== (d[k] ?? plain)) d[k] = l[k];
  for (const k of ['flipV', 'locked']) {
    delete p[k];
    if (l[k]) p[k] = true;
  }

  // Which part shows
  const box = boxOf(after, cut);
  const crop = l.crop || FULL;
  const part = within(crop, box);
  delete p.crop;
  // A new cut-out is measured twice, a little differently.
  if (isFull(part, version ? 0.015 : 1e-6)) l = showPart(l, crop, box);
  else p.crop = part;
  const shown = p.crop ? crop : box;

  // Size
  const size = [now.w, now.h];
  const setSize = () => (d.outputSize = { type: 'custom', width: size[0], height: size[1] });
  if (now.w !== opened.w || now.h !== opened.h) setSize();
  else {
    // Pictures in the size of their photo grow with it; everything else has to stay.
    const { w, h } = layOut(after, photo, cut);
    if (![1, grown].some((k) => near(w, now.w * k, 1 + now.w * k * 0.003) && near(h, now.h * k, 1 + now.h * k * 0.003))) setSize();
  }

  // Place: a setting of Batch if one leads to it
  const placement = { ...d.placement };
  const places = [placement, { ...placement, rotation: l.rot, flipH: l.flipH }, { type: 'center', insetPct: 8, mode: 'fit', rotation: l.rot, flipH: l.flipH }];
  unplace(d);
  d.photo = p;
  for (const k of ['x', 'y', 's', 'stretch']) delete p[k];
  const fits = (settings) => {
    const { w, h, layer } = layOut({ ...after, doc: { ...d, placement: settings } }, photo, cut);
    const [kx, ky] = [now.w / w, now.h / h];
    const slack = Math.max(now.w, now.h) * 6e-4;
    return near(layer.x * kx, l.x, slack) && near(layer.y * ky, l.y, slack) && near(layer.w * kx, l.w, slack) && near(layer.h * ky, l.h, slack)
      && near(turn(layer.rot), turn(l.rot), 0.05) && layer.flipH === l.flipH;
  };
  const found = places.find(fits);
  if (found) {
    if (!same(found, placement)) d.placement = found;
  } else {
    d.placement = { ...placement, rotation: l.rot, flipH: l.flipH };
    Object.assign(p, { x: l.x / now.w, y: l.y / now.h }, sizeOf(l, shown, photo, now));
  }

  // The other layers
  const before = new Map(opened.layers.map((o) => [o.id, o]));
  const stored = new Map((item.doc.layers || []).map((o) => [o.id, o]));
  d.layers = now.layers.flatMap((o, i) => {
    if (o.id === slot) return [];
    const below = i < at;
    let c = stored.get(o.id);
    if (c && !baked && now.w === opened.w && now.h === opened.h && same(before.get(o.id), o)) c = deepClone(c);
    else {
      c = { ...packLayer(o, now.w, now.h), design: true };
      if (o.type === 'photo') Object.assign(c, copyOf(o) || { srcId: image(o.srcId), maskId: o.maskId && image(o.maskId) });
    }
    delete c.below;
    return [below ? { ...c, below } : c];
  });
  /** A second copy of the photo itself follows the photo on which it is used. */
  function copyOf(o) {
    if (image(o.srcId) !== after.sourceBlobId || (o.maskId && o.maskId !== after.cutoutBlobId)) return null;
    const whole = !o.maskId;
    const b = whole ? FULL : boxOf(after, cut);
    const c = o.crop || FULL;
    const part = within(c, b);
    return { srcId: null, maskId: null, own: whole ? 'whole' : 'cut', crop: isFull(part, 1e-6) ? null : part, ...sizeOf(o, c, photo, now) };
  }
  if (!Object.keys(p).length) delete d.photo;
  return d;
}

/* ------------------------------------------------------------------ visit */
const sizeOfBlob = async (blob) => {
  const img = await acquireImage(blob);
  img.release();
  return { width: img.width, height: img.height };
};

/** id of an image made here -> { from, how: 'retouch' | 'enhance' }, filled in by editor.js */
export const madeFrom = new Map();
let visit = null;

/** Opens photo `id` of the batch; resolves to its design. */
export async function openPhoto(id) {
  const item = deepClone(host.item(id));
  const cutBlob = item.cutoutBlobId && (await imageBlob(item.cutoutBlobId));
  if (!cutBlob) item.cutoutBlobId = null;
  const cut = cutBlob ? await sizeOfBlob(cutBlob) : null;
  const photo = await sizeOfBlob(await imageBlob(item.sourceBlobId));
  const doc = await prepare(toDesign(item, photo, cut));
  visit = { id, item, photo, cut, opened: deepClone(doc), ids: new Map(), version: null, key: '', step: null };
  return doc;
}

/** The photo's own images after they were changed here, stored in the batch. Null if they are as they were. */
async function makeVersion(l) {
  const { item, cut } = visit;
  const key = `${l?.srcId}:${l?.maskId}`;
  if (visit.key === key) return visit.version;
  const redone = l?.srcId && l.srcId !== item.sourceBlobId;
  const masked = l?.maskId && l.maskId !== item.cutoutBlobId;
  let version = null;
  if (redone || masked) {
    const blob = await imageBlob(l.srcId);
    const photo = redone ? await sizeOfBlob(blob) : visit.photo;
    version = { fields: Object.fromEntries(VERSION_FIELDS.map((k) => [k, item[k] ?? null])), photo, cut };
    const { fields } = version;
    if (redone) Object.assign(fields, { sourceBlobId: await stored(l.srcId), sourceDims: photo });
    const steps = [];
    for (let id = l.srcId; madeFrom.has(id) && id !== item.sourceBlobId; id = madeFrom.get(id).from) steps.push(madeFrom.get(id));
    const kept = !redone || steps.at(-1)?.from === item.sourceBlobId; // retouched or enhanced, not replaced
    const mask = masked ? await loadImage(l.maskId) : kept && item.cutoutBlobId && (await loadImage(item.cutoutBlobId));
    const res = mask && (await cutoutFromMask(blob, mask));
    if (res?.box) {
      Object.assign(fields, { cutoutBlobId: await host.addImage(res.blob), cutoutBox: res.box, cutoutOk: true, cutoutCoverage: res.coverage, ...(masked && { cutoutMethod: res.method }) });
      version.cut = await sizeOfBlob(res.blob);
    } else {
      Object.assign(fields, { cutoutBlobId: null, cutoutBox: null, cutoutOk: false, cutoutCoverage: 0, cutoutMethod: 'manual' });
      version.cut = null;
    }
    const had = item.enhance?.state === 'done';
    if (redone && kept && steps.length === 1 && steps[0].how === 'enhance') {
      version.enhance = { state: 'done', from: item.enhance?.from || Object.fromEntries(VERSION_FIELDS.map((k) => [k, item[k] ?? null])), cutoutBlobId: masked ? null : fields.cutoutBlobId };
    } else if (redone && (had || steps.some((s) => s.how === 'enhance'))) version.enhance = kept ? { state: 'done' } : null;
  }
  Object.assign(visit, { key, version });
  return version;
}

/** The id in the batch of an image that was made here. */
async function stored(id) {
  if (!id || id.startsWith('blob_')) return id;
  if (!visit.ids.has(id)) visit.ids.set(id, await host.addImage(await imageBlob(id)));
  return visit.ids.get(id);
}

/** Saves the design as the photo's settings. */
export async function savePhoto(design) {
  const now = deepClone(design); // it can go on changing meanwhile
  const { id, item, opened } = visit;
  const l = now.layers.find((o) => o.id === PHOTO);
  const version = await makeVersion(l);
  for (const i of [now.bg.blobId, ...now.layers.flatMap((o) => (o === l ? [] : [o.srcId, o.maskId]))]) await stored(i);
  const matched = !!l?.fx.gain && same(l.fx.gain, gainFor(now));
  const { name, ...rest } = now;
  const { name: _, ...then } = opened;
  const doc = toSettings(item, then, rest, {
    version: version?.fields, photo: version?.photo || visit.photo, cut: version ? version.cut : visit.cut,
    grown: version ? version.photo.width / visit.photo.width : 1, matched, image: (i) => visit.ids.get(i) || i,
  });
  const patch = { name, doc };
  // Taken back to how it was: also bring the old images back, if new ones were saved before.
  if (version || visit.changed) Object.assign(patch, version?.fields || Object.fromEntries(VERSION_FIELDS.map((k) => [k, item[k]])), { enhance: version?.enhance === undefined ? item.enhance || null : version.enhance });
  visit.changed ||= !!version;
  visit.step = host.save(id, patch, visit.step);
  if (!visit.step) throw Object.assign(new Error('This photo is no longer in the batch, so changes to it cannot be saved.'), { gone: true });
}

/** The user leaves this photo; everything is saved. */
export function leavePhoto() {
  if (visit?.step) host.left(visit.step);
  visit = null;
}
export const openId = () => visit?.id;
