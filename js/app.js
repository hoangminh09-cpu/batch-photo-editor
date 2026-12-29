import { BatchStore, CancelError } from './store.js';
import {
  MAX_ITEMS,
  BG_PRESETS,
  defaultTextLayer,
  defaultShapeLayer,
  renderItem,
  subjectBoxSize,
} from './imageproc.js';
import { generateScenes, rememberBackground, loadRecentBackgrounds, dataUrlToBlob } from './ai.js';
import { makeDemoFiles } from './demo.js';
import {
  native,
  isTouch,
  isIOS,
  compactQuery,
  undoHint,
  showInstallHint,
  canPickFolder,
  haptic,
  canShare,
  shareFiles,
  saveFiles,
  keepAwake,
  setupPlatform,
} from './platform.js';
import { reviewChoice } from './matte.js';
import {
  svgIcon,
  escapeHtml,
  clamp,
  hexToRgba,
  rgbaToHex,
  deepClone,
  timeAgo,
} from './util.js';

/* ============================================================ DOM refs */
const $ = (id) => document.getElementById(id);
const elGrid = $('grid');
const elGridScroll = $('gridScroll');
const elEmpty = $('emptyState');
const inspector = $('inspector');
const projectsScreen = $('projectsScreen');
const modalRoot = $('modalRoot');
const dropOverlay = $('dropOverlay');
const fileInput = $('fileInput');
const folderInput = $('folderInput');
const cameraInput = $('cameraInput');
const tabbar = $('tabbar');
const stage = $('stage');
const layerImageInput = $('layerImageInput');
const bgImageInput = $('bgImageInput');

/* ============================================================ State */
const store = new BatchStore();
let view = 'workspace'; // 'workspace' | 'projects'
let activeTab = 'background';
let noticeCount = 0;
let demoBusy = false;

let activeOverlay = null; // { el, dismissible, onClose }
let openMenuEl = null;
let focusedItemId = null;
let focusRenderToken = 0;

let aiState = { prompt: '', loading: false, candidates: [] };
const aiBlobById = new Map();

const TABS = [
  ['background', 'Background', 'palette'],
  ['layout', 'Layout', 'layout'],
  ['adjust', 'Adjust', 'sliders'],
  ['shadow', 'Shadow', 'shadow'],
  ['layers', 'Layers', 'layers'],
  ['ai', 'AI', 'sparkles'],
];

/* ============================================================ Toasts */
function toast(message, type = 'info', ms = 3400) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 240);
  }, ms);
}

/* ============================================================ Helpers */
function shortPresetLabel(label) {
  if (label.startsWith('Studio ')) {
    const rest = label.slice(7);
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  return label;
}

function isPresetActive(bg, preset) {
  if (!bg) return false;
  if (bg.presetId) return bg.presetId === preset.id;
  if (bg.type !== preset.bg.type) return false;
  if (bg.type === 'color') return JSON.stringify(bg.color || []) === JSON.stringify(preset.bg.color);
  if (bg.type === 'gradient') {
    return JSON.stringify(bg.from) === JSON.stringify(preset.bg.from) && JSON.stringify(bg.to) === JSON.stringify(preset.bg.to);
  }
  return false;
}

function currentColorHex(bg) {
  if (bg && bg.type === 'color' && (bg.color?.[3] ?? 1) > 0) return rgbaToHex(bg.color);
  return '#ffffff';
}

function layerIcon(layer) {
  if (layer.type === 'text') return 'text';
  if (layer.type === 'image') return 'image';
  return 'shapes';
}

function layerTypeName(layer) {
  if (layer.type === 'text') return 'text';
  if (layer.type === 'image') return 'image';
  return layer.shape || 'shape';
}

/* ============================================================ Save indicator + topbar */
function setSaveState(kind) {
  const el = $('saveState');
  if (!el) return;
  if (kind === 'saving') {
    el.textContent = 'Saving…';
    el.classList.add('saving');
  } else {
    el.textContent = 'Saved';
    el.classList.remove('saving');
  }
}

function updateTopbar() {
  const ws = view === 'workspace' && !!store.project;
  const nameInput = $('projectName');
  const undoBtn = $('btnUndo');
  const redoBtn = $('btnRedo');
  const importBtn = $('btnImport');
  const exportBtn = $('btnExport');
  const projectsBtn = $('btnProjects');

  nameInput.classList.toggle('hidden', !ws);
  $('saveState').classList.toggle('hidden', !ws);
  $('countPill').classList.toggle('hidden', !ws);
  undoBtn.classList.toggle('hidden', !ws);
  redoBtn.classList.toggle('hidden', !ws);
  importBtn.classList.toggle('hidden', !ws);
  exportBtn.classList.toggle('hidden', !ws);

  if (ws) {
    if (document.activeElement !== nameInput) nameInput.value = store.project.name || '';
    $('countPill').textContent = `${store.itemCount} / ${MAX_ITEMS}`;
    undoBtn.disabled = !store.canUndo();
    redoBtn.disabled = !store.canRedo();
    undoBtn.innerHTML = svgIcon('undo', 17);
    redoBtn.innerHTML = svgIcon('redo', 17);
    importBtn.innerHTML = `${svgIcon('plus', 15)}<span class="btn-label-wide">Import</span>`;
    exportBtn.innerHTML = `${svgIcon('download', 15)}<span class="btn-label-wide">Export</span>`;
    projectsBtn.innerHTML = `${svgIcon('folder', 15)}<span class="btn-label-wide">Projects</span>`;
    projectsBtn.title = 'All batch projects';
  } else {
    projectsBtn.innerHTML = `${svgIcon('plus', 15)}<span class="btn-label-wide">New batch</span>`;
    projectsBtn.title = 'Start a new batch';
  }
}

/* ============================================================ Grid + tile previews */
const tileEls = new Map(); // itemId -> tile element
const itemStamps = new Map(); // itemId -> number
let gridObserver = null;

const previewQueue = [];
let previewActive = 0;
const PREVIEW_CONCURRENCY = 2;

function enqueuePreview(task) {
  previewQueue.push(task);
  pumpPreview();
}

function pumpPreview() {
  while (previewActive < PREVIEW_CONCURRENCY && previewQueue.length) {
    const task = previewQueue.shift();
    previewActive++;
    Promise.resolve()
      .then(task)
      .catch(() => {})
      .finally(() => {
        previewActive--;
        pumpPreview();
      });
  }
}

function getStamp(id) {
  return itemStamps.get(id) || 0;
}

function bumpStamp(id) {
  itemStamps.set(id, getStamp(id) + 1);
}

function updateTileState(el, item) {
  const selected = store.selection.has(item.id);
  el.classList.toggle('selected', selected);
  el.classList.toggle('processing', item.status === 'processing');
  el.classList.toggle('failed', item.status === 'failed');
  el.setAttribute('aria-selected', selected ? 'true' : 'false');
  if (item.status === 'failed') {
    const err = el.querySelector('.tile-err-text');
    if (err) err.textContent = item.error || 'Processing failed';
  }
  const nameEl = el.querySelector('.tile-name');
  if (nameEl && nameEl.textContent !== item.name) {
    nameEl.textContent = item.name;
    nameEl.title = item.name;
  }
}

function scheduleTileRender(itemId, el) {
  const stamp = el._targetStamp ?? getStamp(itemId);
  el._targetStamp = stamp;
  if (el._renderedStamp === stamp || editorOpen()) return;
  enqueuePreview(async () => {
    if (!el.isConnected || el._targetStamp !== stamp || editorOpen()) return;
    const item = store.project?.items[itemId];
    if (!item || item.status !== 'ready') return;
    let canvas;
    try {
      canvas = await renderItem(item, store.getBlob, { maxDim: 360 });
    } catch {
      return;
    }
    if (!el.isConnected || el._targetStamp !== stamp) return;
    const target = el.querySelector('canvas.tile-preview');
    if (!target) return;
    target.width = canvas.width;
    target.height = canvas.height;
    const ctx = target.getContext('2d');
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(canvas, 0, 0);
    el.classList.add('has-preview');
    el._renderedStamp = stamp;
  });
}

function markTilesDirty(ids) {
  if (!store.project) return;
  for (const id of ids) {
    bumpStamp(id);
    const el = tileEls.get(id);
    const item = store.project.items[id];
    if (!el || !item) continue;
    updateTileState(el, item);
    el._targetStamp = getStamp(id);
    if (el._visible) scheduleTileRender(id, el);
  }
}

function tileHtml(item, index) {
  const selected = store.selection.has(item.id);
  return `<div class="tile ${selected ? 'selected' : ''} ${item.status === 'processing' ? 'processing' : ''} ${item.status === 'failed' ? 'failed' : ''}" data-id="${item.id}" tabindex="0" role="option" aria-selected="${selected}">
    <div class="tile-thumb">
      <div class="tile-placeholder">${svgIcon('image', 34)}</div>
      <canvas class="tile-preview"></canvas>
      <div class="tile-spinner"><span class="spinner"></span><span>Cutting out…</span></div>
      <button class="tile-check" data-action="tile-check" title="Select" aria-label="Select ${escapeHtml(item.name)}">${svgIcon('check', 13)}</button>
      <div class="tile-error">${svgIcon('image', 24)}<span class="tile-err-text"></span><button class="btn sm" data-action="tile-retry">${svgIcon('retry', 13)} Retry</button></div>
    </div>
    <div class="tile-meta">
      <span class="tile-index">${String(index).padStart(2, '0')}</span>
      <span class="tile-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
      <button class="tile-menu-btn" data-action="tile-more" title="More actions" aria-label="More actions for ${escapeHtml(item.name)}">${svgIcon('more', 16)}</button>
    </div>
  </div>`;
}

function setupGridObserver() {
  if (gridObserver) {
    gridObserver.disconnect();
    gridObserver = null;
  }
  if (typeof IntersectionObserver === 'undefined') return null;
  gridObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        const el = en.target;
        if (en.isIntersecting) {
          el._visible = true;
          if (el._renderedStamp !== el._targetStamp) scheduleTileRender(el.dataset.id, el);
        } else {
          el._visible = false;
        }
      }
    },
    { root: elGridScroll, rootMargin: '500px 0px' },
  );
  return gridObserver;
}

function renderGrid() {
  const hasItems = !!(store.project && store.itemCount > 0);
  const ws = view === 'workspace';
  elEmpty.classList.toggle('hidden', !ws || hasItems || !store.project);
  elGrid.classList.toggle('hidden', !ws || !hasItems);
  if (gridObserver) {
    gridObserver.disconnect();
    gridObserver = null;
  }
  tileEls.clear();
  if (!ws || !hasItems) {
    elGrid.innerHTML = '';
    return;
  }

  const scrollTop = elGridScroll.scrollTop;
  let index = 0;
  const sections = store.project.sections;
  const html = sections
    .map((sec, si) => {
      const items = sec.itemIds.map((id) => store.project.items[id]).filter(Boolean);
      const tiles = items.map((it) => tileHtml(it, ++index)).join('');
      const renameTitle = 'Click to rename section';
      return `<section class="section" data-section="${sec.id}">
        <div class="section-head">
          <h2 class="section-name" data-action="section-rename" title="${renameTitle}">${escapeHtml(sec.name)}</h2>
          <span class="section-count">${items.length} image${items.length === 1 ? '' : 's'}</span>
          <div class="section-actions">
            <button class="btn ghost sm" data-action="section-select" title="Select every image in this section">${svgIcon('check', 14)}<span class="btn-label-wide">Select</span></button>
            <button class="icon-btn only-narrow" data-action="section-more" title="Section options" aria-label="Options for ${escapeHtml(sec.name)}">${svgIcon('more', 18)}</button>
            <button class="icon-btn sm" data-action="section-up" title="Move section up" ${si === 0 ? 'disabled' : ''}>${svgIcon('arrowUp', 15)}</button>
            <button class="icon-btn sm" data-action="section-down" title="Move section down" ${si === sections.length - 1 ? 'disabled' : ''}>${svgIcon('arrowDown', 15)}</button>
            <button class="icon-btn sm" data-action="section-export" title="Export this section as ZIP">${svgIcon('download', 15)}</button>
            ${sections.length > 1 ? `<button class="icon-btn sm danger" data-action="section-delete" title="Remove section (images move to a neighbouring section)">${svgIcon('trash', 15)}</button>` : ''}
          </div>
        </div>
        <div class="tiles">
          ${tiles}
          <button class="tile-add" data-action="section-add" title="Add images to this section">${svgIcon('plus', 22)}<span>Add images</span></button>
        </div>
      </section>`;
    })
    .join('');

  elGrid.innerHTML = html;
  elGridScroll.scrollTop = scrollTop;

  const observer = setupGridObserver();
  for (const el of elGrid.querySelectorAll('.tile')) {
    const id = el.dataset.id;
    const item = store.project.items[id];
    tileEls.set(id, el);
    el._renderedStamp = undefined;
    el._targetStamp = getStamp(id);
    el._visible = false;
    if (item) updateTileState(el, item);
    if (observer) observer.observe(el);
    else {
      el._visible = true;
      scheduleTileRender(id, el);
    }
  }
}

