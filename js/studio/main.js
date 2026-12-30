/** Start page: home screen, opening designs, and the top bar. */
import { deepClone, timeAgo, uid } from '../util.js';
import { isTouch, native, setupPlatform, showInstallHint } from '../platform.js';
import { db as batchDb } from '../db.js';
import { deleteBatch, renameBatch } from '../batches.js';
import { host } from '../host.js';
import { blobToCanvas, storeImage } from './render.js';
import { newDoc, photoLayer } from './model.js';
import { SIZES } from '../sizes.js';
import { firstDownload } from '../matte.js';
import { copyCanvas } from './fx.js';
import { isWhole, layOut } from '../look.js';
import { leavePhoto, openId, openPhoto, prepare, savePhoto, toDesign } from './in-batch.js';
import { sdb } from './db.js';
import * as E from './editor.js';
import { bindPanels, connectDialog, loadBrand, loadTemplates, makeScenes, renderPanel, setTab, syncPanel, ui } from './panels.js';
import { cancelTool, toolOpen } from './tools.js';
import { $, askConfirm, askText, busy, closeModal, esc, icon, modalOpen, openModal, pickFiles, toast } from './ui.js';
import { closeMenu, openMenu } from '../menu.js';

const { ed, storePhoto } = E;

/* --------------------------------------------------------------- tools */
/** The first six always show on the home screen, the rest slide open below them after All tools. */
const TOOLS = [
  ['remove', 'Cut-out', 'Remove the background', 'scissors'],
  ['scenes', 'AI backgrounds', 'Put a scene behind it', 'sparkles'],
  ['retouch', 'Retouch', 'Paint away what you do not want', 'edit'],
  ['enhance', 'Enhance', 'Sharpen and clean up with AI', 'star'],
  ['resize', 'Resize', `${SIZES.length} social and shop sizes`, 'expand'],
  ['templates', 'Templates', 'Ready-made product layouts', 'layout'],
  ['shadows', 'Shadows', 'Soft, hard or floating', 'shadow'],
  ['expand', 'Expand', 'Continue the picture outwards', 'zoomOut'],
  ['collage', 'Collage', 'Combine 2 to 9 photos', 'shapes'],
  ['animate', 'Animate', 'Turn a photo into a video', 'play'],
  ['ai', 'AI studio', 'Models, flat lays, written edits', 'user'],
  ['blank', 'Blank canvas', 'Start from any size', 'plus'],
];
const toolButton = ([id, n, desc, ic]) => `<button class="home-tool" data-tool="${id}"><span class="tool-face"><i>${icon(ic, 20)}</i><b>${n}</b><span>${desc}</span></span></button>`;

const isPhone = matchMedia('(pointer: coarse) and (max-width: 560px), (pointer: coarse) and (max-height: 560px)');
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
/** On phones a tapped tool springs back like an iPhone app icon. Also covers taps too short to show the pressed state. */
function popTool(button) {
  if (!isPhone.matches || lessMotion.matches) return;
  const face = button.querySelector('.tool-face');
  const [spring, low] = [400, 0.92];
  const now = +getComputedStyle(face).scale || 1;
  const press = Math.max(0, 70 * (now - low) / (1 - low)); // none left after a long press
  const total = press + spring;
  const frames = [{ scale: now, offset: 0, easing: 'ease-out' }];
  for (let t = 0; t <= spring; t += 16) {
    // A lightly damped spring: about 2% past full size, then still.
    const swing = Math.exp(-0.0115 * t) * (Math.cos(0.0264 * t) + 0.436 * Math.sin(0.0264 * t));
    frames.push({ scale: 1 - (1 - low) * swing, offset: (press + t) / total });
  }
  frames.at(-1).scale = 1;
  face.animate(frames, total);
}

