/** The design editor: canvas interaction, history, saving and image operations. Panels are in panels.js. */
import { handoff } from '../handoff.js';
import { rubberPan } from '../rubber.js';
import { matchGain } from '../draw.js';
import { computeCutout, placeSubject, releaseCanvas } from '../imageproc.js';
import { clamp, debounce, deepClone, uid } from '../util.js';
import { haptic, isTouch, saveFiles, shareFiles, canShare } from '../platform.js';
import { sdb } from './db.js';
import { alphaBox, copyCanvas, dropCastShadow, gaussian, inpaint, isOpaque, makeCanvas } from './fx.js';
import { host } from '../host.js';
import { fitText, layoutText } from '../layers.js';
import { applyTemplate, mainSubject, photoLayer, resizeDoc, scaleLayer } from './model.js';
import {
  MAX_SIDE, blobToCanvas, canvasBlob, drawBackground, drawDoc, dropCaches, imageBlob, layerBitmap, loadImage, photoCanvas, preload, renderDoc, storeFile, storeImage, storeRetouched,
} from './render.js';
import { madeFrom } from './in-batch.js';
import { aiEnhance, cropTool, editCutout, retouch } from './tools.js';
import { $, busy, closeModal, esc, openModal, toast } from './ui.js';

export const ed = { doc: null, sel: null, zoom: 1, px: 0, py: 0, css: 1, listeners: [] };
const events = new EventTarget();
/** 'change': the design changed; 'select': another layer is selected; 'pick': by tapping the canvas. */
export const on = (name, fn) => events.addEventListener(name, fn);
const emit = (name) => events.dispatchEvent(new Event(name));

export const selected = () => ed.doc?.layers.find((l) => l.id === ed.sel) || null;
export const layerById = (id) => ed.doc?.layers.find((l) => l.id === id);

/* -------------------------------------------------------------- history */
let past = [];
let future = [];
let current = '';

/** Records the state after a finished change, and saves it. */
export function commit() {
  const next = JSON.stringify(ed.doc);
  if (next !== current) {
    past.push(current);
    if (past.length > 80) past.shift();
    future = [];
    current = next;
    save();
  }
  draw();
  emit('change');
}
export const canUndo = () => past.length > 0;
export const canRedo = () => future.length > 0;

function restore(from, to) {
  if (!from.length) return;
  to.push(current);
  current = from.pop();
  ed.doc = JSON.parse(current);
  if (!selected()) ed.sel = null;
  layoutStage();
  save();
  refresh();
  emit('change');
}
export const undo = () => restore(past, future);
export const redo = () => restore(future, past);

/* ------------------------------------------------------- open and save */
export async function openDoc(doc) {
  ed.doc = doc;
  ed.sel = mainSubject(doc)?.id || null;
  Object.assign(ed, { zoom: 1, px: 0, py: 0 });
  past = [];
  future = [];
  current = JSON.stringify(doc);
  dropCaches();
  layoutStage();
  await refresh();
  emit('change');
}

export async function closeDoc() {
  await flush();
  ed.doc = null;
  ed.sel = null;
  dropCaches();
}

let saveElsewhere = null;
/** On top of Batch, designs are not stored here: fn(doc) saves them. */
export const saveWith = (fn) => (saveElsewhere = fn);

async function persist() {
  const { doc } = ed;
  if (!doc) return;
  const state = $('saveState');
  state.textContent = 'Saving…';
  try {
    if (saveElsewhere) {
      await saveElsewhere(doc);
      if (!pending) state.textContent = 'Saved';
      return;
    }
    if (!ed.playing) paint();
    const f = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
    const c = copyCanvas(canvas, canvas.width * f, canvas.height * f);
    const thumb = c.toDataURL('image/webp', 0.8);
    releaseCanvas(c);
    await sdb.put('designs', { id: doc.id, name: doc.name, doc: deepClone(doc), thumb, updatedAt: new Date().toISOString() });
    state.textContent = 'Saved';
  } catch (e) {
    console.warn(e);
    state.textContent = 'Not saved';
    if (saveElsewhere) pending = true; // tried again with the next change, or on leaving
    toast(e?.gone ? e.message : saveElsewhere ? 'The last changes could not be saved. This device may be full.' : 'This design could not be saved on this device. Export it before leaving.', 'danger', 6000);
  }
}
const later = debounce(() => pending && flush(), 900);
let pending = false;
function save() {
  pending = true;
  $('saveState').textContent = 'Saving…';
  later();
}
let saving = Promise.resolve();
/** Saves now. One save at a time, so that an earlier one cannot finish last. */
export function flush() {
  if (pending) {
    pending = false;
    saving = saving.then(persist);
  }
  return saving;
}