function updateTileSelection() {
  for (const [id, el] of tileEls) {
    const selected = store.selection.has(id);
    el.classList.toggle('selected', selected);
    el.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
}

/* ============================================================ Selection bar */
function renderSelectionBar() {
  let bar = $('selectionBar');
  const n = store.selection.size;
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'selectionBar';
    bar.className = 'selection-bar hidden';
    document.body.appendChild(bar);
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sel]');
      if (btn) handleSelectionAction(btn.dataset.sel);
    });
  }
  if (n === 0) selectMode = false;
  updateTabbar();
  if (view !== 'workspace' || !store.project || n === 0 || activeOverlay || editorOpen()) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span class="sel-count"><b>${n}</b> selected</span>
    <button class="btn accent" data-sel="apply-all" title="Copy background, placement, layers and adjustments from the first selected image to every other image">${svgIcon('duplicate', 14)}<span class="lbl">Apply all</span></button>
    <button class="btn" data-sel="copy" title="Copy the look of the first selected image">${svgIcon('copy', 14)}<span class="lbl">Copy</span></button>
    <button class="btn" data-sel="paste" title="Paste the copied edits onto the selected images" ${store.clipboard ? '' : 'disabled'}>${svgIcon('paste', 14)}<span class="lbl">Paste</span></button>
    <span class="sep"></span>
    <button class="btn" data-sel="recut" title="Cut out the selected images again with the on-device model">${svgIcon('scissors', 14)}<span class="lbl">Redo cut-out</span></button>
    <button class="btn" data-sel="duplicate" title="Duplicate the first selected image (Ctrl+D)">${svgIcon('duplicate', 14)}<span class="lbl">Duplicate</span></button>
    <button class="btn" data-sel="look" title="Open a large preview">${svgIcon('expand', 14)}<span class="lbl">Look</span></button>
    <button class="btn" data-sel="clear" title="Clear selection (Esc)">${svgIcon('close', 14)}<span>Clear</span></button>
    <button class="btn danger" data-sel="delete" title="Delete selected images (Delete)">${svgIcon('trash', 14)}<span class="lbl">Delete</span></button>`;
}

function deleteSelected() {
  const n = store.selection.size;
  if (!n) return;
  store.deleteItems([...store.selection]);
  toast(`Deleted ${n} image${n === 1 ? '' : 's'}${undoHint}`, 'info', 2600);
}

function handleSelectionAction(action) {
  const first = store.firstSelected;
  if (!first) return;
  switch (action) {
    case 'apply-all': {
      const n = store.applyEditsToAll();
      if (n > 0) toast(`Applied the look to ${n} image${n === 1 ? '' : 's'}${undoHint}`, 'success');
      else toast('Add more images first — there is nothing else to apply the look to.', 'info');
      renderInspector();
      break;
    }
    case 'copy':
      if (store.copyEdits()) {
        toast(`Copied edits from “${first.name}”`, 'success', 2000);
        renderSelectionBar();
        renderInspector();
      }
      break;
    case 'paste': {
      const n = store.pasteEdits();
      if (n > 0) toast(`Pasted edits onto ${n} image${n === 1 ? '' : 's'}`, 'success', 2200);
      else toast('Select target images first', 'warning');
      renderInspector();
      break;
    }
    case 'recut':
      redoCutouts([...store.selection]);
      break;
    case 'duplicate':
      store.duplicateItem(first.id);
      toast('Duplicated image', 'success', 1600);
      break;
    case 'look':
      openFocusModal(first.id);
      break;
    case 'clear':
      store.clearSelection();
      break;
    case 'delete':
      deleteSelected();
      break;
  }
}

/* ============================================================ Phone: tab bar + editor sheet */
let selectMode = false; // after a long press, taps add to / remove from the selection

function updateTabbar() {
  const n = store.itemCount;
  const all = n > 0 && store.selection.size === n;
  const tabs = [
    ['projects', 'folder', 'Projects', false],
    ['add', 'plus', 'Add', false],
    ['edit', 'sliders', 'Edit', !n],
    ['select', all ? 'close' : 'check', all ? 'Clear' : 'Select all', !n],
    ['export', 'download', 'Export', !n],
  ];
  const html = tabs
    .map(([id, icon, label, off]) => `<button data-tabbar="${id}" ${off ? 'disabled' : ''}>${svgIcon(icon, 22)}<span>${label}</span></button>`)
    .join('');
  if (tabbar._html !== html) tabbar.innerHTML = tabbar._html = html;
}

function handleTabbar(id) {
  if (id === 'projects') showProjects();
  else if (id === 'add') openImportMenu(tabbar.querySelector('[data-tabbar="add"]'));
  else if (id === 'edit') openEditor();
  else if (id === 'export') openExportModal();
  else if (id === 'select') {
    if (store.selection.size === store.itemCount) store.clearSelection();
    else store.selectAll();
  }
}

function editorOpen() {
  return compactQuery.matches && inspector.classList.contains('open');
}

function openEditor() {
  if (!store.itemCount) {
    toast('Add a photo first', 'info');
    return;
  }
  if (!store.selection.size) store.selectItem(store.allItemsInOrder()[0].id);
  inspector.classList.add('open');
  document.body.classList.add('editing');
  renderSelectionBar();
  refreshStage();
}

function closeEditor() {
  if (!inspector.classList.contains('open')) return;
  document.activeElement?.blur?.(); // commits a text field that is being edited
  inspector.classList.remove('open');
  document.body.classList.remove('editing');
  stage.querySelector('.stage-canvas').replaceChildren();
  renderSelectionBar();
  for (const [id, el] of tileEls) if (el._visible) scheduleTileRender(id, el);
}

let stageBusy = false;
let stageDirty = false;
/** Live preview above the sheet. Renders one at a time, always ending on the latest state. */
async function refreshStage() {
  stageDirty = true;
  if (stageBusy) return;
  stageBusy = true;
  while (stageDirty) {
    stageDirty = false;
    const item = store.firstSelected;
    if (!editorOpen() || !item) break;
    const n = store.selection.size;
    stage.querySelector('.stage-label').textContent =
      item.status === 'processing' ? 'Cutting out…' : n > 1 ? `Editing ${n} photos` : item.name;
    try {
      const canvas = await renderItem(item, store.getBlob, { maxDim: 1000 });
      if (editorOpen()) stage.querySelector('.stage-canvas').replaceChildren(canvas);
    } catch {
      stage.querySelector('.stage-canvas').replaceChildren();
    }
  }
  stageBusy = false;
}

/** Android back button. Returns false when the app should go to the background. */
function goBack() {
  if (editingCutout()) {
    cutoutEditor.cancelTool();
    return true;
  }
  if (openMenuEl) closeMenu();
  else if (activeOverlay) (activeOverlay.requestClose || closeOverlay)();
  else if (editorOpen()) closeEditor();
  else if (view === 'workspace' && store.selection.size) store.clearSelection();
  else if (view === 'workspace') showProjects();
  else return false;
  return true;
}

function bindPhoneGestures() {
  tabbar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tabbar]');
    if (btn) handleTabbar(btn.dataset.tabbar);
  });
  stage.addEventListener('click', closeEditor);
  compactQuery.addEventListener('change', closeEditor);

  // Swipe the sheet header down to close it.
  let swipeY = null;
  inspector.addEventListener('touchstart', (e) => {
    swipeY = e.target.closest('.insp-head') ? e.touches[0].clientY : null;
  }, { passive: true });
  inspector.addEventListener('touchmove', (e) => {
    if (swipeY !== null && e.touches[0].clientY - swipeY > 50) {
      swipeY = null;
      closeEditor();
    }
  }, { passive: true });

  // Long-press a photo to start selecting several.
  let press = null;
  let swallowClick = false;
  const cancelPress = () => {
    clearTimeout(press?.timer);
    press = null;
  };
  elGrid.addEventListener('pointerdown', (e) => {
    swallowClick = false;
    cancelPress();
    const tile = e.target.closest('.tile');
    if (e.pointerType === 'mouse' || !tile || e.target.closest('[data-action]')) return;
    press = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        press = null;
        swallowClick = true;
        selectMode = true;
        haptic();
        if (!store.selection.has(tile.dataset.id)) store.selectItem(tile.dataset.id, { toggle: true });
      }, 420),
    };
  });
  elGrid.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress();
  });
  for (const type of ['pointerup', 'pointercancel']) elGrid.addEventListener(type, cancelPress);
  elGrid.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopImmediatePropagation();
  }, true);
  elGrid.addEventListener('contextmenu', (e) => {
    if (isTouch && e.target.closest('.tile')) e.preventDefault();
  });
}

/* ============================================================ Inspector */
let renderedTab = null;
function renderInspector() {
  if (!store.selection.size) closeEditor();
  const oldBody = $('inspBody');
  const scrollTop = oldBody && renderedTab === activeTab ? oldBody.scrollTop : 0;
  const tabsLeft = inspector.querySelector('.insp-tabs')?.scrollLeft || 0;
  renderedTab = activeTab;
  buildInspector();
  if ($('inspBody')) $('inspBody').scrollTop = scrollTop;
  const tabs = inspector.querySelector('.insp-tabs');
  if (tabs) tabs.scrollLeft = tabsLeft;
}

function buildInspector() {
  if (view !== 'workspace' || !store.project) {
    inspector.innerHTML = '';
    return;
  }
  const sel = store.selectedItems;
  if (!sel.length) {
    inspector.innerHTML = `<div class="insp-empty">
      <div class="big-icon">${svgIcon('sliders', 26)}</div>
      <h3>Nothing selected</h3>
      <p>Select an image to change its background, layout, shadow, layers and more. Edits apply to every selected image.</p>
      <button class="btn sm soft" data-insp="select-all">${svgIcon('check', 14)} Select all images</button>
    </div>`;
    return;
  }
  const item = sel[0];
  const count = sel.length;
  const title = count > 1 ? `${count} images selected` : item.name;
  inspector.innerHTML = `<div class="insp-head">
      <div style="min-width:0;flex:1 1 auto">
        <div class="insp-title">${escapeHtml(title)}</div>
        <div class="insp-sub">${count > 1 ? 'Edits apply to every selected image' : 'Changes save automatically'}</div>
      </div>
      <button class="icon-btn only-narrow" data-insp="close-inspector" title="Close panel">${svgIcon('close', 18)}</button>
    </div>
    <div class="insp-tabs" role="tablist">
      ${TABS.map(([k, l, ic]) => `<button class="insp-tab ${activeTab === k ? 'active' : ''}" data-tab="${k}" role="tab" aria-selected="${activeTab === k}">${svgIcon(ic, 18)}<span>${l}</span></button>`).join('')}
    </div>
    <div class="insp-body" id="inspBody"></div>`;
  renderInspBody();
}

function renderInspBody() {
  const body = document.getElementById('inspBody');
  if (!body) return;
  const item = store.firstSelected;
  if (!item) return;
  const doc = item.doc;
  if (activeTab === 'background') {
    body.innerHTML = backgroundTabHtml(doc);
  } else if (activeTab === 'layout') {
    body.innerHTML = layoutTabHtml(item, doc);
    bindLayoutTab(body);
  } else if (activeTab === 'adjust') {
    body.innerHTML = adjustTabHtml(doc);
    bindAdjustTab(body);
  } else if (activeTab === 'shadow') {
    body.innerHTML = shadowTabHtml(doc);
    bindShadowTab(body);
  } else if (activeTab === 'layers') {
    body.innerHTML = layersTabHtml(item, doc);
    bindLayersTab(body);
  } else if (activeTab === 'ai') {
    body.innerHTML = aiTabHtml();
    bindAiTab(body);
  }
}

/* ------------------------------------------------ Background tab */
function swatchHtml(preset, bg) {
  const active = isPresetActive(bg, preset);
  let cls = 'swatch-fill';
  let style = '';
  if (preset.bg.type === 'color') {
    const c = preset.bg.color;
    if ((c[3] ?? 1) === 0) cls += ' checker';
    else style = `background:rgb(${c[0]},${c[1]},${c[2]})`;
  } else if (preset.bg.type === 'gradient') {
    style = `background:linear-gradient(180deg, rgb(${preset.bg.from.join(',')}), rgb(${preset.bg.to.join(',')}))`;
  }
  const label = shortPresetLabel(preset.label);
  return `<div class="swatch-item">
    <button class="swatch-btn ${active ? 'active' : ''}" data-preset="${preset.id}" title="${escapeHtml(preset.label)}" aria-label="${escapeHtml(preset.label)}" aria-pressed="${active}">
      <span class="${cls}" style="${style}"></span>
    </button>
    <div class="swatch-label" title="${escapeHtml(preset.label)}">${escapeHtml(label)}</div>
  </div>`;
}

function backgroundTabHtml(doc) {
  const bg = doc.background || {};
  const group = (key, label, first) => {
    const list = BG_PRESETS.filter((p) => p.group === key);
    return `<div class="panel-title" style="margin-top:${first ? '0' : '14px'}">${label}</div>
      <div class="swatches">${list.map((p) => swatchHtml(p, bg)).join('')}</div>`;
  };
  return `<div class="panel-section">
      ${group('essentials', 'Essentials', true)}
      ${group('studio', 'Studio', false)}
    </div>
    <div class="panel-section">
      <div class="panel-title">Custom background</div>
      <div class="input-row">
        <button class="btn soft sm ${bg.type === 'original' ? 'active-soft' : ''}" data-insp="bg-original" style="flex:1">${svgIcon('image', 14)} Original photo</button>
        <button class="btn soft sm ${bg.type === 'image' ? 'active-soft' : ''}" data-insp="bg-image" style="flex:1">${svgIcon('upload', 14)} Upload image</button>
      </div>
      <div class="input-row" style="margin-top:8px">
        <input type="color" id="bgColorPick" class="color-input" value="${currentColorHex(bg)}" title="Pick a custom colour" aria-label="Custom background colour">
        <button class="btn sm" data-insp="bg-color-apply" style="flex:1">Apply colour</button>
      </div>
      <button class="btn ghost sm" data-insp="set-default-bg" style="margin-top:8px;width:100%">${svgIcon('layers', 14)} Use as background for new imports</button>
      <p class="hint">Transparent backgrounds export as PNG. “Original photo” keeps the full photo instead of the cut-out subject. Clicking any swatch applies it to every selected image.</p>
    </div>`;
}

/* ------------------------------------------------ Layout tab */
function layoutTabHtml(item, doc) {
  const pl = doc.placement || { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false };
  const os = doc.outputSize || { type: 'original' };
  const isCenter = pl.type !== 'original';
  const dims = item.sourceDims || { width: 1080, height: 1080 };
  const inset = pl.insetPct ?? 4;
  const rot = pl.rotation || 0;
  const customW = os.type === 'custom' ? os.width : dims.width;
  const customH = os.type === 'custom' ? os.height : dims.height;
  const box = item.cutoutBox && item.sourceDims ? subjectBoxSize(item) : null;
  const sizeHint =
    os.type === 'subjectBox'
      ? `Crops the canvas to the subject's bounding box (${item.cutoutBox && item.sourceDims ? `${box.width} × ${box.height} px` : 'available after the cut-out finishes'}).`
      : `Keeps each photo's own pixel size (${dims.width} × ${dims.height} px for this image).`;
  return `<div class="panel-section">
      <div class="panel-title">${svgIcon('layout', 14)} Placement</div>
      <div class="seg" style="margin-bottom:10px">
        <button data-insp="placement-center" class="${isCenter ? 'active' : ''}">Center</button>
        <button data-insp="placement-original" class="${!isCenter ? 'active' : ''}">Original</button>
      </div>
      <div class="slider-row">
        <div class="field-label"><span>Inset / padding</span><span class="val" id="plInsetVal">${inset}%</span></div>
        <input type="range" id="plInset" min="0" max="30" step="0.5" value="${inset}" ${isCenter ? '' : 'disabled'}>
      </div>
      <div class="seg" style="margin-bottom:10px">
        <button data-insp="placement-fit" class="${pl.mode !== 'fill' ? 'active' : ''}">Fit</button>
        <button data-insp="placement-fill" class="${pl.mode === 'fill' ? 'active' : ''}">Fill</button>
      </div>
      <div class="slider-row">
        <div class="field-label"><span>Rotation</span><span class="val" id="plRotVal">${rot}°</span></div>
        <input type="range" id="plRot" min="-180" max="180" step="1" value="${rot}">
      </div>
      <div class="input-row">
        <button class="btn soft sm ${pl.flipH ? 'active-soft' : ''}" data-insp="flip-h" style="flex:1">${svgIcon('flip', 14)} Flip horizontal</button>
        <button class="btn ghost sm" data-insp="reset-placement" style="flex:1">Reset placement</button>
      </div>
    </div>
    <div class="panel-section">
      <div class="panel-title">${svgIcon('expand', 14)} Output size</div>
      <div class="seg" style="margin-bottom:10px">
        <button data-insp="size-original" class="${os.type === 'original' ? 'active' : ''}">Original</button>
        <button data-insp="size-subject" class="${os.type === 'subjectBox' ? 'active' : ''}">Subject box</button>
        <button data-insp="size-custom" class="${os.type === 'custom' ? 'active' : ''}">Custom</button>
      </div>
      ${
        os.type === 'custom'
          ? `<div class="input-row">
              <input class="input" id="outW" type="number" min="64" max="8192" step="1" value="${Math.round(customW)}" aria-label="Output width">
              <span class="input-suffix">×</span>
              <input class="input" id="outH" type="number" min="64" max="8192" step="1" value="${Math.round(customH)}" aria-label="Output height">
              <span class="input-suffix">px</span>
            </div>`
          : `<p class="hint" style="margin-top:0">${sizeHint}</p>`
      }
      <p class="hint">Output size is the canvas each image is composed on. A fixed custom size keeps a batch consistent for marketplaces.</p>
    </div>`;
}