let allTools = false;
const toolsLabel = () => (allTools ? 'Fewer tools' : 'All tools');
function toggleTools(button, byKeyboard) {
  const home = $('home');
  const tools = button.parentElement;
  const more = tools.querySelector('.more-tools');
  allTools = !allTools;
  tools.classList.toggle('all', allTools);
  button.querySelector('span').textContent = toolsLabel();
  // The new tools come before this button, so the keyboard goes back to the first of them.
  if (allTools && byKeyboard) more.querySelector('.home-tool').focus({ preventScroll: true });
  if (tools.classList.contains('moving')) return; // pressed again on the way: the steps below carry on
  tools.classList.add('moving');
  requestAnimationFrame(function step() {
    // Closing takes away what is above the button, so stop it before it slides under the top bar.
    const hidden = document.querySelector('.topbar').getBoundingClientRect().bottom + 60 - button.getBoundingClientRect().top;
    if (!allTools && hidden > 0) home.scrollTop -= hidden;
    if (more.getAnimations().length) {
      requestAnimationFrame(step);
      return;
    }
    tools.classList.remove('moving');
    if (allTools) more.querySelector(':focus-visible')?.scrollIntoView({ block: 'nearest', behavior: lessMotion.matches ? 'auto' : 'smooth' });
  });
}

/** Creates a design from a photo, then runs the chosen tool on it. */
async function start(tool, files) {
  if (tool === 'collage') return collage(files);
  const opened = await busy('Opening…', async () => {
    const { id, canvas, name } = await E.importImage(files[0]);
    const doc = newDoc(name, canvas.width, canvas.height, { type: tool === 'remove' ? 'transparent' : 'color', color: '#ffffff' });
    doc.layers.push(photoLayer(doc, id, canvas.width, canvas.height, name, 1));
    for (const f of files.slice(1)) {
      const p = await E.importImage(f);
      doc.layers.push(photoLayer(doc, p.id, p.canvas.width, p.canvas.height, p.name, 0.5));
    }
    await showEditor(doc, { isNew: true });
    ed.sel = doc.layers[0].id;
    return true;
  });
  if (!opened) return undefined;
  // No tool chosen yet, so the panel offers the usual first step.
  if (tool === 'open' && files.length === 1) ui.starter = ed.sel;
  const photo = () => ed.doc.layers[0];
  const cut = async () => (await E.removeBackground(photo())) && shrink();
  // Leave room around the cut-out for its shadow and the scene.
  const shrink = () => {
    const l = photo();
    const s = Math.min((ed.doc.w * 0.72) / l.w, (ed.doc.h * 0.72) / l.h);
    Object.assign(l, { w: l.w * s, h: l.h * s, x: ed.doc.w / 2, y: ed.doc.h / 2 });
    E.commit();
    return true;
  };
  if (tool === 'remove') await E.removeBackground(photo());
  else if (tool === 'scenes') {
    await cut();
    setTab('background');
    Object.assign(photo().fx.shadow, { type: 'soft', hardness: 15 });
    await makeScenes('studio white');
  } else if (tool === 'shadows') {
    await cut();
    Object.assign(photo().fx.shadow, { type: 'soft', hardness: 15 });
    E.commit();
    ui.open.add('Shadow');
  } else if (tool === 'retouch') await E.openRetouch(photo());
  else if (tool === 'expand') {
    ui.resizeMode = 'expand';
    setTab('resize');
  } else if (tool === 'resize') setTab('resize');
  else if (tool === 'enhance') {
    if (await E.openEnhance(photo())) await E.resizeTo(photo().iw, photo().ih, 'fit');
  } else if (tool === 'templates') {
    await cut();
    setTab('templates');
  } else if (tool === 'animate') {
    if (await cut()) ed.doc.bg = { type: 'gradient', from: '#ffffff', to: '#d9dbe2', angle: 180 };
    E.commit();
    setTab('animate');
  } else if (tool === 'ai') setTab('ai');
  renderPanel();
  return undefined;
}