/* --------------------------------------------------------------- stage */
const canvas = $('view');
const stage = $('stage');
const box = $('selBox');
let raf = 0;
let nextShape = null; // the size an edit is about to give the design

/** Runs an edit that shows on the design itself, see handoff.js. */
export const editing = (label, work) => busy(label, work, { over: () => handoff($('frame'), canvas, { label }) });

const pan = rubberPan(placeFrame);
function placeFrame() {
  $('frame').style.transform = `translate(${pan.x + ed.ox}px, ${pan.y + ed.oy}px)`;
}

export function layoutStage() {
  if (!ed.doc || !stage.clientWidth) return;
  const doc = nextShape || ed.doc;
  const narrow = innerWidth < 900;
  const m = narrow ? 20 : 48;
  const fitIn = (w, h) => Math.min((w - m * 2) / doc.w, (h - m * 2) / doc.h);
  let fit = fitIn(stage.clientWidth, stage.clientHeight);
  ed.ox = ed.oy = 0;
  if (narrow) {
    // Keep the zoom buttons off the photo and its handles: beside it or below it, whichever leaves it larger.
    const bar = 48;
    const handle = 14; // room for the rotate handle
    const beside = fitIn(stage.clientWidth - bar, stage.clientHeight - handle);
    const below = fitIn(stage.clientWidth, stage.clientHeight - bar);
    const side = beside >= below;
    fit = side ? beside : below;
    if (side) Object.assign(ed, { ox: -bar / 2, oy: -handle / 2 });
    else ed.oy = -bar / 2;
    stage.querySelector('.stage-tools').classList.toggle('side', side);
  } else stage.querySelector('.stage-tools').classList.remove('side');
  ed.css = Math.max(0.01, fit * ed.zoom);
  const w = doc.w * ed.css;
  const h = doc.h * ed.css;
  const mx = Math.max(0, (w - stage.clientWidth) / 2 + 80);
  const my = Math.max(0, (h - stage.clientHeight) / 2 + 80);
  ({ x: ed.px, y: ed.py } = pan.limit(ed.px, ed.py, mx, my));
  Object.assign($('frame').style, { width: `${w}px`, height: `${h}px` });
  placeFrame();
  const cap = isTouch ? 1000 : 1400;
  const scale = Math.min(ed.css * Math.min(2, devicePixelRatio || 1), cap / Math.max(doc.w, doc.h));
  const cw = Math.max(1, Math.round(doc.w * scale));
  const ch = Math.max(1, Math.round(doc.h * scale));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  $('zoomLabel').textContent = `${Math.round(ed.css * 100)}%`;
  draw();
}

export function draw() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(paint);
}

function paint() {
  if (!ed.doc || ed.playing) return;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawDoc(ctx, ed.doc, canvas.width / ed.doc.w);
  drawSelection();
}

/** Loads images the design needs, then draws. */
export async function refresh() {
  const { doc } = ed;
  if (!doc) return;
  dropCaches(doc.layers.map((l) => l.id));
  await preload(doc);
  if (ed.doc === doc) paint();
}

function drawSelection() {
  const l = selected();
  box.classList.toggle('hidden', !l || l.hidden);
  if (!l) return;
  const s = ed.css;
  Object.assign(box.style, { width: `${l.w * s}px`, height: `${l.h * s}px`, transform: `translate(${(l.x - l.w / 2) * s}px, ${(l.y - l.h / 2) * s}px) rotate(${l.rot}deg)` });
  box.dataset.type = l.type;
  box.classList.toggle('locked', !!l.locked);
}

export function select(id) {
  if (ed.sel === id) return;
  ed.sel = id;
  drawSelection();
  emit('select');
}

const toDoc = (e) => {
  const r = $('frame').getBoundingClientRect();
  return { x: (e.clientX - r.left) / ed.css, y: (e.clientY - r.top) / ed.css };
};
const local = (l, p) => {
  const a = (-l.rot * Math.PI) / 180;
  const dx = p.x - l.x;
  const dy = p.y - l.y;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
};