function bindDocRange(body, id, apply, fmt) {
  const el = body.querySelector('#' + id);
  if (!el) return;
  const out = body.querySelector('#' + id + 'Val');
  const show = () => {
    if (out) out.textContent = fmt(+el.value);
  };
  show();
  el.addEventListener('input', () => {
    store.beginTx();
    apply(+el.value);
    show();
  });
  el.addEventListener('change', () => {
    if (store._txSnapshot) store.endTx();
  });
}

function bindActiveRange(body, id, apply, fmt) {
  const el = body.querySelector('#' + id);
  if (!el) return;
  const out = body.querySelector('#' + id + 'Val');
  const show = () => {
    if (out) out.textContent = fmt(+el.value);
  };
  show();
  el.addEventListener('input', () => {
    store.beginTx();
    apply(+el.value);
    show();
  });
  el.addEventListener('change', () => {
    if (store._txSnapshot) store.endTx();
  });
}

function bindDocColor(body, id, apply) {
  const el = body.querySelector('#' + id);
  if (!el) return;
  el.addEventListener('input', () => {
    store.beginTx();
    apply(el.value);
  });
  el.addEventListener('change', () => {
    if (store._txSnapshot) store.endTx();
  });
}

function bindLayoutTab(body) {
  bindDocRange(
    body,
    'plInset',
    (v) =>
      store.updateSelectedDocs(
        (doc) => {
          doc.placement = { ...(doc.placement || {}), insetPct: v };
        },
        { history: false },
      ),
    (v) => `${v}%`,
  );
  bindDocRange(
    body,
    'plRot',
    (v) =>
      store.updateSelectedDocs(
        (doc) => {
          doc.placement = { ...(doc.placement || {}), rotation: v };
        },
        { history: false },
      ),
    (v) => `${v}°`,
  );
  const outW = body.querySelector('#outW');
  const outH = body.querySelector('#outH');
  if (outW && outH) {
    const applySize = () => {
      const w = clamp(Math.round(+outW.value || 0), 64, 8192);
      const h = clamp(Math.round(+outH.value || 0), 64, 8192);
      outW.value = w;
      outH.value = h;
      store.updateSelectedDocs((doc) => {
        doc.outputSize = { type: 'custom', width: w, height: h };
      });
    };
    outW.addEventListener('change', applySize);
    outH.addEventListener('change', applySize);
  }
}

/* ------------------------------------------------ Adjust tab */
function adjustTabHtml(doc) {
  const a = doc.adjust || { brightness: 0, contrast: 0, saturation: 0, blur: 0 };
  const row = (id, label, min, max, step, val, fmt) => `<div class="slider-row">
      <div class="field-label"><span>${label}</span><span class="val" id="${id}Val">${fmt(val)}</span></div>
      <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">
    </div>`;
  return `<div class="panel-section">
      <div class="panel-title">${svgIcon('sliders', 14)} Image adjustments</div>
      ${row('adjBrightness', 'Brightness', -100, 100, 1, a.brightness || 0, (v) => `${v > 0 ? '+' : ''}${v}`)}
      ${row('adjContrast', 'Contrast', -100, 100, 1, a.contrast || 0, (v) => `${v > 0 ? '+' : ''}${v}`)}
      ${row('adjSaturation', 'Saturation', -100, 100, 1, a.saturation || 0, (v) => `${v > 0 ? '+' : ''}${v}`)}
      ${row('adjBlur', 'Blur', 0, 20, 0.5, a.blur || 0, (v) => `${v}`)}
      <button class="btn ghost sm" data-insp="reset-adjust" style="width:100%;margin-top:4px">Reset adjustments</button>
      <p class="hint">Adjustments are applied to the whole composite (background, subject and layers) when previewing and exporting.</p>
    </div>`;
}

function bindAdjustTab(body) {
  const bind = (id, field) =>
    bindDocRange(
      body,
      id,
      (v) =>
        store.updateSelectedDocs(
          (doc) => {
            doc.adjust = { ...(doc.adjust || {}), [field]: v };
          },
          { history: false },
        ),
      (v) => `${v > 0 ? '+' : ''}${v}`,
    );
  bind('adjBrightness', 'brightness');
  bind('adjContrast', 'contrast');
  bind('adjSaturation', 'saturation');
  bindDocRange(
    body,
    'adjBlur',
    (v) =>
      store.updateSelectedDocs(
        (doc) => {
          doc.adjust = { ...(doc.adjust || {}), blur: v };
        },
        { history: false },
      ),
    (v) => `${v}`,
  );
}

/* ------------------------------------------------ Shadow tab */
function shadowTabHtml(doc) {
  const sh = doc.shadow || { type: 'none', intensity: 35, blur: 18, dx: 0, dy: 12 };
  const type = sh.type || 'none';
  const dis = type === 'none' ? 'disabled' : '';
  const row = (id, label, min, max, step, val, fmt) => `<div class="slider-row">
      <div class="field-label"><span>${label}</span><span class="val" id="${id}Val">${fmt(val)}</span></div>
      <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}" ${dis}>
    </div>`;
  return `<div class="panel-section">
      <div class="panel-title">${svgIcon('shadow', 14)} Drop shadow style</div>
      <div class="seg" style="margin-bottom:12px">
        <button data-insp="shadow-none" class="${type === 'none' ? 'active' : ''}">None</button>
        <button data-insp="shadow-soft" class="${type === 'soft' ? 'active' : ''}">Soft</button>
        <button data-insp="shadow-hard" class="${type === 'hard' ? 'active' : ''}">Hard</button>
        <button data-insp="shadow-floating" class="${type === 'floating' ? 'active' : ''}">Floating</button>
      </div>
      ${row('shIntensity', 'Intensity', 0, 100, 1, sh.intensity ?? 35, (v) => `${v}%`)}
      ${row('shBlur', 'Softness', 0, 60, 1, sh.blur ?? 18, (v) => `${v}px`)}
      ${row('shDx', 'Offset X', -60, 60, 1, sh.dx ?? 0, (v) => `${v}px`)}
      ${row('shDy', 'Offset Y', -60, 60, 1, sh.dy ?? 12, (v) => `${v}px`)}
      <button class="btn ghost sm" data-insp="reset-shadow" style="width:100%;margin-top:4px">Reset shadow</button>
      <div class="warn-box" style="margin-top:10px">AI Shadow is approximated here with live canvas drop shadows (soft / hard / floating). A production build can swap in a depth-aware shadow model behind the same settings.</div>
    </div>`;
}