async function collage(files) {
  await busy('Building collage…', async () => {
    const list = files.slice(0, 9);
    const doc = newDoc('Collage', 1600, 1600);
    const n = list.length;
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const gap = 24;
    const ch = (doc.h - gap * (rows + 1)) / rows;
    for (let i = 0; i < n; i++) {
      const { id, canvas, name } = await E.importImage(list[i]);
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? n - row * cols : cols; // a short last row fills the width
      const cw = (doc.w - gap * (inRow + 1)) / inRow;
      const l = photoLayer(doc, id, canvas.width, canvas.height, name, 1);
      const w = Math.min(1, (cw / ch) * (canvas.height / canvas.width));
      const h = Math.min(1, (ch / cw) * (canvas.width / canvas.height));
      Object.assign(l, { crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h }, w: cw, h: ch, x: gap + (i % cols) * (cw + gap) + cw / 2, y: gap + row * (ch + gap) + ch / 2 });
      doc.layers.push(l);
    }
    await showEditor(doc, { isNew: true });
  });
}

async function runTool(tool) {
  if (tool === 'blank') return blankDialog();
  const files = await pickFiles({ multiple: tool === 'collage' });
  if (!files.length) return undefined;
  if (tool === 'collage' && files.length < 2) {
    toast('Choose at least two photos for a collage', 'info');
    return undefined;
  }
  return start(tool, files);
}

function blankDialog() {
  const el = openModal('New design', `<div class="grid-2"><div class="field"><label for="bW">Width</label><input class="input" id="bW" type="number" min="16" max="4096" value="1080"></div><div class="field"><label for="bH">Height</label><input class="input" id="bH" type="number" min="16" max="4096" value="1080"></div></div>
    <div class="chips">${SIZES.slice(0, 18).map((s) => `<button class="btn chip" data-w="${s.w}" data-h="${s.h}">${s.name}</button>`).join('')}</div>`, { foot: '<button class="btn primary" id="bOk">Create</button>', wide: true });
  const go = (w, h, name) => {
    const px = (v) => Math.min(4096, Math.max(16, Math.round(+v || 1080)));
    closeModal();
    showEditor(newDoc(name, px(w), px(h)), { isNew: true, tab: 'insert' });
  };
  el.querySelector('#bOk').onclick = () => go(el.querySelector('#bW').value, el.querySelector('#bH').value, 'Untitled design');
  el.querySelector('.chips').onclick = (e) => {
    const b = e.target.closest('[data-w]');
    if (b) go(b.dataset.w, b.dataset.h, b.textContent);
  };
}

/* --------------------------------------------------------------- views */
function setUrl(id) {
  const url = new URL(location.href);
  url.search = id ? `?design=${id}` : '';
  history.replaceState(null, '', url);
}

async function showEditor(doc, { isNew = false, tab = 'edit' } = {}) {
  document.body.dataset.view = 'editor';
  $('docName').value = doc.name;
  ui.scenes = [];
  await E.hold(doc.id);
  await E.openDoc(doc);
  setTab(tab);
  setUrl(doc.id);
  $('saveState').textContent = 'Saved';
  if (isNew) await E.saveNew();
}

async function showHome() {
  await E.closeDoc();
  document.body.dataset.view = 'home';
  setUrl(null);
  await renderHome();
}

const OPEN_ELSEWHERE = 'This design is open in another tab. Close it there first.';
async function openDesign(id) {
  const free = await E.hold(id);
  const rec = free && (await sdb.get('designs', id).catch(() => null));
  if (!rec) {
    E.letGo();
    toast(free ? 'That design could not be opened' : OPEN_ELSEWHERE, 'danger', 5000);
    return false;
  }
  await showEditor(rec.doc);
  return true;
}

/** Shown until the first design exists, and not again if all designs are deleted later. */
function firstSteps() {
  const mb = firstDownload();
  return `<ol class="first-steps" aria-label="How it works">
    <li><b>Choose a photo</b><span>A phone picture taken on the floor is fine. For many at once, use Batch edit.</span></li>
    <li><b>Press Cut out on white</b><span>It removes the background and centres the product.${mb ? ` Unless the backdrop is plain, the first time needs a ${mb[0]} or ${mb[1]} MB download.` : ''}</span></li>
    <li><b>Export it</b><span>Save the picture and add it to your listing.</span></li></ol>`;
}
const STARTED = 're-photoroom.started';
function isFirstVisit(work) {
  try {
    if (work.length) localStorage.setItem(STARTED, '1');
    return !localStorage.getItem(STARTED);
  } catch {
    return !work.length;
  }
}