function hitTest(p) {
  const slack = 6 / ed.css;
  let through = null;
  for (const l of [...ed.doc.layers].reverse()) {
    if (l.hidden || l.locked) continue;
    const q = local(l, p);
    if (Math.abs(q.x) > l.w / 2 + slack || Math.abs(q.y) > l.h / 2 + slack) continue;
    if (l.type === 'text') return l;
    // Clicks on see-through parts reach the layer below.
    const b = layerBitmap(l, canvas.width / ed.doc.w);
    const k = canvas.width / ed.doc.w;
    const x = Math.round(b.canvas.width / 2 + q.x * k);
    const y = Math.round(b.canvas.height / 2 + q.y * k);
    if (b.canvas.getContext('2d').getImageData(clamp(x, 0, b.canvas.width - 1), clamp(y, 0, b.canvas.height - 1), 1, 1).data[3] > 12) return l;
    through ??= l;
  }
  return through;
}

function guides(xs, ys) {
  $('guides').innerHTML = [
    ...xs.map((x) => `<i class="gv" style="left:${x * ed.css}px"></i>`), ...ys.map((y) => `<i class="gh" style="top:${y * ed.css}px"></i>`),
  ].join('');
}

function snapMove(l) {
  const { doc } = ed;
  const near = 7 / ed.css;
  const turned = l.rot % 180 !== 0;
  const others = doc.layers.filter((o) => o !== l && !o.hidden);
  const shown = [[], []];
  [['x', 'w', doc.w], ['y', 'h', doc.h]].forEach(([axis, side, size], i) => {
    const half = l[side] / 2;
    const lines = [size / 2, ...others.map((o) => o[axis])].map((v) => [v, 0]);
    if (!turned) lines.push([0, -half], [size, half], [size / 2, -half], [size / 2, half]);
    let best = null;
    for (const [v, off] of lines) {
      const d = Math.abs(l[axis] + off - v);
      if (d < near && (!best || d < best.d)) best = { d, v, off };
    }
    if (best) {
      l[axis] = best.v - best.off;
      shown[i].push(best.v);
    }
  });
  guides(...shown);
}

function bindStage() {
  const pts = new Map();
  let g = null; // current gesture
  /** Holds the picture under the finger. For a pan it may then go past its limits. */
  const hold = (free) => {
    const past = pan.hold(free);
    ed.px += past.x;
    ed.py += past.y;
  };
  const two = () => {
    const [a, b] = [...pts.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x) };
  };
  const zoomTo = (z, cx, cy) => {
    const r = stage.getBoundingClientRect();
    const x = cx - r.left - r.width / 2 - ed.ox;
    const y = cy - r.top - r.height / 2 - ed.oy;
    const next = clamp(z, 0.3, 8);
    ed.px = x - ((x - ed.px) * next) / ed.zoom;
    ed.py = y - ((y - ed.py) * next) / ed.zoom;
    ed.zoom = next;
    layoutStage();
  };
  ed.zoomBy = (f) => {
    const r = stage.getBoundingClientRect();
    if (f) zoomTo(ed.zoom * f, r.left + r.width / 2 + ed.ox, r.top + r.height / 2 + ed.oy);
    else {
      Object.assign(ed, { zoom: 1, px: 0, py: 0 });
      layoutStage();
    }
  };

  stage.addEventListener('pointerdown', (e) => {
    if (!ed.doc || ed.playing || e.target.closest('.stage-tools') || e.button > 1) return;
    e.preventDefault();
    document.activeElement?.blur?.();
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) hold(false);
    const p = toDoc(e);
    if (pts.size === 2) {
      const l = selected();
      g = l && !l.locked && g?.kind !== 'pan' ? { kind: 'pinch', from: two(), start: deepClone(l) } : { kind: 'zoom', from: two(), zoom: ed.zoom };
      if (g.kind === 'zoom') hold(true);
      guides([], []);
      return;
    }
    if (pts.size > 2) return;
    const handle = e.target.closest('[data-h]')?.dataset.h;
    const cur = selected();
    if (handle && cur && !cur.locked) {
      g = { kind: handle === 'rot' ? 'rotate' : 'scale', handle, start: deepClone(cur), p };
      return;
    }
    if (e.button === 1 || e.altKey) {
      hold(true);
      g = { kind: 'pan', x: e.clientX, y: e.clientY, px: ed.px, py: ed.py };
      return;
    }
    const l = hitTest(p);
    if (l && l.id !== ed.sel) {
      select(l.id);
      emit('pick');
    } else if (!l) {
      select(null);
      hold(true);
    }
    g = l ? { kind: 'move', start: deepClone(l), p, moved: false } : { kind: 'pan', x: e.clientX, y: e.clientY, px: ed.px, py: ed.py };
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const l = selected();
    const p = toDoc(e);
    if (g.kind === 'pan') {
      ed.px = g.px + e.clientX - g.x;
      ed.py = g.py + e.clientY - g.y;
      layoutStage();
    } else if (g.kind === 'zoom' && pts.size === 2) {
      const t = two();
      ed.px += t.x - g.from.x;
      ed.py += t.y - g.from.y;
      g.from.x = t.x;
      g.from.y = t.y;
      zoomTo((g.zoom * t.d) / g.from.d, t.x, t.y);
    } else if (!l) {
      return;
    } else if (g.kind === 'pinch' && pts.size === 2) {
      const t = two();
      const n = deepClone(g.start);
      scaleLayer(n, clamp(t.d / g.from.d, 0.05, 20));
      n.x = g.start.x + (t.x - g.from.x) / ed.css;
      n.y = g.start.y + (t.y - g.from.y) / ed.css;
      const rot = g.start.rot + ((t.a - g.from.a) * 180) / Math.PI;
      n.rot = snapAngle(rot, 4);
      Object.assign(l, n);
      draw();
    } else if (g.kind === 'move') {
      const dx = p.x - g.p.x;
      const dy = p.y - g.p.y;
      if (!g.moved && Math.hypot(dx, dy) * ed.css < 4) return;
      g.moved = true;
      l.x = g.start.x + (e.shiftKey && Math.abs(dx) < Math.abs(dy) ? 0 : dx);
      l.y = g.start.y + (e.shiftKey && Math.abs(dx) >= Math.abs(dy) ? 0 : dy);
      if (!e.ctrlKey && !e.metaKey) snapMove(l);
      draw();
    } else if (g.kind === 'rotate') {
      const a = (Math.atan2(p.y - l.y, p.x - l.x) * 180) / Math.PI - 90;
      l.rot = snapAngle(a, e.shiftKey ? 15 : 4, e.shiftKey ? 15 : 45);
      draw();
    } else if (g.kind === 'scale') {
      scaleBy(l, g, p);
      draw();
    }
  });

  const end = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size < 2 && pan.release()) layoutStage();
    if (pts.size) {
      g = null; // one finger left of a pinch: do not jump
      return;
    }
    guides([], []);
    const kind = g?.kind;
    g = null;
    if (ed.doc && kind && kind !== 'pan' && kind !== 'zoom') commit();
  };
  stage.addEventListener('pointerup', (e) => {
    const wasPinch = g?.kind === 'pinch';
    end(e);
    if (wasPinch) commit();
  });
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', (e) => {
    if (!ed.doc) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomTo(ed.zoom * Math.exp(-e.deltaY / 250), e.clientX, e.clientY);
    else {
      ed.px -= e.deltaX;
      ed.py -= e.deltaY;
      layoutStage();
    }
  }, { passive: false });
  stage.addEventListener('dblclick', () => {
    const l = selected();
    if (l?.type === 'text') events.dispatchEvent(new Event('edittext'));
  });
  new ResizeObserver(layoutStage).observe(stage);
}