function bindShadowTab(body) {
  const bind = (id, field, fmt) =>
    bindDocRange(
      body,
      id,
      (v) =>
        store.updateSelectedDocs(
          (doc) => {
            doc.shadow = { ...(doc.shadow || { type: 'none', intensity: 35, blur: 18, dx: 0, dy: 12 }), [field]: v };
          },
          { history: false },
        ),
      fmt,
    );
  bind('shIntensity', 'intensity', (v) => `${v}%`);
  bind('shBlur', 'blur', (v) => `${v}px`);
  bind('shDx', 'dx', (v) => `${v}px`);
  bind('shDy', 'dy', (v) => `${v}px`);
}

/* ------------------------------------------------ Layers tab */
function layersTabHtml(item, doc) {
  const layers = doc.layers || [];
  const active = store.activeLayer;
  const list = [...layers]
    .reverse()
    .map(
      (l) => `<div class="layer-item ${active && active.id === l.id ? 'active' : ''}" data-layer-id="${l.id}" title="Click to select this layer">
        <span class="licon">${svgIcon(layerIcon(l), 14)}</span>
        <span class="lname">${escapeHtml(l.name || layerTypeName(l))}</span>
        <span class="ltype">${escapeHtml(layerTypeName(l))}</span>
      </div>`,
    )
    .join('');
  return `<div class="panel-section">
      <div class="panel-title">Add layer</div>
      <div class="tool-grid">
        <button class="tool-btn" data-insp="add-text">${svgIcon('text', 18)}Text</button>
        <button class="tool-btn" data-insp="add-rect">${svgIcon('layout', 18)}Rectangle</button>
        <button class="tool-btn" data-insp="add-ellipse">${svgIcon('shapes', 18)}Ellipse</button>
        <button class="tool-btn" data-insp="add-star">${svgIcon('sparkles', 18)}Star</button>
        <button class="tool-btn" data-insp="add-image">${svgIcon('image', 18)}Image</button>
        <button class="tool-btn" data-insp="paste-edits" ${store.clipboard ? '' : 'disabled'}>${svgIcon('paste', 18)}Paste edits</button>
      </div>
      <p class="hint">Layers are added to every selected image and drawn over the cut-out subject. They travel with the look when you apply edits to other images.</p>
    </div>
    <div class="panel-section">
      <div class="panel-title"><span>Layers</span><span>${layers.length}</span></div>
      ${
        layers.length
          ? `<div class="layer-list">${list}</div>`
          : `<p class="hint" style="margin-top:0">No layers yet on this image.</p>`
      }
      ${active ? activeLayerHtml(active) : layers.length ? `<p class="hint">Select a layer above to edit its properties.</p>` : ''}
    </div>`;
}

function activeLayerHtml(layer) {
  const x = layer.x ?? 0.5;
  const y = layer.y ?? 0.5;
  const rot = layer.rot || 0;
  const op = layer.opacity ?? 1;
  const slider = (id, label, min, max, step, val, fmt, extra = '') => `<div class="slider-row">
      <div class="field-label"><span>${label}</span><span class="val" id="${id}Val">${fmt(val)}</span></div>
      <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}" ${extra}>
    </div>`;
  let specific = '';
  if (layer.type === 'text') {
    const fonts = ['Inter', 'Georgia', 'Arial', 'Impact', 'Courier New', 'Times New Roman'];
    const align = layer.align || 'center';
    specific = `<div class="field"><label>Text</label><textarea class="input" id="lyText" rows="2" spellcheck="false">${escapeHtml(layer.text ?? '')}</textarea></div>
      <div class="field"><label>Font</label><select class="input" id="lyFont">${fonts.map((f) => `<option value="${f}" ${f === (layer.font || 'Inter') ? 'selected' : ''}>${f}</option>`).join('')}</select></div>
      <div class="field">
        <div class="input-row">
          <button class="btn soft sm ${layer.bold ? 'active-soft' : ''}" data-insp="toggle-bold" style="flex:1;font-weight:800">B</button>
          <button class="btn soft sm ${layer.italic ? 'active-soft' : ''}" data-insp="toggle-italic" style="flex:1;font-style:italic;font-family:Georgia,serif">I</button>
        </div>
      </div>
      <div class="field"><label>Alignment</label>
        <div class="seg">
          <button data-insp="align-left" class="${align === 'left' ? 'active' : ''}">Left</button>
          <button data-insp="align-center" class="${align === 'center' ? 'active' : ''}">Center</button>
          <button data-insp="align-right" class="${align === 'right' ? 'active' : ''}">Right</button>
        </div>
      </div>
      ${slider('lySize', 'Font size', 0.02, 0.25, 0.005, layer.size ?? 0.08, (v) => `${(v * 100).toFixed(1)}%`)}
      <div class="field"><label>Colour</label><div class="input-row"><input type="color" id="lyColor" class="color-input" value="${layer.color || '#111111'}"><span class="hint" style="margin:0">Hex ${escapeHtml(layer.color || '#111111')}</span></div></div>
      ${slider('lySpacing', 'Letter spacing', -0.05, 0.3, 0.01, layer.letterSpacing ?? 0, (v) => `${v.toFixed(2)}em`)}
      ${slider('lyLineHeight', 'Line height', 0.8, 2, 0.05, layer.lineHeight ?? 1.15, (v) => `${(+v).toFixed(2)}`)}`;
  } else if (layer.type === 'shape') {
    specific = `<div class="field"><label>Fill colour</label><div class="input-row"><input type="color" id="lyFill" class="color-input" value="${layer.fill || '#2563eb'}"><span class="hint" style="margin:0">Hex ${escapeHtml(layer.fill || '#2563eb')}</span></div></div>
      ${slider('lyW', 'Width', 0.05, 1, 0.01, layer.w ?? 0.28, (v) => `${Math.round(v * 100)}%`)}
      ${slider('lyH', 'Height', 0.05, 1, 0.01, layer.h ?? 0.28, (v) => `${Math.round(v * 100)}%`)}`;
    if (layer.shape === 'rectangle') {
      specific += slider('lyRadius', 'Corner radius', 0, 0.5, 0.01, layer.radius ?? 0.12, (v) => `${Math.round(v * 100)}%`);
    } else if (layer.shape === 'star') {
      specific += slider('lyPoints', 'Points', 3, 12, 1, layer.points ?? 5, (v) => `${v}`);
      specific += slider('lyInner', 'Inner radius', 0.2, 0.9, 0.01, layer.innerRatio ?? 0.45, (v) => v.toFixed(2));
    }
  } else if (layer.type === 'image') {
    specific = slider('lyW', 'Width', 0.05, 1, 0.01, layer.w ?? 0.25, (v) => `${Math.round(v * 100)}%`);
  }
  return `<div class="panel-section" style="border-top:1px solid var(--line);padding-top:14px">
      <div class="panel-title">
        <span>Edit ${escapeHtml(layerTypeName(layer))} layer</span>
        <span style="display:flex;gap:2px">
          <button class="icon-btn sm" data-insp="layer-up" title="Bring forward">${svgIcon('arrowUp', 14)}</button>
          <button class="icon-btn sm" data-insp="layer-down" title="Send backward">${svgIcon('arrowDown', 14)}</button>
          <button class="icon-btn sm danger" data-insp="layer-delete" title="Delete layer">${svgIcon('trash', 14)}</button>
        </span>
      </div>
      ${specific}
      <div class="panel-title" style="margin-top:14px">Position &amp; opacity</div>
      ${slider('lyX', 'Horizontal position', 0, 1, 0.005, x, (v) => `${Math.round(v * 100)}%`)}
      ${slider('lyY', 'Vertical position', 0, 1, 0.005, y, (v) => `${Math.round(v * 100)}%`)}
      ${slider('lyRot', 'Rotation', -180, 180, 1, rot, (v) => `${v}°`)}
      ${slider('lyOpacity', 'Opacity', 0, 1, 0.01, op, (v) => `${Math.round(v * 100)}%`)}
    </div>`;
}