const photoCount = (n) => `${n} photo${n === 1 ? '' : 's'}`;
/** A saved design or batch on the home screen. */
function card(w) {
  const name = esc(w.name || 'Untitled batch');
  return `<article class="project-card">${w.batch
    ? `<a class="card-open" href="./batch.html?projectId=${encodeURIComponent(w.id)}" aria-label="Open batch ${name}"></a>`
    : `<button class="card-open" data-open="${w.id}" aria-label="Open design ${name}"></button>`}
        <div class="project-thumb">${w.thumb ? `<img src="${w.thumb}" alt="">` : `<span class="ph">${icon(w.batch ? 'batch' : 'image', 32)}</span>`}</div>
        <button class="icon-btn sm pc-menu" data-${w.batch ? 'bmenu' : 'dmenu'}="${w.id}" aria-label="Options for ${name}">${icon('more', 15)}</button><div class="project-card-body"><div style="min-width:0"><div class="pc-name">${name}</div><div class="pc-meta">${w.batch ? `Batch · ${photoCount(w.count)}` : `Design · ${w.size}`} · ${timeAgo(w.updatedAt)}</div></div></div></article>`;
}

/** Everything saved on this device, newest first. */
async function savedWork() {
  const [designs, batches] = await Promise.all([sdb.all('designs'), batchDb.listProjects()].map((list) => list.catch((e) => (console.warn('Saved work could not be read', e), []))));
  return [
    ...designs.map((d) => ({ id: d.id, name: d.name, thumb: d.thumb, updatedAt: d.updatedAt, size: `${d.doc.w} × ${d.doc.h}` })),
    ...batches.map((b) => ({ id: b.id, name: b.name, thumb: b.thumbnail, updatedAt: b.updatedAt, batch: true, count: Object.keys(b.state?.items || {}).length })),
  ].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function renderHome() {
  const work = await savedWork();
  $('home').innerHTML = `<div class="home-inner">
    <section class="dropzone"><div class="dropzone-inner"><div><h1>${isTouch ? 'Start with a photo' : 'Drop a photo to start'}</h1><p class="lead">Cut it out, retouch it, give it a new background. No account needed, and nothing is uploaded unless you connect an AI service.</p></div>
      <div class="dropzone-actions"><button class="btn primary" data-home="photo">${icon('image', 17)} Choose photo</button>
        ${isTouch ? `<button class="btn" data-home="camera">${icon('camera', 17)} Take photo</button>` : ''}
        <a class="btn" id="openBatch" href="./batch.html?new" title="Edit up to 250 photos at once">${icon('batch', 17)} Batch edit</a></div></div></section>
    ${isFirstVisit(work) ? firstSteps() : ''}
    <h2 class="home-title">Tools</h2>
    <div class="home-tools${allTools ? ' all' : ''}">${TOOLS.slice(0, 6).map(toolButton).join('')}<div class="more-tools"><div>${TOOLS.slice(6).map(toolButton).join('')}</div></div>
      <button class="tools-toggle" data-home="tools"><span>${toolsLabel()}</span> ${icon('chevronDown', 16)}</button></div>
    <h2 class="home-title">Your work</h2>
    ${work.length
      ? `<div class="projects-grid">${work.map(card).join('')}</div>`
      : '<p class="hint">Your designs and batches are saved here, so you can carry on later. They stay on this device only, and clearing this site’s data deletes them.</p>'}
    <p class="projects-foot"><button class="btn ghost sm" data-home="service">AI service settings</button></p></div>`;
}

/** After a menu of saved work: the list is new, so the keyboard goes back to the same button. */
async function renderHomeAt(button) {
  await renderHome();
  $('home').querySelector(button)?.focus({ preventScroll: true });
}

function designMenu(anchor, id) {
  const update = async (fn, changes = true) => {
    try {
      if (changes && !(await E.hold(id))) throw new Error(OPEN_ELSEWHERE);
      const rec = await sdb.get('designs', id);
      if (rec) await fn(rec);
    } catch (e) {
      toast(e?.message || 'That did not work', 'danger', 5000);
    } finally {
      E.letGo();
    }
    await renderHomeAt(`[data-dmenu="${id}"]`);
  };
  openMenu(anchor, [
    { label: 'Rename…', icon: 'edit', action: () => update(async (rec) => {
      const name = await askText('Rename design', 'Name', rec.name);
      if (!name) return;
      rec.name = rec.doc.name = name;
      await sdb.put('designs', rec);
    }) },
    { label: 'Duplicate', icon: 'duplicate', action: () => update(async (rec) => {
      const copy = deepClone(rec);
      copy.id = copy.doc.id = uid('dsn');
      copy.name = copy.doc.name = `${rec.name} copy`;
      copy.updatedAt = new Date().toISOString();
      await sdb.put('designs', copy);
    }, false) },
    { label: 'Delete', icon: 'trash', danger: true, action: () => update(async (rec) => {
      if (await askConfirm('Delete design?', `“${rec.name}” will be removed from this device. This cannot be undone.`)) await sdb.remove('designs', id);
    }) },
  ]);
}

function batchMenu(anchor, id) {
  const update = (fn) => async () => {
    try {
      const rec = await batchDb.getProject(id);
      if (rec && (await fn(rec)) === false) return;
    } catch (e) {
      toast(e?.message || 'That did not work', 'danger', 5000);
    }
    await renderHomeAt(`[data-bmenu="${id}"]`);
  };
  const name = (rec) => rec.name || 'Untitled batch';
  openMenu(anchor, [
    { label: 'Rename…', icon: 'edit', action: update(async (rec) => {
      const next = await askText('Rename batch', 'Name', name(rec));
      return !!next && renameBatch(id, next);
    }) },
    { label: 'Delete', icon: 'trash', danger: true, action: update(async (rec) => (
      (await askConfirm('Delete batch?', `“${name(rec)}” and its ${photoCount(Object.keys(rec.state.items).length)} will be removed from this device. This cannot be undone.`)) && deleteBatch(id)
    )) },
  ]);
}

/* ---------------------------------------------------------- photos of Batch */
/** Opens a copy of a batch photo as a design of its own. */
async function openFromBatch(projectId, itemId) {
  const rec = await batchDb.getProject(projectId);
  const item = rec?.state.items[itemId];
  if (!item) throw new Error('That batch photo no longer exists');
  const src = await blobToCanvas(await batchDb.getBlob(item.sourceBlobId));
  const cutBlob = item.cutoutBlobId && !isWhole(item.doc) && (await batchDb.getBlob(item.cutoutBlobId));
  const cut = cutBlob ? await blobToCanvas(cutBlob) : null;
  // A picture in the photo's own size takes the size photos have here.
  const size = item.sourceDims || src;
  const at = layOut(item, size, cut);
  const z = Math.min(item.doc.outputSize?.type === 'custom' ? 1 : src.width / size.width, 4096 / Math.max(at.w, at.h));
  const design = toDesign(item, size, cut, z);
  const { doc } = design;
  const copies = new Map([[item.sourceBlobId, storePhoto(src)]]);
  if (cut) copies.set(item.cutoutBlobId, storeImage(copyCanvas(cut, src.width, src.height)));
  const copy = async (id, mask) => {
    if (!id) return null;
    if (!copies.has(id)) copies.set(id, batchDb.getBlob(id).then((blob) => blob && blobToCanvas(blob).then(mask ? storeImage : storePhoto)));
    return copies.get(id);
  };
  if (doc.bg.type === 'image') {
    doc.bg.blobId = await copy(doc.bg.blobId);
    if (!doc.bg.blobId) doc.bg = { type: 'transparent' };
  }
  for (const l of doc.layers) if (l.type === 'photo') Object.assign(l, { srcId: await copy(l.srcId), maskId: await copy(l.maskId, true) });
  doc.layers = doc.layers.filter((l) => l.type !== 'photo' || l.srcId);
  await showEditor(await prepare(design), { isNew: true });
}

/** Saves the last changes to the batch. Resolves to false if that fails and the user wants to stay. */
async function saveChanges() {
  document.activeElement?.blur?.(); // takes over a name or number that is being typed
  await busy('Saving…', () => E.flush());
  return $('saveState').textContent !== 'Not saved' || askConfirm('Leave without saving?', 'The last changes to this photo could not be saved and would be lost.', 'Leave');
}

/** On top of Batch: opens a photo of the batch in place. Edits go back into it. */
async function openInBatch(id) {
  const tab = ed.doc ? ui.tab : 'edit';
  const opened = await busy('Opening…', async () => {
    leavePhoto();
    const doc = await openPhoto(id);
    document.body.dataset.view = 'editor';
    $('docName').value = doc.name;
    ui.scenes = [];
    await E.openDoc(doc);
    ed.sel = doc.layers.find((l) => l.id === 'photo' && !l.hidden)?.id || null;
    E.draw();
    setTab(tab);
    $('saveState').textContent = 'Saved';
    return true;
  });
  if (opened) showPlace();
  return opened;
}

/** Previous and next photo. */
function showPlace() {
  const { at, total, before, after } = host.place(openId());
  $('photoCount').textContent = `${at} / ${total}`;
  $('btnPrev').disabled = !before;
  $('btnNext').disabled = !after;
  $('btnPrev').onclick = () => step(before);
  $('btnNext').onclick = () => step(after);
}
let stepping = false;
async function step(id) {
  if (!id || stepping || toolOpen() || modalOpen()) return;
  stepping = true;
  if ((await saveChanges()) && !(await openInBatch(id))) host.failed();
  stepping = false;
}

async function backToBatch() {
  if (stepping) return;
  stepping = true;
  const last = openId();
  if (await saveChanges()) {
    leavePhoto();
    host.close(last);
  }
  stepping = false;
}

function bindInBatch() {
  document.body.classList.add('in-batch');
  E.saveWith(savePhoto);
  $('btnHome').innerHTML = icon('arrowLeft', 20);
  Object.assign($('btnHome'), { title: 'Back to batch', ariaLabel: 'Back to batch', onclick: backToBatch });
  $('btnExport').innerHTML = '<span>Back to batch</span>';
  Object.assign($('btnExport'), { title: 'Back to batch', onclick: backToBatch });
  $('docName').ariaLabel = 'Photo name';
  $('btnPrev').innerHTML = icon('chevronLeft', 18);
  $('btnNext').innerHTML = icon('chevronRight', 18);
}

/* --------------------------------------------------------------- events */
/** Android back button; false leaves the app. */
function goBack() {
  if (closeMenu()) return true;
  if (toolOpen()) cancelTool();
  else if (modalOpen()) closeModal();
  else if (host) backToBatch();
  else if (ed.doc) showHome();
  else return false;
  return true;
}

function bind() {
  for (const [id, ic] of [['btnHome', 'home'], ['btnUndo', 'undo'], ['btnRedo', 'redo'], ['btnZoomIn', 'zoomIn'], ['btnZoomOut', 'zoomOut']]) $(id).innerHTML = icon(ic, 18);
  $('btnExport').innerHTML = `${icon('download', 16)}<span>Export</span>`;
  $('btnHome').onclick = () => (ed.doc ? showHome() : undefined);
  $('btnUndo').onclick = E.undo;
  $('btnRedo').onclick = E.redo;
  $('btnExport').onclick = E.openExport;
  $('btnZoomIn').onclick = () => ed.zoomBy(1.25);
  $('btnZoomOut').onclick = () => ed.zoomBy(0.8);
  $('zoomLabel').onclick = () => ed.zoomBy(0);
  $('docName').onchange = (e) => {
    ed.doc.name = e.target.value.trim() || 'Untitled design';
    e.target.value = ed.doc.name;
    E.commit();
  };
  $('installHint').classList.toggle('hidden', !showInstallHint || !!localStorage.getItem('installHintClosed'));
  $('installHintClose').innerHTML = icon('close', 18);
  $('installHintClose').onclick = () => {
    localStorage.setItem('installHintClosed', '1');
    $('installHint').classList.add('hidden');
  };
  $('installHintHow').onclick = () => {
    openModal('Install the app', `<ol style="margin:0;padding-left:20px;line-height:1.8"><li>In Safari, tap <b>Share</b> (it may be under <b>•••</b>).</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>
      <p class="hint">Do this first: projects made here do not move to the installed app.</p>`, { foot: '<button class="btn primary" id="howOk">OK</button>' }).querySelector('#howOk').onclick = () => closeModal();
  };
  $('docName').onkeydown = (e) => e.key === 'Enter' && e.target.blur();

  E.on('change', () => {
    $('btnUndo').disabled = !E.canUndo();
    $('btnRedo').disabled = !E.canRedo();
    if (ed.doc && document.activeElement !== $('docName')) $('docName').value = ed.doc.name;
    if (ui.tab === 'layers') renderPanel();
  });
  for (const b of ['btnUndo', 'btnRedo']) $(b).addEventListener('click', syncPanel);

  $('home').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    const d = b?.dataset;
    if (!d) return;
    if (d.tool) {
      popTool(b);
      await runTool(d.tool);
    }
    else if (d.open) await openDesign(d.open);
    else if (d.dmenu) designMenu(b, d.dmenu);
    else if (d.bmenu) batchMenu(b, d.bmenu);
    else if (d.home === 'service') connectDialog();
    else if (d.home === 'tools') toggleTools(b, !e.detail);
    else if (d.home) {
      const files = await pickFiles({ multiple: d.home === 'photo', camera: d.home === 'camera' });
      if (files.length) await start('open', files);
    }
  });

  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let depth = 0;
  const hint = (on) => $('dropOverlay').classList.toggle('hidden', !on);
  addEventListener('dragenter', (e) => hasFiles(e) && (depth++, hint(!toolOpen() && !modalOpen())));
  addEventListener('dragleave', (e) => hasFiles(e) && --depth <= 0 && ((depth = 0), hint(false)));
  addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
  const receive = async (files) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length || toolOpen() || modalOpen()) return;
    if (ed.doc) await E.insertPhotos(imgs);
    else await start('open', imgs);
  };
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    hint(false);
    receive([...e.dataTransfer.files]);
  });
  addEventListener('paste', (e) => receive([...(e.clipboardData?.files || [])]));

  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (toolOpen() || modalOpen())) {
      if (modalOpen()) closeModal();
      else cancelTool();
      return;
    }
    if (!ed.doc || toolOpen() || modalOpen()) return;
    const t = e.target;
    const typing = /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === 'INPUT' && !['range', 'checkbox', 'color'].includes(t.type));
    if (typing || (t.type === 'range' && e.key.startsWith('Arrow'))) return;
    E.onKey(e);
    if (e.ctrlKey || e.metaKey) syncPanel();
  });
  document.addEventListener('visibilitychange', () => document.hidden && E.flush());
  addEventListener('pagehide', () => E.flush());
  // Back from Batch with this page kept as it was: the list may be out of date.
  addEventListener('pageshow', (e) => e.persisted && document.body.dataset.view === 'home' && renderHome());
  if (!host) native?.onBack(goBack); // Batch passes it on
}

async function init() {
  setupPlatform();
  bind();
  bindPanels();
  await Promise.all([loadBrand(), loadTemplates()]);
  const q = new URLSearchParams(location.search);
  if (host) {
    bindInBatch();
    if (!(await openInBatch(q.get('item')))) return host.failed();
    host.ready();
  } else if (q.has('batch')) {
    const ok = await busy('Opening from Batch…', async () => {
      await openFromBatch(q.get('batch'), q.get('item'));
      return true;
    });
    if (!ok) await showHome();
  } else if (!q.has('design') || !(await openDesign(q.get('design')))) await showHome();
  document.body.dataset.ready = '1';
  sdb.collectGarbage().catch(() => {});
}

init().catch((e) => {
  console.error('Failed to start', e);
  $('home').innerHTML = `<div class="home-inner"><h1>Could not start</h1><p>${esc(e?.message || String(e))}</p></div>`;
});

/** For automated tests. */
window.__studio = { ed, E, ui, start, setTab, showHome, goBack, step, backToBatch };