function snapAngle(a, tolerance, step = 45) {
  a = ((((a + 180) % 360) + 360) % 360) - 180;
  const near = Math.round(a / step) * step;
  return Math.abs(a - near) < tolerance ? near : Math.round(a * 10) / 10;
}

/** Handles pull against the opposite corner or side, which stays where it is. */
function scaleBy(l, g, p) {
  const s = g.start;
  const [hx, hy] = { nw: [-1, -1], ne: [1, -1], sw: [-1, 1], se: [1, 1], e: [1, 0], w: [-1, 0], n: [0, -1], s: [0, 1] }[g.handle];
  const q = local(s, p);
  const q0 = local(s, g.p);
  const w = Math.max(8, s.w + (q.x - q0.x) * hx);
  const h = Math.max(8, s.h + (q.y - q0.y) * hy);
  const n = deepClone(s);
  if (hx && hy) scaleLayer(n, Math.max(0.03, (w * s.w + h * s.h) / (s.w * s.w + s.h * s.h)));
  else if (n.type === 'text') {
    n.wrapW = Math.max(n.size, w - layoutText(s).pad * 2);
    fitText(n);
  } else if (hx) n.w = w;
  else n.h = h;
  const a = (s.rot * Math.PI) / 180;
  const dx = (hx * (n.w - s.w)) / 2;
  const dy = (hy * (n.h - s.h)) / 2;
  n.x = s.x + dx * Math.cos(a) - dy * Math.sin(a);
  n.y = s.y + dx * Math.sin(a) + dy * Math.cos(a);
  Object.assign(l, n);
}

/* ------------------------------------------------------------ commands */
export function addLayer(l, { below = false } = {}) {
  if (below) ed.doc.layers.unshift(l);
  else ed.doc.layers.push(l);
  ed.sel = l.id;
  commit();
  refresh();
  emit('select');
}