function bindLayersTab(body) {
  const text = body.querySelector('#lyText');
  if (text) {
    text.addEventListener('input', () => {
      store.beginTx();
      store.updateActiveLayer({ text: text.value }, { history: false });
    });
    text.addEventListener('change', () => {
      if (store._txSnapshot) store.endTx();
    });
  }
  const font = body.querySelector('#lyFont');
  if (font) font.addEventListener('change', () => store.updateActiveLayer({ font: font.value }));

  bindActiveRange(body, 'lySize', (v) => store.updateActiveLayer({ size: v }, { history: false }), (v) => `${(v * 100).toFixed(1)}%`);
  bindActiveRange(body, 'lySpacing', (v) => store.updateActiveLayer({ letterSpacing: v }, { history: false }), (v) => `${v.toFixed(2)}em`);
  bindActiveRange(body, 'lyLineHeight', (v) => store.updateActiveLayer({ lineHeight: v }, { history: false }), (v) => v.toFixed(2));
  bindActiveRange(body, 'lyW', (v) => store.updateActiveLayer({ w: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);
  bindActiveRange(body, 'lyH', (v) => store.updateActiveLayer({ h: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);
  bindActiveRange(body, 'lyRadius', (v) => store.updateActiveLayer({ radius: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);
  bindActiveRange(body, 'lyPoints', (v) => store.updateActiveLayer({ points: v }, { history: false }), (v) => `${v}`);
  bindActiveRange(body, 'lyInner', (v) => store.updateActiveLayer({ innerRatio: v }, { history: false }), (v) => v.toFixed(2));
  bindActiveRange(body, 'lyX', (v) => store.updateActiveLayer({ x: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);
  bindActiveRange(body, 'lyY', (v) => store.updateActiveLayer({ y: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);
  bindActiveRange(body, 'lyRot', (v) => store.updateActiveLayer({ rot: v }, { history: false }), (v) => `${v}°`);
  bindActiveRange(body, 'lyOpacity', (v) => store.updateActiveLayer({ opacity: v }, { history: false }), (v) => `${Math.round(v * 100)}%`);

  bindActiveColor(body, 'lyColor', (v) => store.updateActiveLayer({ color: v }, { history: false }));
  bindActiveColor(body, 'lyFill', (v) => store.updateActiveLayer({ fill: v }, { history: false }));
}

function bindActiveColor(body, id, apply) {
  const el = body.querySelector('#' + id);
  if (!el) return;
  el.addEventListener('input', () => {
    store.beginTx();
    apply(el.value);
  });
  el.addEventListener('change', () => {
    if (store._txSnapshot) store.endTx();
  });
}

/* ------------------------------------------------ AI tab */
function aiTabHtml() {
  const chips = ['Marble counter', 'Wooden table', 'Beach at sunset', 'Studio pastel', 'Dark bokeh'];
  const recent = loadRecentBackgrounds();
  return `<div class="panel-section">
      <div class="panel-title">${svgIcon('sparkles', 14)} AI Backgrounds</div>
      <div class="note-box">Offline demo: scenes are painted in your browser from the prompt &amp; seed — no API key needed. Swap <code>generateScenes()</code> in <code>js/ai.js</code> for a real generation endpoint later.</div>
      <div class="field" style="margin-top:10px">
        <label for="aiPrompt">Describe the background</label>
        <textarea class="input" id="aiPrompt" rows="2" placeholder="e.g. beige marble counter with soft morning light">${escapeHtml(aiState.prompt)}</textarea>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        ${chips.map((c) => `<button class="btn ghost sm chip" data-insp="ai-chip" data-value="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
      </div>
      <button class="btn primary block" data-insp="ai-generate" ${aiState.loading ? 'disabled' : ''}>${
        aiState.loading
          ? '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Generating…'
          : `${svgIcon('sparkles', 15)} Generate 2 backgrounds`
      }</button>
      ${
        aiState.candidates.length
          ? `<div class="ai-candidates">${aiState.candidates
              .map(
                (c) =>
                  `<button class="ai-candidate" data-ai-cand="${c.id}" title="Apply this background to the selection"><img alt="Generated background for: ${escapeHtml(c.prompt)}" src="${c.dataUrl}"><span>Apply to selection</span></button>`,
              )
              .join('')}</div>
            <p class="hint">Seeds ${aiState.candidates.map((c) => c.seed).join(' · ')}. Click a candidate to apply it to the selected image(s); each candidate is a procedural scene generated from your prompt.</p>`
          : `<p class="hint">Two candidates are generated per prompt with random seeds. Apply one to the selected image(s); it becomes their background layer and can be undone.</p>`
      }
    </div>
    <div class="panel-section">
      <div class="panel-title">Recent backgrounds</div>
      ${
        recent.length
          ? `<div class="recent-row">${recent
              .map(
                (r) =>
                  `<button class="recent-item" data-ai-recent="${r.id}" title="${escapeHtml(r.prompt || 'Background')}"><img alt="${escapeHtml(r.prompt || 'Recent background')}" src="${r.dataUrl}"></button>`,
              )
              .join('')}</div>`
          : `<p class="hint" style="margin-top:0">Backgrounds you apply show up here (stored on this device).</p>`
      }
    </div>
    <div class="panel-section">
      <div class="panel-title">${svgIcon('duplicate', 14)} Apply the look</div>
      <div class="input-row">
        <button class="btn soft sm" data-insp="copy-edits" style="flex:1">${svgIcon('copy', 14)} Copy edits</button>
        <button class="btn soft sm" data-insp="paste-edits" style="flex:1" ${store.clipboard ? '' : 'disabled'}>${svgIcon('paste', 14)} Paste edits</button>
      </div>
      <button class="btn primary sm block" data-insp="apply-all" style="margin-top:8px">${svgIcon('duplicate', 14)} Apply this look to all images</button>
      <p class="hint">Copies background, placement, output size, shadow, adjustments and layers from the first selected image to every other image. Each image keeps its own photo, and one undo step reverts everything.</p>
    </div>`;
}

function bindAiTab(body) {
  const prompt = body.querySelector('#aiPrompt');
  if (prompt) {
    prompt.addEventListener('input', () => {
      aiState.prompt = prompt.value;
    });
    prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        generateAi(prompt.value);
      }
    });
  }
}

async function generateAi(prompt) {
  const p = String(prompt || '').trim();
  if (!p) {
    toast('Describe the background you want first — e.g. “marble counter”', 'warning');
    return;
  }
  if (aiState.loading) return;
  aiState.prompt = p;
  aiState.loading = true;
  aiState.candidates = [];
  if (activeTab === 'ai') renderInspBody();
  try {
    const cands = await generateScenes(p, 2);
    for (const c of cands) aiBlobById.set(c.id, c.blob);
    aiState.candidates = cands;
  } catch (e) {
    toast('Background generation failed: ' + (e?.message || e), 'danger');
  }
  aiState.loading = false;
  if (activeTab === 'ai') renderInspBody();
}

function applyBackgroundToSelection(bg, message) {
  const n = store.selectedItems.length;
  if (!n) {
    toast('Select at least one image first', 'warning');
    return false;
  }
  store.applyBackground(bg);
  if (message) toast(message.replace('{n}', `${n} image${n === 1 ? '' : 's'}`), 'success', 2400);
  renderInspector();
  return true;
}

function applyAiCandidate(cand) {
  const blob = cand.blob || aiBlobById.get(cand.id);
  if (!blob) return;
  const blobId = store.putBlob(blob);
  const bg = { type: 'image', blobId, name: `AI: ${cand.prompt}`, ai: true, prompt: cand.prompt, seed: cand.seed };
  if (!store.selectedItems.length) {
    toast('Select at least one image first', 'warning');
    return;
  }
  store.applyBackground(bg);
  rememberBackground({ id: cand.id, prompt: cand.prompt, seed: cand.seed, dataUrl: cand.dataUrl });
  const n = store.selectedItems.length;
  toast(`Applied AI background to ${n} image${n === 1 ? '' : 's'}`, 'success', 2400);
  renderInspector();
  return bg;
}

function applyRecentBackground(id) {
  const r = loadRecentBackgrounds().find((x) => x.id === id);
  if (!r) return;
  if (!store.selectedItems.length) {
    toast('Select at least one image first', 'warning');
    return;
  }
  const blob = dataUrlToBlob(r.dataUrl);
  const blobId = store.putBlob(blob);
  store.applyBackground({ type: 'image', blobId, name: `AI: ${r.prompt}`, ai: true, prompt: r.prompt, seed: r.seed });
  const n = store.selectedItems.length;
  toast(`Applied AI background to ${n} image${n === 1 ? '' : 's'}`, 'success', 2400);
  renderInspector();
}

/* ------------------------------------------------ Inspector actions */
async function handleInspAction(action, btn) {
  const item = store.firstSelected;
  const needSel = () => {
    if (!item) {
      toast('Select an image first', 'warning');
      return false;
    }
    return true;
  };
  switch (action) {
    case 'select-all':
      store.selectAll();
      return;
    case 'close-inspector':
      closeEditor();
      return;
    case 'bg-original':
      if (!needSel()) return;
      store.applyBackground({ type: 'original' });
      renderInspector();
      return;
    case 'bg-image':
      if (!needSel()) return;
      bgImageInput.click();
      return;
    case 'bg-color-apply': {
      if (!needSel()) return;
      const hex = document.querySelector('#bgColorPick')?.value || '#ffffff';
      store.applyBackground({ type: 'color', color: hexToRgba(hex, 1), presetId: null });
      renderInspector();
      return;
    }
    case 'set-default-bg': {
      if (!needSel()) return;
      store.setDefaultBackground(deepClone(item.doc.background));
      toast('New imports will start with this background', 'success', 2400);
      renderInspector();
      return;
    }
    case 'placement-center':
      if (!needSel()) return;
      store.setPlacement({ type: 'center' });
      renderInspector();
      return;
    case 'placement-original':
      if (!needSel()) return;
      store.setPlacement({ type: 'original' });
      renderInspector();
      return;
    case 'placement-fit':
      if (!needSel()) return;
      store.setPlacement({ mode: 'fit' });
      renderInspector();
      return;
    case 'placement-fill':
      if (!needSel()) return;
      store.setPlacement({ mode: 'fill' });
      renderInspector();
      return;
    case 'flip-h':
      if (!needSel()) return;
      store.setPlacement({ flipH: !item.doc.placement?.flipH });
      renderInspector();
      return;
    case 'reset-placement':
      if (!needSel()) return;
      store.resetPlacement();
      renderInspector();
      return;
    case 'size-original':
      if (!needSel()) return;
      store.setOutputSize({ type: 'original' });
      renderInspector();
      return;
    case 'size-subject':
      if (!needSel()) return;
      store.setOutputSize({ type: 'subjectBox' });
      renderInspector();
      return;
    case 'size-custom': {
      if (!needSel()) return;
      const d = item.sourceDims || { width: 1080, height: 1080 };
      const cur = item.doc.outputSize || {};
      store.setOutputSize({ type: 'custom', width: cur.width || d.width, height: cur.height || d.height });
      renderInspector();
      return;
    }
    case 'reset-adjust':
      if (!needSel()) return;
      store.updateSelectedDocs((doc) => {
        doc.adjust = { brightness: 0, contrast: 0, saturation: 0, blur: 0 };
      });
      toast('Adjustments reset', 'info', 1600);
      renderInspector();
      return;
    case 'shadow-none':
    case 'shadow-soft':
    case 'shadow-hard':
    case 'shadow-floating': {
      if (!needSel()) return;
      const type = action.slice('shadow-'.length);
      store.setShadow({ type });
      renderInspector();
      return;
    }
    case 'reset-shadow':
      if (!needSel()) return;
      store.setShadow({ type: 'none', intensity: 35, blur: 18, dx: 0, dy: 12 });
      renderInspector();
      return;
    case 'add-text':
      if (!needSel()) return;
      store.addLayer(defaultTextLayer());
      activeTab = 'layers';
      renderInspector();
      return;
    case 'add-rect':
    case 'add-ellipse':
    case 'add-star': {
      if (!needSel()) return;
      const shape = action === 'add-rect' ? 'rectangle' : action === 'add-ellipse' ? 'ellipse' : 'star';
      store.addLayer(defaultShapeLayer(shape));
      activeTab = 'layers';
      renderInspector();
      return;
    }
    case 'add-image':
      if (!needSel()) return;
      layerImageInput.click();
      return;
    case 'layer-up':
      if (!needSel()) return;
      store.moveActiveLayer(1);
      return;
    case 'layer-down':
      if (!needSel()) return;
      store.moveActiveLayer(-1);
      return;
    case 'layer-delete':
      if (!needSel()) return;
      store.deleteActiveLayer();
      return;
    case 'toggle-bold': {
      const l = store.activeLayer;
      if (!l) return;
      store.updateActiveLayer({ bold: !l.bold });
      renderInspector();
      return;
    }
    case 'toggle-italic': {
      const l = store.activeLayer;
      if (!l) return;
      store.updateActiveLayer({ italic: !l.italic });
      renderInspector();
      return;
    }
    case 'align-left':
    case 'align-center':
    case 'align-right': {
      const l = store.activeLayer;
      if (!l) return;
      store.updateActiveLayer({ align: action.slice('align-'.length) });
      renderInspector();
      return;
    }
    case 'ai-generate':
      generateAi(aiState.prompt || document.getElementById('aiPrompt')?.value || '');
      return;
    case 'ai-chip': {
      const prompt = btn?.dataset.value || '';
      aiState.prompt = prompt;
      generateAi(prompt);
      return;
    }
    case 'copy-edits':
      if (!needSel()) return;
      store.copyEdits();
      toast('Copied edits', 'success', 1800);
      renderSelectionBar();
      renderInspector();
      return;
    case 'paste-edits': {
      const n = store.pasteEdits();
      if (n > 0) toast(`Pasted edits onto ${n} image${n === 1 ? '' : 's'}`, 'success', 2200);
      else toast('Select target images first', 'warning');
      renderInspector();
      return;
    }
    case 'apply-all': {
      const n = store.applyEditsToAll();
      if (n > 0) toast(`Applied the look to ${n} image${n === 1 ? '' : 's'}${undoHint}`, 'success');
      else toast('Add more images first — there is nothing else to apply the look to.', 'info');
      renderInspector();
      return;
    }
  }
}

/* ============================================================ Store events */
function onStoreChange(e) {
  const d = e.detail || {};
  if (view !== 'workspace') {
    updateTopbar();
    renderSelectionBar();
    return;
  }
  if (!store.project) {
    renderGrid();
    renderInspector();
    updateTopbar();
    renderSelectionBar();
    return;
  }
  const partialOnly = d.structure && Array.isArray(d.ids) && d.ids.length > 0 && !d.selection;
  if (d.structure && !partialOnly) {
    renderGrid();
    renderInspector();
  } else {
    if (d.ids) markTilesDirty(d.ids);
    if (d.selection) {
      updateTileSelection();
      renderInspector();
    }
    if (d.panel) renderInspector();
  }
  updateTopbar();
  renderSelectionBar();
  if (editorOpen()) refreshStage();
}

/* ============================================================ Views */
function applyView() {
  const ws = view === 'workspace';
  projectsScreen.classList.toggle('hidden', ws);
  $('main').classList.toggle('hidden', !ws);
  dropOverlay.classList.add('hidden');
  dragDepth = 0;
  closeEditor();
  document.body.dataset.view = view;
  if (!ws) renderProjects();
  updateTopbar();
  if (ws) {
    renderGrid();
    renderInspector();
  }
  renderSelectionBar();
}

function renderProjects() {
  const projects = store.projects || [];
  const cards = projects
    .map((rec) => {
      const count = Object.keys(rec.state?.items || {}).length;
      const thumb = rec.thumbnail
        ? `<img alt="" src="${rec.thumbnail}">`
        : `<span class="ph">${svgIcon('image', 36)}</span>`;
      return `<article class="project-card" data-project="${rec.id}" tabindex="0" role="button" aria-label="Open ${escapeHtml(rec.name || 'Untitled batch')}">
        <div class="project-thumb">${thumb}</div>
        <button class="icon-btn sm pc-menu" data-proj-menu="${rec.id}" title="Project options" aria-label="Project options">${svgIcon('more', 15)}</button>
        <div class="project-card-body">
          <div style="min-width:0;flex:1">
            <div class="pc-name">${escapeHtml(rec.name || 'Untitled batch')}</div>
            <div class="pc-meta">${count} image${count === 1 ? '' : 's'} · edited ${timeAgo(rec.updatedAt)}</div>
          </div>
        </div>
      </article>`;
    })
    .join('');
  projectsScreen.innerHTML = `<div class="projects-inner">
      <div class="projects-head">
        <div>
          <h1>Batch projects</h1>
          <p>Continue where you left off — projects and photos are stored on this device.</p>
        </div>
        <button class="btn primary" id="projNew">${svgIcon('plus', 16)} New batch</button>
      </div>
      ${
        projects.length
          ? `<div class="projects-grid">${cards}</div>`
          : `<div class="projects-empty">${svgIcon('folderOpen', 40)}<h2>No projects yet</h2><p>Create a batch and import a few product photos to get started.</p><button class="btn primary" id="projNew2">${svgIcon('plus', 16)} New batch</button></div>`
      }
      <p class="projects-foot">Nothing leaves this device: photos, edits and thumbnails are stored locally.</p>
    </div>`;
  projectsScreen.querySelectorAll('#projNew, #projNew2').forEach((b) => b.addEventListener('click', newBatchFromProjects));
}

async function newBatchFromProjects() {
  await store.createProject('Untitled batch');
  view = 'workspace';
  applyView();
}

async function openProjectFromCard(id) {
  const ok = await store.openProject(id);
  if (!ok) {
    toast('That project could not be opened — it may have been deleted.', 'danger');
    await store.loadProjects();
    renderProjects();
    return;
  }
  view = 'workspace';
  applyView();
}

async function showProjects() {
  if (view === 'projects') return;
  closeOverlay();
  view = 'projects';
  store.closeProject(); // persists the open project, clears URL ?projectId=
  await store.loadProjects();
  applyView();
}

function openProjectMenu(anchor, id) {
  const rec = store.projects.find((p) => p.id === id);
  openMenu(anchor, [
    { label: 'Open', icon: 'folderOpen', action: () => openProjectFromCard(id) },
    {
      label: 'Rename…',
      icon: 'edit',
      action: () =>
        openInputModal({
          title: 'Rename project',
          label: 'Project name',
          initial: rec?.name || '',
          confirmLabel: 'Rename',
          onSave: async (v) => {
            await store.renameProjectById(id, v);
            renderProjects();
            updateTopbar();
            toast('Project renamed', 'success', 1800);
          },
        }),
    },
    { sep: true },
    {
      label: 'Delete project',
      icon: 'trash',
      danger: true,
      action: () =>
        openConfirmModal({
          title: 'Delete project?',
          message: `“${rec?.name || 'Untitled batch'}” and its locally stored images will be removed from this device. This cannot be undone.`,
          confirmLabel: 'Delete project',
          onConfirm: async () => {
            await store.deleteProject(id);
            renderProjects();
            updateTopbar();
            toast('Project deleted', 'info', 2200);
          },
        }),
    },
  ]);
}

/* ============================================================ Menus, modals & overlays */
function closeMenu() {
  if (openMenuEl) {
    openMenuEl.remove();
    openMenuEl = null;
    document.removeEventListener('pointerdown', onDocPointerMenu, true);
  }
}

function onDocPointerMenu(e) {
  if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu();
}

function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  for (const it of items) {
    if (it.sep) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.className = `menu-item ${it.danger ? 'danger' : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.disabled = !!it.disabled;
    btn.innerHTML = `${it.icon ? svgIcon(it.icon, 15) : '<span style="width:15px"></span>'}<span>${escapeHtml(it.label)}</span>`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      it.action?.();
    });
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = Math.min(window.innerWidth - mw - 8, Math.max(8, r.right - mw));
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  openMenuEl = menu;
  setTimeout(() => document.addEventListener('pointerdown', onDocPointerMenu, true), 0);
}

function openOverlay(html, { dismissible = true, onClose = null } = {}) {
  closeOverlay();
  closeMenu();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = html;
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop && activeOverlay?.dismissible) closeOverlay();
  });
  modalRoot.appendChild(backdrop);
  activeOverlay = { el: backdrop, dismissible, onClose };
  renderSelectionBar();
  return backdrop;
}

function closeOverlay() {
  if (!activeOverlay) return;
  const { el, onClose } = activeOverlay;
  activeOverlay = null;
  el.remove();
  try {
    onClose?.();
  } catch {
    /* ignore */
  }
  renderSelectionBar();
}

function openInputModal({ title, label, initial = '', placeholder = '', confirmLabel = 'Save', onSave }) {
  const overlay = openOverlay(`<div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" style="max-width:420px">
      <div class="modal-head"><h2>${escapeHtml(title)}</h2></div>
      <div class="modal-body">
        <div class="field" style="margin-bottom:0">
          <label for="inputModalField">${escapeHtml(label)}</label>
          <input class="input" id="inputModalField" type="text" maxlength="120" value="${escapeHtml(initial)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false">
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="inputModalCancel">Cancel</button>
        <button class="btn primary" id="inputModalOk">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>`);
  const field = overlay.querySelector('#inputModalField');
  const submit = () => {
    const v = field.value.trim();
    if (!v) {
      field.focus();
      return;
    }
    closeOverlay();
    onSave?.(v);
  };
  overlay.querySelector('#inputModalOk').onclick = submit;
  overlay.querySelector('#inputModalCancel').onclick = () => closeOverlay();
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  setTimeout(() => {
    field.focus();
    field.select();
  }, 0);
}

function openConfirmModal({ title, message, confirmLabel = 'Confirm', onConfirm, danger = true }) {
  const overlay = openOverlay(`<div class="modal" role="dialog" aria-modal="true" style="max-width:430px">
      <div class="modal-head"><h2>${escapeHtml(title)}</h2></div>
      <div class="modal-body"><p style="margin:0;color:var(--ink-2);line-height:1.55">${escapeHtml(message)}</p></div>
      <div class="modal-foot">
        <button class="btn ghost" id="cfCancel">Cancel</button>
        <button class="btn ${danger ? 'danger-solid' : 'primary'}" id="cfOk">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>`);
  overlay.querySelector('#cfCancel').onclick = () => closeOverlay();
  overlay.querySelector('#cfOk').onclick = () => {
    closeOverlay();
    onConfirm?.();
  };
}

/* ------------------------------------------------ Focus / quick-look modal */
function openFocusModal(id = null) {
  const ids = store.allItemsInOrder().map((i) => i.id);
  if (!ids.length) return;
  focusedItemId = id && ids.includes(id) ? id : ids[0];
  renderFocusOverlay();
}

function renderFocusOverlay() {
  const ids = store.allItemsInOrder().map((i) => i.id);
  const item = store.project?.items[focusedItemId];
  if (!item || !ids.length) {
    closeOverlay();
    return;
  }
  const overlay = openOverlay(
    `<div class="modal wide" role="dialog" aria-modal="true" aria-label="Quick look">
      <div class="modal-head">
        <h2>Quick look</h2>
        <button class="icon-btn sm" id="fkClose" title="Close (Esc)">${svgIcon('close', 16)}</button>
      </div>
      <div class="modal-body">
        <div class="focus-stage" id="focusStage"><span class="spinner"></span></div>
        <div class="focus-nav">
          <button class="btn sm soft" id="fkPrev">← Previous</button>
          <span class="fname" id="fkName">${escapeHtml(item.name)}</span>
          <button class="btn sm soft" id="fkNext">Next →</button>
        </div>
        <p class="hint" style="text-align:center">Preview of the current edits. Use Export for full-resolution files.</p>
      </div>
    </div>`,
    {
      onClose: () => {
        focusRenderToken++;
      },
    },
  );
  overlay.querySelector('#fkClose').onclick = () => closeOverlay();
  overlay.querySelector('#fkPrev').onclick = () => {
    const i = ids.indexOf(focusedItemId);
    focusedItemId = ids[(i - 1 + ids.length) % ids.length];
    renderFocusOverlay();
  };
  overlay.querySelector('#fkNext').onclick = () => {
    const i = ids.indexOf(focusedItemId);
    focusedItemId = ids[(i + 1) % ids.length];
    renderFocusOverlay();
  };
  drawFocus();
}

async function drawFocus() {
  const token = ++focusRenderToken;
  const item = store.project?.items[focusedItemId];
  if (!item) return;
  try {
    const canvas = await renderItem(item, store.getBlob, { maxDim: 1000 });
    if (token !== focusRenderToken) return;
    const stage = document.getElementById('focusStage');
    if (!stage) return;
    stage.innerHTML = '';
    stage.appendChild(canvas);
  } catch {
    if (token !== focusRenderToken) return;
    const stage = document.getElementById('focusStage');
    if (stage) stage.innerHTML = '<span class="hint">Could not render this image.</span>';
  }
}

/* ------------------------------------------------ Export modal */
function openExportModal({ sectionId = null } = {}) {
  const proj = store.project;
  if (!proj) return;
  if (store.itemCount === 0) {
    toast('Add some images before exporting', 'info');
    return;
  }
  const total = store.itemCount;
  const selN = store.selection.size;
  const sec = sectionId ? proj.sections.find((s) => s.id === sectionId) : null;
  const fmtOpts = [
    ['auto', 'Auto (PNG if transparent, else JPG)'],
    ['png', 'PNG (keeps transparency)'],
    ['jpg', 'JPG (transparent areas turn white)'],
    ['webp', 'WebP'],
  ];
  const upOpts = [
    [1, '1× (original resolution)'],
    [2, '2× upscale'],
    [3, '3× upscale'],
    [4, '4× upscale'],
  ];
  const phone = !!native || isTouch;
  const defaultName = proj.name === 'Untitled batch' || !proj.name ? 'photoroom-batch' : proj.name;
  let escHandler = null;
  const overlay = openOverlay(
    `<div class="modal" role="dialog" aria-modal="true" aria-label="Export batch">
      <div class="modal-head">
        <h2>Export images</h2>
        <button class="icon-btn sm" id="exClose" title="Close">${svgIcon('close', 16)}</button>
      </div>
      <div class="modal-body">
        <div class="export-summary">${svgIcon('download', 18)}<span>Renders every image with its current background, layers and adjustments${phone ? '.' : ', then packs the files into one ZIP archive.'}</span></div>
        <div class="field">
          <label for="exName">${phone ? 'Name' : 'ZIP / folder name'}</label>
          <input class="input" id="exName" type="text" maxlength="80" value="${escapeHtml(defaultName)}" autocomplete="off">
        </div>
        <div class="field ${phone ? '' : 'hidden'}">
          <label for="exPack">Export as</label>
          <select class="input" id="exPack">
            <option value="images" ${phone ? 'selected' : ''}>Separate images</option>
            <option value="zip" ${phone ? '' : 'selected'}>One ZIP file</option>
          </select>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="exFormat">Format</label>
            <select class="input" id="exFormat">${fmtOpts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label for="exUpscale">Upscale</label>
            <select class="input" id="exUpscale">${upOpts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
          </div>
        </div>
        <div class="field">
          <label for="exTarget">Images to export</label>
          <select class="input" id="exTarget">
            ${sec ? `<option value="section" selected>Section: ${escapeHtml(sec.name)} (${sec.itemIds.length})</option>` : ''}
            <option value="all" ${sec ? '' : 'selected'}>All images in batch (${total})</option>
            ${selN ? `<option value="selected">Selected images (${selN})</option>` : ''}
          </select>
        </div>
        <p class="hint" style="margin-top:2px">File names come from the image names in the grid. 2–4× upscaling enlarges the image with high-quality resampling, up to 4096 px. Keep the app open while large batches render.</p>
        <div class="progress-wrap hidden" id="exProgress">
          <div class="progress-track"><div class="progress-fill" id="exFill"></div></div>
          <div class="progress-text"><span class="pt-name" id="exStep">Starting…</span><span id="exPct">0%</span></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="exCancel">Cancel</button>
        <button class="btn primary" id="exStart">${svgIcon('download', 15)} ${phone ? 'Export' : 'Export ZIP'}</button>
      </div>
    </div>`,
    {
      dismissible: false,
      onClose: () => {
        if (escHandler) window.removeEventListener('keydown', escHandler, true);
      },
    },
  );
  const q = (id) => overlay.querySelector('#' + id);
  let running = false;
  let cancelled = false;
  const closeBtn = q('exClose');
  const cancelBtn = q('exCancel');
  const startBtn = q('exStart');

  const requestClose = () => {
    if (running) {
      cancelled = true;
      cancelBtn.disabled = true;
      closeBtn.disabled = true;
      q('exStep').textContent = 'Cancelling…';
    } else {
      closeOverlay();
    }
  };
  activeOverlay.requestClose = requestClose;
  closeBtn.onclick = requestClose;
  cancelBtn.onclick = requestClose;
  escHandler = (e) => {
    if (e.key === 'Escape' && activeOverlay?.el === overlay) {
      e.preventDefault();
      e.stopPropagation();
      requestClose();
    }
  };
  window.addEventListener('keydown', escHandler, true);

  const setProgress = (pct, step) => {
    q('exFill').style.width = `${clamp(pct, 0, 100).toFixed(1)}%`;
    q('exPct').textContent = `${Math.round(clamp(pct, 0, 100))}%`;
    q('exStep').textContent = step;
  };

  startBtn.onclick = async () => {
    if (running) return;
    const target = q('exTarget').value;
    let ids;
    if (target === 'selected') ids = [...store.selection];
    else if (target === 'section' && sec) ids = sec.itemIds.slice();
    else ids = store.allItemsInOrder().map((i) => i.id);
    if (!ids.length) {
      toast('Nothing to export', 'warning');
      return;
    }
    running = true;
    cancelled = false;
    startBtn.disabled = true;
    closeBtn.disabled = true;
    cancelBtn.textContent = 'Cancel export';
    q('exProgress').classList.remove('hidden');
    const folderName = q('exName').value.trim() || 'batch';
    const format = q('exFormat').value;
    const upscale = +q('exUpscale').value || 1;
    const pack = q('exPack').value;
    const allowSleep = await keepAwake();
    setProgress(1, `Preparing ${ids.length} image${ids.length === 1 ? '' : 's'}…`);
    try {
      const res = await store.exportItems(
        { ids, folderName, format, upscale, pack },
        (p) => {
          if (p.phase === 'render') {
            const pct = (p.current / Math.max(1, p.total)) * 90;
            if (p.state === 'rendering') setProgress(pct, `Rendering ${Math.min(p.current + 1, p.total)} of ${p.total} — ${p.name}`);
            else setProgress(pct, `Rendered ${p.current} of ${p.total} — ${p.name}`);
          } else if (p.phase === 'zip') {
            setProgress(90 + (p.current / Math.max(1, p.total)) * 10, `Packing ZIP ${p.current}/${p.total}…`);
          }
        },
        () => cancelled,
      );
      running = false;
      closeOverlay();
      if (phone) {
        openExportReady(res);
      } else {
        await saveFiles(res.files, res.name);
        toast(`Exported ${res.count} image${res.count === 1 ? '' : 's'} → ${res.files[0].name}`, 'success', 4400);
      }
      if (res.failed > 0) toast(`${res.failed} image${res.failed === 1 ? '' : 's'} could not be rendered and were skipped.`, 'warning', 5200);
    } catch (e) {
      running = false;
      if (e instanceof CancelError || e?.name === 'CancelError') {
        closeOverlay();
        toast('Export cancelled', 'info', 2200);
        return;
      }
      console.error('Export failed', e);
      startBtn.disabled = false;
      closeBtn.disabled = false;
      cancelBtn.textContent = 'Close';
      setProgress(0, `Export failed: ${e?.message || e}`);
      toast(`Export failed: ${e?.message || e}`, 'danger', 5000);
    } finally {
      allowSleep();
    }
  };
}

/**
 * Phones have no "downloads bar", so the finished files are offered explicitly.
 * Browsers also only allow sharing right after a tap, not after a long render.
 */
function openExportReady(res) {
  const what = res.files.length === 1 ? res.files[0].name : `${res.files.length} images`;
  const share = canShare(res.files);
  // On iPhone, a download inside a Home Screen app opens a page with no way back.
  // The share sheet already offers Save Images and Save to Files.
  const save = !share || !!native || !isIOS;
  const overlay = openOverlay(
    `<div class="modal" role="dialog" aria-modal="true" aria-label="Export ready">
      <div class="modal-head"><h2>Ready: ${escapeHtml(what)}</h2></div>
      <div class="modal-body">
        ${share ? `<button class="btn primary block" id="rdShare">${svgIcon('upload', 18)} Share${isIOS ? ' or save' : ''}</button>` : ''}
        ${save ? `<button class="btn block" id="rdSave" style="margin-top:10px">${svgIcon('download', 18)} Save to ${native ? 'device' : 'downloads'}</button>` : ''}
        <p class="hint" id="rdStatus" role="status"></p>
      </div>
      <div class="modal-foot"><button class="btn ghost" id="rdDone">Done</button></div>
    </div>`,
    { dismissible: false },
  );
  const q = (id) => overlay.querySelector('#' + id);
  const run = (job) => async () => {
    const buttons = overlay.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    q('rdStatus').textContent = 'Preparing files…';
    try {
      q('rdStatus').textContent = (await job()) || '';
    } catch (e) {
      console.error('Saving the export failed', e);
      q('rdStatus').textContent = `That did not work: ${e?.message || e}`;
    }
    buttons.forEach((b) => (b.disabled = false));
  };
  if (share) q('rdShare').onclick = run(async () => ((await shareFiles(res.files, res.name)) ? 'Shared.' : ''));
  if (save) q('rdSave').onclick = run(async () => `Saved to ${await saveFiles(res.files, res.name)}`);
  q('rdDone').onclick = () => closeOverlay();
}

/* ============================================================ Import flow */
async function handlePickedFiles(list, { targetSectionId = null } = {}) {
  if (view !== 'workspace') {
    await store.createProject('Untitled batch');
    view = 'workspace';
    applyView();
  }
  const before = noticeCount;
  const res = await store.addFiles(list, { targetSectionId });
  if (res.added > 0) {
    toast(`Added ${res.added} image${res.added === 1 ? '' : 's'} — cutting out subjects…`, 'success', 2600);
  }
  if (res.added === 0 && res.skipped > 0 && noticeCount === before) {
    toast('No supported images found (PNG, JPG, WebP, AVIF, GIF, BMP).', 'warning', 4000);
  } else if (res.added > 0 && res.skipped > 0) {
    toast(`${res.skipped} unsupported file${res.skipped === 1 ? ' was' : 's were'} skipped.`, 'info', 3200);
  }
  return res;
}

function openImportMenu(anchor) {
  const pick = (input) => () => {
    pendingSectionForImport = null;
    input.click();
  };
  openMenu(anchor, [
    { label: isTouch ? 'Choose photos' : 'Images…', icon: 'image', action: pick(fileInput) },
    ...(isTouch ? [{ label: 'Take a photo', icon: 'camera', action: pick(cameraInput) }] : []),
    ...(canPickFolder ? [{ label: 'Folder…', icon: 'folder', action: pick(folderInput) }] : []),
    { sep: true },
    { label: 'Demo images (12)', icon: 'sparkles', action: importDemo },
  ]);
}

async function importDemo() {
  if (demoBusy) return;
  demoBusy = true;
  const btn = $('emptyDemo');
  if (btn) btn.disabled = true;
  try {
    if (view !== 'workspace') {
      await store.createProject('Untitled batch');
      view = 'workspace';
      applyView();
    }
    const files = await makeDemoFiles(12);
    const res = await store.addFiles(files);
    if (res.added > 0) toast(`Added ${res.added} demo product photos — cutting out subjects…`, 'success', 2800);
  } catch (e) {
    console.error(e);
    toast(`Could not create demo images: ${e?.message || e}`, 'danger', 4200);
  } finally {
    demoBusy = false;
    if (btn) btn.disabled = false;
  }
}

function fileOfEntry(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function readDroppedItems(dt) {
  const items = Array.from(dt.items || []);
  const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) return Array.from(dt.files || []);
  const out = [];
  async function walk(entry, path) {
    if (entry.isFile) {
      try {
        const file = await fileOfEntry(entry);
        out.push({ file, rel: path + entry.name });
      } catch {
        /* unreadable entry: skip */
      }
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      // readEntries returns results in batches (max ~100 per call) until empty.
      for (;;) {
        const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch || !batch.length) break;
        for (const child of batch) await walk(child, `${path}${entry.name}/`);
      }
    }
  }
  for (const entry of entries) {
    if (entry.isFile) {
      try {
        out.push({ file: await fileOfEntry(entry), rel: '' });
      } catch {
        /* skip */
      }
    } else if (entry.isDirectory) {
      await walk(entry, '');
    }
  }
  return out;
}

/* ============================================================ Tile / section actions & menus */
async function redoCutouts(ids) {
  if (!(await reviewChoice())) return;
  const n = store.redoCutouts(ids);
  if (n) toast(`Cutting out ${n} photo${n === 1 ? '' : 's'} again`, 'info', 2600);
}

let cutoutEditor = null; // loaded on first use
const editingCutout = () => !!cutoutEditor?.toolOpen();

async function fixCutout(id) {
  const item = store.project?.items[id];
  const pid = store.project?.id;
  const source = store.getBlob(item?.sourceBlobId);
  if (!source) return;
  try {
    cutoutEditor ||= await import('./fix-cutout.js');
  } catch {
    toast('The cut-out editor could not be loaded. Check your connection and try again.', 'danger', 5000);
    return;
  }
  const res = await cutoutEditor.fixCutout(source, item.cutoutOk ? store.getBlob(item.cutoutBlobId) : null);
  if (!res) return;
  if (store.project?.id === pid && store.setManualCutout(id, res)) toast(`Cut-out updated${undoHint}`, 'success', 2600);
  else toast('This photo changed in the meantime, so the cut-out was not saved.', 'warning', 5000);
}

function openTileMenu(anchor, id) {
  const item = store.project?.items[id];
  if (!item) return;
  openMenu(anchor, [
    { label: 'Quick look', icon: 'expand', action: () => openFocusModal(id) },
    {
      label: 'Open a copy in Studio',
      icon: 'edit',
      disabled: item.status !== 'ready',
      action: async () => {
        await store.flush();
        location.href = `./studio.html?batch=${encodeURIComponent(store.project.id)}&item=${encodeURIComponent(id)}`;
      },
    },
    {
      label: 'Rename…',
      icon: 'edit',
      action: () =>
        openInputModal({
          title: 'Rename image',
          label: 'Image name (used as export file name)',
          initial: item.name,
          placeholder: 'e.g. Red shoe, front',
          confirmLabel: 'Rename',
          onSave: (v) => {
            store.renameItem(id, v);
            toast(`Renamed to “${v}”`, 'success', 1800);
          },
        }),
    },
    {
      label: 'Copy edits',
      icon: 'copy',
      action: () => {
        if (store.copyEdits(id)) {
          toast(`Copied edits from “${item.name}”`, 'success', 2000);
          renderSelectionBar();
          renderInspector();
        }
      },
    },
    {
      label: 'Paste edits here',
      icon: 'paste',
      disabled: !store.clipboard,
      action: () => {
        const n = store.pasteEdits([id]);
        if (n > 0) toast(`Pasted edits onto “${item.name}”`, 'success', 2000);
      },
    },
    { label: 'Duplicate', icon: 'duplicate', action: () => store.duplicateItem(id) },
    { label: 'Fix cut-out', icon: 'brush', disabled: item.status !== 'ready', action: () => fixCutout(id) },
    { label: 'Redo cut-out', icon: 'scissors', disabled: item.status === 'processing', action: () => redoCutouts([id]) },
    { sep: true },
    {
      label: 'Apply this look to all',
      icon: 'duplicate',
      action: () => {
        if (!store.selection.has(id)) store.selectItem(id);
        const n = store.applyEditsToAll(id);
        if (n > 0) toast(`Applied the look to ${n} image${n === 1 ? '' : 's'}${undoHint}`, 'success');
        else toast('Add more images first — there is nothing else to apply the look to.', 'info');
        renderInspector();
      },
    },
    {
      label: 'Download section as ZIP',
      icon: 'download',
      action: () => {
        const sec = store.project.sections.find((s) => s.itemIds.includes(id));
        if (sec) openExportModal({ sectionId: sec.id });
      },
    },
    { sep: true },
    {
      label: 'Delete image',
      icon: 'trash',
      danger: true,
      action: () => {
        if (!store.selection.has(id)) store.selectItem(id);
        deleteSelected();
      },
    },
  ]);
}

function openSectionMenu(anchor, sec, index) {
  const last = store.project.sections.length - 1;
  // The menu reuses the desktop buttons, which phones hide to save room.
  const press = (action) => () => anchor.parentElement.querySelector(`[data-action="${action}"]`)?.click();
  openMenu(anchor, [
    { label: 'Export section', icon: 'download', action: press('section-export') },
    { label: 'Move up', icon: 'arrowUp', disabled: index === 0, action: press('section-up') },
    { label: 'Move down', icon: 'arrowDown', disabled: index === last, action: press('section-down') },
    ...(last > 0 ? [{ sep: true }, { label: 'Remove section', icon: 'trash', danger: true, action: press('section-delete') }] : []),
  ]);
}

async function onGridClick(e) {
  if (!store.project) return;
  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    const tileEl = actionEl.closest('.tile');
    const sectionEl = actionEl.closest('.section');
    const itemId = tileEl?.dataset.id;
    const sectionId = sectionEl?.dataset.section;
    const sec = sectionId ? store.project.sections.find((s) => s.id === sectionId) : null;
    const sectionIndex = sec ? store.project.sections.indexOf(sec) : -1;

    if (action === 'tile-check') {
      e.stopPropagation();
      store.selectItem(itemId, { toggle: true });
      return;
    }
    if (action === 'tile-retry') {
      e.stopPropagation();
      store.retryItem(itemId);
      toast('Retrying cut-out…', 'info', 1800);
      return;
    }
    if (action === 'tile-more') {
      e.stopPropagation();
      // Keep an existing multi-selection; only select this tile if it is not selected yet.
      if (!store.selection.has(itemId)) store.selectItem(itemId);
      openTileMenu(actionEl, itemId);
      return;
    }
    if (action === 'section-add') {
      if (sec) {
        pendingSectionForImport = sec.id;
        fileInput.click();
      }
      return;
    }
    if (action === 'section-select') {
      if (sec) store.selectSection(sec.id);
      return;
    }
    if (action === 'section-more') {
      if (sec) openSectionMenu(actionEl, sec, sectionIndex);
      return;
    }
    if (action === 'section-up') {
      if (sec) store.moveSection(sec.id, -1);
      return;
    }
    if (action === 'section-down') {
      if (sec) store.moveSection(sec.id, 1);
      return;
    }
    if (action === 'section-export') {
      if (sec) openExportModal({ sectionId: sec.id });
      return;
    }
    if (action === 'section-delete') {
      if (sec) {
        const n = sec.itemIds.length;
        const name = sec.name;
        store.deleteSection(sec.id);
        toast(`Section “${name}” removed${n ? ` — ${n} image${n === 1 ? '' : 's'} moved to the neighbouring section` : ''}`, 'info', 3200);
      }
      return;
    }
    if (action === 'section-rename') {
      if (sec) {
        openInputModal({
          title: 'Rename section',
          label: 'Section name',
          initial: sec.name,
          placeholder: 'e.g. Summer collection',
          confirmLabel: 'Rename',
          onSave: (v) => store.renameSection(sec.id, v),
        });
      }
      return;
    }
    return;
  }

  const tile = e.target.closest('.tile');
  if (tile) {
    const id = tile.dataset.id;
    if (e.shiftKey) store.selectItem(id, { range: true });
    else if (e.ctrlKey || e.metaKey || selectMode) store.selectItem(id, { toggle: true });
    else store.selectItem(id);
    return;
  }
  // Click on empty grid area clears selection
  if (!e.target.closest('.section-head') && !e.target.closest('.tile-add') && store.selection.size) {
    store.clearSelection();
  }
}

let pendingSectionForImport = null;

/* ============================================================ Drag & drop */
let dragDepth = 0;
function isFileDrag(e) {
  return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
}

/* ============================================================ Keyboard */
function isTypingTarget(t) {
  if (!t) return false;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t.getAttribute('type') || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'color', 'file', 'button'].includes(type);
  }
  return !!t.isContentEditable;
}

/* ============================================================ Init / event wiring */
function bindEvents() {
  /* ---- store events */
  store.addEventListener('change', onStoreChange);
  store.addEventListener('saving', () => setSaveState('saving'));
  store.addEventListener('saved', () => setSaveState('saved'));
  store.addEventListener('removed', async () => {
    closeEditor();
    closeOverlay();
    await store.loadProjects();
    if (!store.project) {
      view = 'projects';
      applyView();
    }
    toast('This batch was deleted in another tab.', 'warning', 5000);
  });
  store.addEventListener('notice', (e) => {
    noticeCount++;
    const d = e.detail || {};
    toast(d.message || 'Notice', d.type || 'warning', 4400);
  });

  /* ---- topbar */
  $('brandBtn').addEventListener('click', () => {
    if (view === 'workspace') showProjects();
  });
  const nameInput = $('projectName');
  nameInput.addEventListener('change', () => {
    if (view !== 'workspace' || !store.project) return;
    const v = nameInput.value.trim();
    if (!v) {
      nameInput.value = store.project.name || '';
      return;
    }
    store.renameProject(v);
    updateTopbar();
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      nameInput.blur();
    }
  });
  $('btnUndo').addEventListener('click', () => store.undo());
  $('btnRedo').addEventListener('click', () => store.redo());
  $('btnExport').addEventListener('click', () => openExportModal());
  $('btnProjects').addEventListener('click', () => {
    if (view === 'workspace') showProjects();
    else newBatchFromProjects();
  });
  $('btnImport').addEventListener('click', (e) => {
    e.stopPropagation();
    openImportMenu($('btnImport'));
  });

  /* ---- empty state */
  $('emptyImportImages').addEventListener('click', () => {
    pendingSectionForImport = null;
    fileInput.click();
  });
  $('emptyImportFolder').addEventListener('click', () => {
    pendingSectionForImport = null;
    folderInput.click();
  });
  $('emptyDemo').addEventListener('click', importDemo);
  $('emptyCamera').addEventListener('click', () => {
    pendingSectionForImport = null;
    cameraInput.click();
  });
  $('emptyImportFolder').classList.toggle('hidden', !canPickFolder);
  $('emptyCamera').classList.toggle('hidden', !isTouch);
  // With an explicit list (no HEIC), iOS converts photos to JPG while picking.
  if (isIOS) for (const input of [fileInput, layerImageInput, bgImageInput]) input.accept = 'image/jpeg,image/png,image/webp,image/gif';
  $('installHint').classList.toggle('hidden', !showInstallHint || !!localStorage.getItem('installHintClosed'));
  $('installHintClose').addEventListener('click', () => {
    localStorage.setItem('installHintClosed', '1');
    $('installHint').classList.add('hidden');
  });
  bindPhoneGestures();
  native?.onBack(goBack);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) store.flush();
    else store.pullChanges();
  });

  /* ---- hidden file inputs */
  for (const input of [fileInput, cameraInput]) {
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      const target = pendingSectionForImport;
      pendingSectionForImport = null;
      input.value = '';
      if (files.length) await handlePickedFiles(files, { targetSectionId: target });
    });
  }
  folderInput.addEventListener('change', async () => {
    const files = Array.from(folderInput.files || []);
    folderInput.value = '';
    if (files.length) await handlePickedFiles(files);
  });
  layerImageInput.addEventListener('change', async () => {
    const file = layerImageInput.files?.[0];
    layerImageInput.value = '';
    if (!file) return;
    try {
      await store.addImageLayerFromBlob(file);
      activeTab = 'layers';
      renderInspector();
      toast(`Added image layer “${file.name}”`, 'success', 2200);
    } catch (e) {
      toast(`Could not add image layer: ${e?.message || e}`, 'danger');
    }
  });
  bgImageInput.addEventListener('change', async () => {
    const file = bgImageInput.files?.[0];
    bgImageInput.value = '';
    if (!file) return;
    if (!store.selectedItems.length) {
      toast('Select an image first', 'warning');
      return;
    }
    try {
      await store.setBackgroundImageBlob(file, file.name);
      renderInspector();
      const n = store.selectedItems.length;
      toast(`Custom background applied to ${n} image${n === 1 ? '' : 's'}`, 'success', 2400);
    } catch (e) {
      toast(`Could not apply background image: ${e?.message || e}`, 'danger');
    }
  });

  /* ---- grid click & keyboard */
  elGrid.addEventListener('click', onGridClick);
  elGrid.addEventListener('keydown', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile || e.target !== tile) return; // buttons inside a tile handle their own keys
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const id = tile.dataset.id;
      if (e.shiftKey) store.selectItem(id, { range: true });
      else if (e.ctrlKey || e.metaKey) store.selectItem(id, { toggle: true });
      else store.selectItem(id);
    }
  });
  elGrid.addEventListener('dblclick', (e) => {
    const tile = e.target.closest('.tile');
    if (tile && !e.target.closest('[data-action]')) openFocusModal(tile.dataset.id);
  });

  /* ---- inspector delegated clicks */
  inspector.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      activeTab = tab.dataset.tab;
      renderInspector();
      return;
    }
    const presetEl = e.target.closest('[data-preset]');
    if (presetEl) {
      if (!store.selectedItems.length) return;
      const p = BG_PRESETS.find((x) => x.id === presetEl.dataset.preset);
      if (p) {
        store.applyBackground({ ...deepClone(p.bg), presetId: p.id });
        renderInspector();
      }
      return;
    }
    const candEl = e.target.closest('[data-ai-cand]');
    if (candEl) {
      const c = aiState.candidates.find((x) => x.id === candEl.dataset.aiCand);
      if (c) applyAiCandidate(c);
      return;
    }
    const recentEl = e.target.closest('[data-ai-recent]');
    if (recentEl) {
      applyRecentBackground(recentEl.dataset.aiRecent);
      return;
    }
    const layerEl = e.target.closest('[data-layer-id]');
    if (layerEl) {
      store.selectLayer(layerEl.dataset.layerId);
      return;
    }
    const btn = e.target.closest('[data-insp]');
    if (btn) handleInspAction(btn.dataset.insp, btn);
  });

  /* ---- projects screen */
  projectsScreen.addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-proj-menu]');
    if (menuBtn) {
      e.stopPropagation();
      openProjectMenu(menuBtn, menuBtn.dataset.projMenu);
      return;
    }
    const card = e.target.closest('.project-card');
    if (card) openProjectFromCard(card.dataset.project);
  });
  projectsScreen.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const card = e.target.closest('.project-card');
      if (card && !e.target.closest('[data-proj-menu]')) openProjectFromCard(card.dataset.project);
    }
  });

  /* ---- drag & drop */
  window.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    if (activeOverlay || editingCutout()) return;
    dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'copy';
    } catch {
      /* ignore */
    }
  });
  window.addEventListener('dragleave', (e) => {
    if (!isFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    if (activeOverlay || editingCutout()) return;
    let items = [];
    try {
      items = await readDroppedItems(e.dataTransfer);
    } catch {
      items = Array.from(e.dataTransfer.files || []);
    }
    if (!items.length) {
      toast('No files found in the drop', 'warning');
      return;
    }
    await handlePickedFiles(items);
  });

  /* ---- keyboard shortcuts */
  window.addEventListener('keydown', (e) => {
    if (editingCutout()) {
      if (e.key === 'Escape') cutoutEditor.cancelTool();
      return;
    }
    if (e.key === 'Escape') {
      if (openMenuEl) {
        closeMenu();
        return;
      }
      if (activeOverlay) {
        if (activeOverlay.dismissible) closeOverlay();
        return;
      }
      if (store.selection.size) store.clearSelection();
      return;
    }
    if (activeOverlay) return;
    const mod = e.ctrlKey || e.metaKey;
    const typing = isTypingTarget(e.target);
    const key = e.key.toLowerCase();
    if (view === 'workspace' && mod && key === 'z') {
      if (typing) return;
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (view === 'workspace' && mod && key === 'y') {
      if (typing) return;
      e.preventDefault();
      store.redo();
      return;
    }
    if (view === 'workspace' && mod && key === 'a') {
      if (typing) return;
      e.preventDefault();
      store.selectAll();
      return;
    }
    if (view === 'workspace' && mod && key === 'd') {
      if (typing) return;
      const first = store.firstSelected;
      if (first) {
        e.preventDefault();
        store.duplicateItem(first.id);
        toast('Duplicated image', 'success', 1600);
      }
      return;
    }
    if (view === 'workspace' && (e.key === 'Delete' || e.key === 'Backspace')) {
      if (typing) return;
      if (store.selection.size) {
        e.preventDefault();
        deleteSelected();
      }
    }
  });
}

async function init() {
  setupPlatform();
  bindEvents();
  updateTopbar();
  setSaveState('saved');

  await store.claimTab({ onlyTab: !!native }); // the mobile apps have no tabs
  await store.loadProjects();
  const params = new URLSearchParams(window.location.search);
  const pid = params.get('projectId');

  let opened = false;
  if (pid) {
    try {
      opened = await store.openProject(pid);
    } catch {
      opened = false;
    }
  }

  if (opened) {
    view = 'workspace';
  } else if (store.projects.length > 0 && !params.has('new')) {
    view = 'projects';
  } else {
    await store.createProject('Untitled batch');
    view = 'workspace';
  }
  applyView();
}

init().catch((e) => {
  console.error('Failed to start app', e);
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#fff;z-index:999;padding:24px;text-align:center">
      <div><h2 style="margin:0 0 8px">Could not start the app</h2><p style="color:#6b7280;max-width:460px">${escapeHtml(e?.message || String(e))}</p></div>
    </div>`,
  );
});

// Small debugging / test hook (used by automated smoke tests via CDP).
window.__rePhotoroom = {
  store,
  get view() {
    return view;
  },
  importDemo,
  goBack,
  openExportModal,
  openFocusModal,
  setTab(tab) {
    if (TABS.some(([k]) => k === tab)) {
      activeTab = tab;
      renderInspector();
    }
  },
};