export function removeSelected() {
  const l = selected();
  if (!l) return;
  ed.doc.layers = ed.doc.layers.filter((o) => o !== l);
  ed.sel = null;
  dropCaches(ed.doc.layers.map((o) => o.id));
  commit();
  emit('select');
}

export function duplicate(l = selected()) {
  if (!l) return;
  const c = { ...deepClone(l), id: uid('lyr') };
  c.x += ed.doc.w * 0.03;
  c.y += ed.doc.h * 0.03;
  ed.doc.layers.splice(ed.doc.layers.findIndex((o) => o.id === l.id) + 1, 0, c);
  ed.sel = c.id;
  commit();
  emit('select');
}

/** to: 'up' | 'down' | 'top' | 'bottom' */
export function reorder(l, to) {
  const a = ed.doc.layers;
  const i = a.indexOf(l);
  const j = { up: Math.min(a.length - 1, i + 1), down: Math.max(0, i - 1), top: a.length - 1, bottom: 0 }[to];
  a.splice(i, 1);
  a.splice(j, 0, l);
  commit();
}

export function alignTo(l, where) {
  const { w, h } = ed.doc;
  const a = (l.rot * Math.PI) / 180;
  const bw = (Math.abs(Math.cos(a)) * l.w + Math.abs(Math.sin(a)) * l.h) / 2;
  const bh = (Math.abs(Math.sin(a)) * l.w + Math.abs(Math.cos(a)) * l.h) / 2;
  Object.assign(l, { left: { x: bw }, center: { x: w / 2 }, right: { x: w - bw }, top: { y: bh }, middle: { y: h / 2 }, bottom: { y: h - bh } }[where]);
  commit();
}

export const storePhoto = (c) => (isOpaque(c) ? storeImage(c, 'image/jpeg') : storeImage(c));

/** Notes how a photo was made from another one, for Batch. */
function made(id, from, how) {
  madeFrom.set(id, { from, how });
  return id;
}

/** Reads an image file; resolves to { id, canvas, name }. */
export async function importImage(file) {
  let c;
  try {
    c = await blobToCanvas(file);
  } catch {
    throw new Error(`“${file.name || 'This file'}” is not an image this browser can open`);
  }
  // A batch keeps photos as they are; designs store them at the size at which they are edited.
  return { id: await (host ? storeFile(file, c) : storePhoto(c)), canvas: c, name: (file.name || 'Photo').replace(/\.[^.]+$/, '') };
}

export async function insertPhotos(files) {
  await busy('Adding…', async () => {
    for (const f of files) {
      const { id, canvas: c, name } = await importImage(f);
      addLayer(photoLayer(ed.doc, id, c.width, c.height, name, 0.6));
    }
  });
}

export const setTemplate = async (tpl) => {
  applyTemplate(ed.doc, tpl);
  ed.sel = mainSubject(ed.doc)?.id || null;
  await refresh();
  commit();
  emit('select');
};

/* ---------------------------------------------------- photo operations */
/** Changes the visible part of a photo without moving what stays visible. */
function setCrop(l, crop) {
  const from = l.crop || { x: 0, y: 0, w: 1, h: 1 };
  const to = crop || { x: 0, y: 0, w: 1, h: 1 };
  const fw = l.w / from.w;
  const fh = l.h / from.h;
  const dx = (to.x + to.w / 2 - from.x - from.w / 2) * fw * (l.flipH ? -1 : 1);
  const dy = (to.y + to.h / 2 - from.y - from.h / 2) * fh * (l.flipV ? -1 : 1);
  const a = (l.rot * Math.PI) / 180;
  l.x += dx * Math.cos(a) - dy * Math.sin(a);
  l.y += dx * Math.sin(a) + dy * Math.cos(a);
  l.w = fw * to.w;
  l.h = fh * to.h;
  l.crop = crop;
}

/** Automatic mask at the photo's size, with a smooth edge pulled slightly inwards. */
async function autoMask(srcId) {
  const src = await loadImage(srcId);
  const cut = await computeCutout(await imageBlob(srcId), { maxSide: 1600 });
  const small = await blobToCanvas(cut.blob);
  if (cut.method === 'plain') dropCastShadow(small, src);
  const mask = copyCanvas(small, src.width, src.height);
  gaussian(mask, 0.9 * Math.max(1, src.width / small.width));
  const ctx = mask.getContext('2d');
  const img = ctx.getImageData(0, 0, mask.width, mask.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = 0;
    d[i + 3] = (d[i + 3] - 105) * 2.1;
  }
  ctx.putImageData(img, 0, 0);
  return { mask, ok: cut.ok };
}

/** Fits the layer's box around what the cut-out leaves visible. */
export function trimToSubject(l) {
  setCrop(l, null);
  const b = l.maskId && alphaBox(photoCanvas(l));
  if (b) setCrop(l, b);
}

async function setMask(l, mask) {
  l.maskId = mask ? await storeImage(mask) : null;
  await preload(ed.doc);
  trimToSubject(l);
}

/** Cuts out the subject of a photo. Resolves to whether it worked. */
/** finish(layer) can adjust the cut-out photo within the same undo step. */
export async function removeBackground(l = mainSubject(ed.doc), finish) {
  if (!l || l.type !== 'photo') return false;
  const res = await editing('Removing background…', async () => {
    const { mask, ok } = await autoMask(l.srcId);
    if (!ok) return false;
    await setMask(l, mask);
    finish?.(l);
    commit();
    return true;
  });
  if (res === false) toast('No clear background found to remove. Use “Cut out by hand” with “Tap to erase” or the brush.', 'warning', 7000);
  return !!res;
}

/** The usual listing photo: the product alone, centred on white. Sides the photo cuts off stay at the edge. */
export const cutOutOnWhite = (l) => removeBackground(l, () => {
  const c = l.crop || { x: 0, y: 0, w: 1, h: 1 };
  const box = { x: c.x * l.iw, y: c.y * l.ih, w: c.w * l.iw, h: c.h * l.ih };
  const at = placeSubject(box, l.iw, l.ih, ed.doc.w, ed.doc.h, { insetPct: 8 });
  Object.assign(l, { w: box.w * at.s, h: box.h * at.s, x: at.cx, y: at.cy });
  ed.doc.bg = { type: 'color', color: '#ffffff' };
});

export async function restoreBackground(l) {
  await setMask(l, null);
  commit();
}

export async function openCutout(l) {
  const src = await loadImage(l.srcId);
  const mask = l.maskId ? await loadImage(l.maskId) : null;
  const out = await editCutout(src, mask, async () => {
    const r = await autoMask(l.srcId);
    if (!r.ok) throw new Error('No clear subject found. Try the brush or “Tap to erase”.');
    return r.mask;
  });
  const layer = layerById(l.id);
  if (!out || !layer) return;
  await editing('Applying…', async () => {
    await setMask(layer, out === 'none' ? null : out);
    commit();
  });
}

export async function openRetouch(l) {
  const src = await loadImage(l.srcId);
  const out = await retouch(src);
  const layer = layerById(l.id);
  if (!out || !layer) return;
  await editing('Applying…', async () => {
    layer.srcId = made(await storeRetouched(l.srcId, src, out), l.srcId, 'retouch');
    await refresh();
    commit();
  });
}

/** Resolves to true if the photo was changed. */
export async function openEnhance(l) {
  // Phones edit on a smaller copy than what they can enhance.
  const src = host && MAX_SIDE < 3000 ? await blobToCanvas(await imageBlob(l.srcId), 3000) : await loadImage(l.srcId);
  const out = await aiEnhance(src);
  const layer = layerById(l.id);
  if (!out || !layer) return undefined;
  return editing('Applying…', async () => {
    layer.srcId = made(await storePhoto(out), l.srcId, 'enhance');
    Object.assign(layer, { iw: out.width, ih: out.height });
    await refresh();
    commit();
    return true;
  });
}

export async function openCrop(l) {
  await loadImage(l.srcId);
  if (l.maskId) await loadImage(l.maskId);
  const c = await cropTool(photoCanvas(l), l.crop);
  const layer = layerById(l.id);
  if (!c || !layer) return;
  setCrop(layer, c.w > 0.999 && c.h > 0.999 ? null : c);
  commit();
}

export async function replacePhoto(l, file) {
  await editing('Replacing…', async () => {
    const { id, canvas: c } = await importImage(file);
    const cut = !!l.maskId;
    const area = Math.max(l.w, l.h);
    Object.assign(l, { srcId: id, maskId: null, crop: null, iw: c.width, ih: c.height });
    const s = area / Math.max(c.width, c.height);
    l.w = c.width * s;
    l.h = c.height * s;
    if (cut) {
      const { mask, ok } = await autoMask(id);
      if (ok) {
        await setMask(l, mask);
        scaleLayer(l, area / Math.max(l.w, l.h));
      }
    }
    await refresh();
    commit();
  });
}

/** Shifts the subject's colour and brightness towards the background's. */
export function relight(l) {
  if (l.fx.gain) l.fx.gain = null;
  else {
    const c = makeCanvas(64, 64);
    drawBackground(c.getContext('2d'), ed.doc, 64 / Math.max(ed.doc.w, ed.doc.h));
    const gain = matchGain(c);
    if (!gain) {
      toast('Add a background first, then this matches the photo to it.', 'info');
      return;
    }
    l.fx.gain = gain;
  }
  commit();
}

/* -------------------------------------------------------------- resize */
/** The picture that fills the canvas, if there is one: it can be extended. */
function backdrop() {
  const { doc } = ed;
  const first = doc.layers[0];
  if (first?.type === 'photo' && !first.maskId && !first.rot && first.w >= doc.w * 0.97 && first.h >= doc.h * 0.97) return first;
  return doc.bg.type === 'image' ? doc.bg : null;
}
export const canExpand = () => !!backdrop();

/** mode: fit | fill | expand. zoomOut < 1 leaves new space on every side. */
export async function resizeTo(w, h, mode, zoomOut = 1) {
  const { doc } = ed;
  const target = mode === 'expand' ? backdrop() : null;
  if (!target) {
    resizeDoc(doc, w, h, mode === 'fill' ? 'fill' : 'fit');
    layoutStage();
    await refresh();
    commit();
    return;
  }
  await editing('Expanding the picture…', async (_, hand) => {
    const s = Math.min(1, 1600 / Math.max(w, h));
    const pic = makeCanvas(doc.w * s, doc.h * s);
    const pctx = pic.getContext('2d');
    if (target === doc.bg) drawBackground(pctx, doc, s);
    else drawDoc(pctx, { ...doc, bg: { type: 'transparent' }, layers: [target] }, s);
    const W = Math.round(w * s);
    const H = Math.round(h * s);
    const k = Math.min(W / pic.width, H / pic.height) * zoomOut;
    const iw = pic.width * k;
    const ih = pic.height * k;
    nextShape = { w, h };
    layoutStage();
    hand.place((W - iw) / 2 / W, (H - ih) / 2 / H, iw / W, ih / H);
    await new Promise((r) => setTimeout(r, 30)); // shows the new shape before the heavy work
    const wide = makeCanvas(W, H);
    const wctx = wide.getContext('2d');
    wctx.imageSmoothingQuality = 'high';
    wctx.drawImage(pic, (W - iw) / 2, (H - ih) / 2, iw, ih);
    const mask = makeCanvas(W, H);
    const m = mask.getContext('2d');
    m.fillRect(0, 0, W, H);
    const over = 2; // hide the seam
    m.clearRect(iw < W - 1 ? (W - iw) / 2 + over : 0, ih < H - 1 ? (H - ih) / 2 + over : 0, iw < W - 1 ? iw - over * 2 : W, ih < H - 1 ? ih - over * 2 : H);
    const out = alphaBox(mask, 8) ? await inpaint(wide, mask, { workSide: 320 }) : wide;
    const id = await storePhoto(out);
    resizeDoc(doc, w, h, 'fit');
    if (zoomOut !== 1) {
      for (const l of doc.layers) {
        l.x = w / 2 + (l.x - w / 2) * zoomOut;
        l.y = h / 2 + (l.y - h / 2) * zoomOut;
        scaleLayer(l, zoomOut);
      }
    }
    if (target === doc.bg) Object.assign(doc.bg, { blobId: id, zoom: 100, px: 50, py: 50, blur: 0, adjust: undefined, filter: undefined });
    else {
      Object.assign(target, { srcId: id, crop: null, iw: out.width, ih: out.height, w, h, x: w / 2, y: h / 2, flipH: false, flipV: false });
      // The effects are part of the new picture now.
      Object.assign(target.fx, { gain: null, adjust: {}, filter: { name: 'none', amount: 100 } });
      target.fx.blur.amount = 0;
    }
    nextShape = null;
    layoutStage();
    await refresh();
    commit();
  });
  if (!nextShape) return;
  nextShape = null; // it failed
  layoutStage();
}

/* -------------------------------------------------------------- export */
const fileName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'design';

export async function exportBlob({ format = 'png', scale = 1, quality = 92 } = {}) {
  const flat = format === 'jpg';
  const c = await renderDoc(ed.doc, { scale, matte: flat ? '#ffffff' : null });
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[format];
  const blob = await canvasBlob(c, type, quality / 100);
  if (blob.type !== type) throw new Error(`This browser cannot save ${format.toUpperCase()} files`);
  const size = [c.width, c.height];
  releaseCanvas(c);
  draw();
  return { blob, name: `${fileName(ed.doc.name)}.${format}`, size };
}

export function openExport() {
  const { doc } = ed;
  const max = 4096 / Math.max(doc.w, doc.h);
  const sizes = [0.5, 1, 2, 3].filter((s) => s <= Math.max(1, max));
  const clip = !!(navigator.clipboard?.write && window.ClipboardItem);
  const el = openModal('Export', `
    <div class="grid-2"><div class="field"><label for="xFormat">Format</label><select class="input" id="xFormat">
      <option value="png">PNG: keeps transparency</option><option value="jpg">JPG: smaller file</option><option value="webp">WebP: smallest file</option></select></div>
    <div class="field"><label for="xScale">Size</label><select class="input" id="xScale">${sizes.map((s) => {
      const k = Math.min(s, max);
      return `<option value="${s}" ${s === 1 ? 'selected' : ''}>${s}×: ${Math.round(doc.w * k)} × ${Math.round(doc.h * k)} px</option>`;
    }).join('')}</select></div></div>
    <div class="field hidden" id="xQualityRow"><label for="xQuality">Quality <span id="xQv">92</span></label><input type="range" id="xQuality" min="40" max="100" value="92"></div>
    <p class="hint" id="xStatus" role="status">${esc(doc.name)}</p>`, {
    foot: `${clip ? '<button class="btn" data-x="copy">Copy</button>' : ''}<button class="btn hidden" data-x="share">Share</button><button class="btn primary" data-x="save">Save</button>`,
  });
  const q = (s) => el.querySelector(s);
  if (doc.bg.type !== 'transparent') q('#xFormat').value = 'jpg';
  const sync = () => {
    q('#xQualityRow').classList.toggle('hidden', q('#xFormat').value === 'png');
    q('#xQv').textContent = q('#xQuality').value;
  };
  q('.modal-body').oninput = sync;
  sync();
  q('[data-x="share"]').classList.toggle('hidden', !isTouch || !canShare([{ blob: new Blob(['x'], { type: 'image/png' }), name: 'a.png' }]));
  el.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-x]')?.dataset.x;
    if (!action) return;
    const buttons = el.querySelectorAll('[data-x]');
    buttons.forEach((b) => (b.disabled = true));
    q('#xStatus').textContent = 'Rendering…';
    const opts = { format: action === 'copy' ? 'png' : q('#xFormat').value, scale: +q('#xScale').value, quality: +q('#xQuality').value };
    try {
      if (action === 'copy') {
        // Safari needs the promise inside the item, created during the tap.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': exportBlob(opts).then((r) => r.blob) })]);
        toast('Copied to the clipboard', 'success');
      } else {
        const file = await exportBlob(opts);
        if (action === 'share') {
          if (!(await shareFiles([file], doc.name))) {
            q('#xStatus').textContent = 'Not shared';
            return;
          }
        } else toast(`Saved ${file.size.join(' × ')} px to ${await saveFiles([file], fileName(doc.name))}`, 'success', 5000);
      }
      haptic();
      closeModal();
    } catch (err) {
      q('#xStatus').textContent = err?.message || 'Export failed';
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  });
}

/* ------------------------------------------------------------ keyboard */
let clipboard = null;
export function onKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const l = selected();
  const step = (e.shiftKey ? 10 : 1) / Math.max(0.2, ed.css);
  const arrows = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] };
  if (mod && key === 'z') e.shiftKey ? redo() : undo();
  else if (mod && key === 'y') redo();
  else if (mod && key === 'd') duplicate();
  else if (mod && key === 'c' && l) clipboard = deepClone(l);
  else if (mod && key === 'v' && clipboard) paste();
  else if (mod && (key === '=' || key === '+')) ed.zoomBy(1.25);
  else if (mod && key === '-') ed.zoomBy(0.8);
  else if (mod && key === '0') ed.zoomBy(0);
  else if (mod && key === 's') host ? flush() : openExport();
  else if (mod) return;
  else if ((key === 'delete' || key === 'backspace') && l) removeSelected();
  else if (key === 'escape') select(null);
  else if (arrows[key] && l && !l.locked) {
    l.x += arrows[key][0];
    l.y += arrows[key][1];
    commit();
  } else if (key === ']' && l) reorder(l, 'up');
  else if (key === '[' && l) reorder(l, 'down');
  else return;
  e.preventDefault();
}
function paste() {
  const c = { ...deepClone(clipboard), id: uid('lyr') };
  c.x = clamp(c.x + ed.doc.w * 0.03, 0, ed.doc.w);
  c.y = clamp(c.y + ed.doc.h * 0.03, 0, ed.doc.h);
  addLayer(c);
}

bindStage();
