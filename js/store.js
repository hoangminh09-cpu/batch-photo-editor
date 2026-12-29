import { uid, deepClone, debounce, escapeHtml } from './util.js';
import { db } from './db.js';
import {
  MAX_ITEMS,
  CONCURRENCY,
  defaultDoc,
  computeCutout,
  cutoutLikeOthers,
  isSupportedImage,
  renderItem,
  canvasToBlob,
  mimeForFormat,
  extForMime,
  acquireImage,
  releaseCanvas,
} from './imageproc.js';
import { createZip, uniqueNames } from './zip.js';

export class CancelError extends Error {
  constructor() {
    super('Export cancelled');
    this.name = 'CancelError';
  }
}

function cloneProject(p) {
  const copy = deepClone(p);
  delete copy.thumbnail;
  return copy;
}

function sanitizeFileName(name, fallback = 'image') {
  const s = String(name || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .trim();
  return s || fallback;
}

function baseName(fileName = '') {
  return String(fileName).replace(/\.[^.\\/]+$/, '') || 'image';
}

function parentFolder(relativePath = '') {
  const clean = String(relativePath || '').replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  parts.pop(); // file name
  return parts.join('/');
}

export class BatchStore extends EventTarget {
  constructor() {
    super();
    this.project = null;
    this.projects = [];
    this.blobs = new Map();
    this.selection = new Set();
    this.anchorId = null;
    this.activeLayerId = null;
    this.clipboard = null;
    this.past = [];
    this.future = [];
    this._txSnapshot = null;
    this._queue = [];
    this._active = 0;
    this._keptWhole = []; // ids of photos in which the model found no subject
    this._thumbTimer = null;
    this.getBlob = (id) => this.blobs.get(id) || null;
    this.scheduleSave = debounce(async () => {
      if (!this.project) return;
      this.dispatchEvent(new CustomEvent('saving'));
      await this.persist();
    }, 500);
  }

  emit(partial = {}) {
    const detail = {
      structure: false,
      ids: null,
      selection: false,
      panel: false,
      history: false,
      ...partial,
    };
    this.dispatchEvent(new CustomEvent('change', { detail }));
  }

  // ---------------------------------------------------------------- helpers
  allItemsInOrder() {
    if (!this.project) return [];
    const out = [];
    for (const sec of this.project.sections) {
      for (const id of sec.itemIds) {
        const it = this.project.items[id];
        if (it) out.push(it);
      }
    }
    return out;
  }

  get itemCount() {
    return this.allItemsInOrder().length;
  }

  get selectedItems() {
    if (!this.project) return [];
    return this.allItemsInOrder().filter((it) => this.selection.has(it.id));
  }

  get firstSelected() {
    return this.selectedItems[0] || null;
  }

  get activeLayer() {
    const item = this.firstSelected;
    if (!item || !this.activeLayerId) return null;
    return (item.doc.layers || []).find((l) => l.id === this.activeLayerId) || null;
  }

  touch() {
    if (this.project) this.project.updatedAt = new Date().toISOString();
  }

  putBlob(blob, id = uid('blob')) {
    this.blobs.set(id, blob);
    db.putBlob(id, blob).catch((e) => {
      console.warn('saving an image failed', e);
      if (this._saveWarned) return;
      this._saveWarned = true;
      this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'danger', message: 'Photos could not be saved on this device. Export your work before closing the app.' } }));
    });
    return id;
  }

  // ------------------------------------------------------------- persistence
  async persist() {
    if (!this.project) return;
    this.touch();
    const rec = {
      id: this.project.id,
      name: this.project.name,
      createdAt: this.project.createdAt,
      updatedAt: this.project.updatedAt,
      thumbnail: this.project.thumbnail || null,
      state: cloneProject(this.project),
    };
    try {
      await db.putProject(rec);
      this.dispatchEvent(new CustomEvent('saved', { detail: { id: rec.id } }));
    } catch (e) {
      console.warn('persist failed', e);
    }
  }

  async loadProjects() {
    try {
      this.projects = await db.listProjects();
    } catch {
      this.projects = [];
    }
    return this.projects;
  }

  /** Save right now: phones can kill a backgrounded app without warning. */
  flush() {
    if (this._txSnapshot) this.endTx();
    return this.persist();
  }

  scheduleThumbnail() {
    clearTimeout(this._thumbTimer);
    this._thumbTimer = setTimeout(() => this.refreshThumbnail(), 900);
  }

  async refreshThumbnail() {
    if (!this.project) return;
    const item = this.allItemsInOrder().find((it) => it.status === 'ready');
    if (!item) return;
    try {
      const projectId = this.project.id;
      const canvas = await renderItem(item, this.getBlob, { maxDim: 300 });
      if (!this.project || this.project.id !== projectId) return;
      // JPEG has no transparency: without this, see-through areas turn black.
      const ctx = canvas.getContext('2d');
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#f1f2f4';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.project.thumbnail = canvas.toDataURL('image/jpeg', 0.72);
      this.scheduleSave();
    } catch {
      /* ignore thumbnail errors */
    }
  }

  async createProject(name = 'Untitled batch') {
    if (this.project) await this.persist();
    const now = new Date().toISOString();
    this.project = {
      id: uid('prj'),
      name,
      createdAt: now,
      updatedAt: now,
      thumbnail: null,
      sections: [{ id: uid('sec'), name: 'Section 1', itemIds: [] }],
      items: {},
      defaultBackground: { type: 'color', color: [0, 0, 0, 0] },
    };
    this.selection.clear();
    this.anchorId = null;
    this.activeLayerId = null;
    this.clipboard = null;
    this.past = [];
    this.future = [];
    this._txSnapshot = null;
    await this.persist();
    this._syncUrl();
    this.emit({ structure: true, selection: true, panel: true, history: true });
    return this.project;
  }

  async openProject(id) {
    if (this.project && this.project.id !== id) await this.persist();
    let rec = null;
    try {
      rec = await db.getProject(id);
    } catch {
      rec = null;
    }
    if (!rec) return false;
    this.project = deepClone(rec.state);
    this.project.thumbnail = rec.thumbnail || null;
    this.selection.clear();
    this.anchorId = null;
    this.activeLayerId = null;
    this.clipboard = null;
    this.past = [];
    this.future = [];
    this._txSnapshot = null;
    this.blobs = new Map();

    const ids = new Set();
    for (const item of Object.values(this.project.items || {})) {
      if (item.sourceBlobId) ids.add(item.sourceBlobId);
      if (item.cutoutBlobId) ids.add(item.cutoutBlobId);
      for (const layer of item.doc?.layers || []) if (layer.blobId) ids.add(layer.blobId);
      const bg = item.doc?.background;
      if (bg?.blobId) ids.add(bg.blobId);
    }
    await Promise.all(
      [...ids].map(async (bid) => {
        const blob = await db.getBlob(bid);
        if (blob) this.blobs.set(bid, blob);
      }),
    );

    // Any items left in "processing" were interrupted; let the user retry.
    for (const item of Object.values(this.project.items || {})) {
      if (item.status === 'processing') item.status = item.cutoutBlobId ? 'ready' : 'failed';
    }

    this._syncUrl();
    this.emit({ structure: true, selection: true, panel: true, history: true });
    return true;
  }

  async deleteProject(id) {
    const wasOpen = !!(this.project && this.project.id === id);
    if (wasOpen) {
      // Clear the open project first so a pending/scheduled save cannot recreate it.
      this.closeProject({ save: false });
    }
    try {
      await db.deleteProject(id);
    } catch {
      /* ignore */
    }
    await this.loadProjects();
    this.emit({ structure: true });
  }

  async renameProject(name) {
    if (!this.project) return;
    const next = String(name || '').trim();
    if (!next || next === this.project.name) return;
    this.pushHistory();
    this.project.name = next;
    this.touch();
    this.emit({ structure: false, panel: false, history: true });
    this.scheduleSave();
  }

  async renameProjectById(id, name) {
    const next = String(name || '').trim();
    if (!next) return;
    try {
      const rec = await db.getProject(id);
      if (!rec) return;
      rec.name = next;
      rec.state.name = next;
      rec.updatedAt = new Date().toISOString();
      await db.putProject(rec);
    } catch {
      /* ignore */
    }
    if (this.project && this.project.id === id) this.project.name = next;
    await this.loadProjects();
  }

  closeProject({ save = true } = {}) {
    if (save && this.project) {
      // Flush immediately: the debounced save may not have fired yet.
      this.persist();
    }
    this.project = null;
    this.selection.clear();
    this.anchorId = null;
    this.activeLayerId = null;
    this.clipboard = null;
    this.past = [];
    this.future = [];
    this._txSnapshot = null;
    this._syncUrl();
    this.emit({ structure: true, selection: true, panel: true, history: true });
  }

  _syncUrl() {
    try {
      const url = new URL(window.location.href);
      if (this.project) url.searchParams.set('projectId', this.project.id);
      else url.searchParams.delete('projectId');
      window.history.replaceState(null, '', url);
    } catch {
      /* ignore */
    }
  }

  // ----------------------------------------------------------------- history
  pushHistory() {
    if (!this.project || this._txSnapshot) return;
    this.past.push(cloneProject(this.project));
    if (this.past.length > 60) this.past.shift();
    this.future = [];
    this.emit({ history: true });
    this.scheduleSave();
  }

  beginTx() {
    if (!this.project || this._txSnapshot) return;
    this._txSnapshot = cloneProject(this.project);
  }

  endTx() {
    if (!this._txSnapshot) return;
    const snap = this._txSnapshot;
    this._txSnapshot = null;
    if (!this.project) return;
    this.past.push(snap);
    if (this.past.length > 60) this.past.shift();
    this.future = [];
    this.emit({ history: true });
    this.scheduleSave();
  }

  cancelTx() {
    this._txSnapshot = null;
  }

  canUndo() {
    return this.past.length > 0;
  }

  canRedo() {
    return this.future.length > 0;
  }

  undo() {
    if (!this.past.length || !this.project) return;
    this.future.push(cloneProject(this.project));
    const snap = this.past.pop();
    this._restore(snap);
  }

  redo() {
    if (!this.future.length || !this.project) return;
    this.past.push(cloneProject(this.project));
    const snap = this.future.pop();
    this._restore(snap);
  }

  _restore(snap) {
    const thumb = this.project.thumbnail;
    this.project = deepClone(snap);
    this.project.thumbnail = thumb;
    for (const id of [...this.selection]) if (!this.project.items[id]) this.selection.delete(id);
    if (this.activeLayerId) {
      const item = this.firstSelected;
      if (!item || !(item.doc.layers || []).some((l) => l.id === this.activeLayerId)) this.activeLayerId = null;
    }
    this.emit({ structure: true, selection: true, panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
  }

  // -------------------------------------------------------------- import flow
  async addFiles(fileList, { targetSectionId = null } = {}) {
    const raw = Array.from(fileList || []);
    // Accepts File objects or { file, rel } entries (used for drag & dropped folders).
    const entries = raw
      .map((x) => (x && x.file ? { file: x.file, rel: x.rel || '' } : { file: x, rel: (x && (x.webkitRelativePath || x.relPath)) || '' }))
      .filter((e) => e.file && isSupportedImage(e.file));
    if (!entries.length) return { added: 0, skipped: raw.length };

    if (!this.project) await this.createProject();
    const project = this.project;

    const existing = this.itemCount;
    const room = MAX_ITEMS - existing;
    if (room <= 0) {
      this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'danger', message: `Batch limit reached: up to ${MAX_ITEMS} images at once.` } }));
      return { added: 0, skipped: entries.length };
    }
    const accepted = entries.slice(0, room);
    if (entries.length > room) {
      this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'warning', message: `Only ${room} more image${room === 1 ? '' : 's'} fit: the batch limit is ${MAX_ITEMS}.` } }));
    }

    // Optional storage pressure check (best effort)
    try {
      const est = await db.storageEstimate();
      const incoming = accepted.reduce((s, e) => s + (e.file.size || 0), 0);
      if (est && est.quota && est.usage + incoming > est.quota * 0.9) {
        this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'warning', message: 'Device storage is almost full — photos may not be saved locally.' } }));
      }
    } catch {
      /* ignore */
    }

    const projectId = project.id;
    this.pushHistory();

    const created = [];
    for (const entry of accepted) {
      const file = entry.file;
      const rel = entry.rel || '';
      let section = targetSectionId ? project.sections.find((s) => s.id === targetSectionId) : null;
      if (!section && rel) {
        const folder = parentFolder(rel) || 'Imported';
        section = project.sections.find((s) => s.name === folder);
        if (!section) {
          section = { id: uid('sec'), name: folder, itemIds: [] };
          project.sections.push(section);
        }
      }
      if (!section) section = project.sections[project.sections.length - 1];

      const sourceBlobId = this.putBlob(file);
      const item = {
        id: uid('itm'),
        name: baseName(file.name),
        sectionId: section.id,
        status: 'processing',
        sourceBlobId,
        sourceDims: null,
        doc: defaultDoc(),
        cutoutBlobId: null,
        cutoutBox: null,
        cutoutOk: false,
        error: null,
      };
      item.doc.background = deepClone(project.defaultBackground || { type: 'color', color: [0, 0, 0, 0] });
      project.items[item.id] = item;
      section.itemIds.push(item.id);
      created.push(item);
    }
    // Drop the empty auto-created default section if folder sections were added
    if (project.sections.length > 1) {
      const first = project.sections[0];
      if (first.itemIds.length === 0 && first.name === 'Section 1' && accepted.some((e) => e.rel)) {
        project.sections = project.sections.filter((s) => s !== first);
      }
    }

    this.touch();
    this.emit({ structure: true, history: true });
    this.scheduleSave();

    for (const item of created) {
      this._enqueue(() => this._processItem(projectId, item.id));
    }
    return { added: created.length, skipped: raw.length - created.length };
  }

  _enqueue(job) {
    this._queue.push(job);
    this._pumpQueue();
  }

  _pumpQueue() {
    while (this._active < CONCURRENCY && this._queue.length) {
      const job = this._queue.shift();
      this._active++;
      Promise.resolve()
        .then(job)
        .catch(() => {})
        .finally(() => {
          this._active--;
          if (!this._active && !this._queue.length && this._keptWhole.length) {
            const ids = this._keptWhole;
            this._keptWhole = [];
            this._enqueue(() => this._cutCloseUps(ids));
          }
          this._pumpQueue();
        });
    }
  }

  async _processItem(projectId, itemId, ai = 'auto') {
    if (!this.project || this.project.id !== projectId) return;
    const item = this.project.items[itemId];
    if (!item) return;
    try {
      const srcBlob = this.blobs.get(item.sourceBlobId);
      if (!srcBlob) throw new Error('missing source image');
      const res = await computeCutout(srcBlob, { ai });
      if (!this.project || this.project.id !== projectId) return;
      const live = this.project.items[itemId];
      if (!live) return;
      live.sourceDims = { width: res.srcWidth, height: res.srcHeight };
      if (res.ok) {
        this._setCutout(live, res);
      } else {
        // Nothing to remove, so the whole photo is used.
        live.cutoutOk = false;
        live.cutoutBlobId = null;
        live.cutoutBox = null;
        live.cutoutCoverage = 0;
        live.cutoutMethod = null;
        this._keptWhole.push(itemId);
      }
      live.status = 'ready';
      live.error = null;
      this.emit({ ids: [itemId] });
      this.scheduleSave();
      this.scheduleThumbnail();
    } catch (e) {
      if (!this.project || this.project.id !== projectId) return;
      const live = this.project.items[itemId];
      if (!live) return;
      live.status = 'failed';
      const heic = /hei[cf]/i.test(this.blobs.get(live.sourceBlobId)?.type || '');
      live.error = heic ? 'This device cannot open HEIC photos. Convert it to JPG first.' : e?.message || 'Processing failed';
      this.emit({ ids: [itemId] });
      this.scheduleSave();
    }
  }

  _setCutout(item, res) {
    item.cutoutBlobId = this.putBlob(res.blob);
    item.cutoutBox = res.box;
    item.cutoutOk = true;
    item.cutoutCoverage = res.coverage;
    item.cutoutMethod = res.method;
  }

  /** Second try for close-ups, once the rest of the batch shows what the background looks like. */
  async _cutCloseUps(ids) {
    const pid = this.project?.id;
    let whole = 0;
    for (const id of ids) {
      const item = this.project?.items[id];
      if (!item || item.cutoutOk || item.status !== 'ready') continue;
      // The nearest photos in the section most likely show the same product and floor.
      const order = this.project.sections.find((s) => s.itemIds.includes(id))?.itemIds || [];
      const at = order.indexOf(id);
      const refs = order
        .map((other, i) => ({ item: this.project.items[other], far: Math.abs(i - at) }))
        .filter(({ item: o }) => o?.cutoutOk && ['plain', 'model'].includes(o.cutoutMethod))
        .sort((m, n) => m.far - n.far)
        .slice(0, 4)
        .map(({ item: o }) => ({ source: this.blobs.get(o.sourceBlobId), cutout: this.blobs.get(o.cutoutBlobId) }))
        .filter((r) => r.source && r.cutout);
      const res = refs.length ? await cutoutLikeOthers(this.blobs.get(item.sourceBlobId), refs).catch(() => null) : null;
      if (this.project?.id !== pid) return;
      const live = this.project.items[id];
      if (!live || live.cutoutOk || live.status !== 'ready') continue;
      if (!res?.ok) {
        whole++;
        continue;
      }
      this._setCutout(live, res);
      this.emit({ ids: [id] });
      this.scheduleSave();
      this.scheduleThumbnail();
    }
    if (whole) this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'info', message: `${whole} photo${whole === 1 ? ' has' : 's have'} no clear background to remove, so the whole photo was kept.` } }));
  }

  retryItem(itemId) {
    if (!this.project) return;
    const item = this.project.items[itemId];
    if (!item) return;
    item.status = 'processing';
    item.error = null;
    this.emit({ ids: [itemId] });
    const pid = this.project.id;
    this._enqueue(() => this._processItem(pid, itemId));
  }

  /** Cuts the photos out again with the on-device model. One undo step. */
  redoCutouts(ids) {
    const items = ids.map((id) => this.project?.items[id]).filter((i) => i && i.status !== 'processing');
    if (!items.length) return 0;
    this.pushHistory();
    for (const item of items) {
      item.status = 'processing';
      item.error = null;
    }
    this.emit({ ids: items.map((i) => i.id), history: true });
    const pid = this.project.id;
    for (const { id } of items) this._enqueue(() => this._processItem(pid, id, 'always'));
    return items.length;
  }

  // ---------------------------------------------------------------- selection
  selectItem(id, { toggle = false, range = false } = {}) {
    if (!this.project) return;
    const order = this.allItemsInOrder().map((i) => i.id);
    if (!order.includes(id)) return;
    if (range && this.anchorId && order.includes(this.anchorId)) {
      const a = order.indexOf(this.anchorId);
      const b = order.indexOf(id);
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      this.selection = new Set(order.slice(lo, hi + 1));
    } else if (toggle) {
      if (this.selection.has(id)) this.selection.delete(id);
      else this.selection.add(id);
      this.anchorId = id;
    } else {
      this.selection = new Set([id]);
      this.anchorId = id;
    }
    this.activeLayerId = null;
    this.emit({ selection: true, panel: true });
  }

  selectAll() {
    if (!this.project) return;
    this.selection = new Set(this.allItemsInOrder().map((i) => i.id));
    this.activeLayerId = null;
    this.emit({ selection: true, panel: true });
  }

  selectSection(sectionId) {
    if (!this.project) return;
    const sec = this.project.sections.find((s) => s.id === sectionId);
    if (!sec) return;
    this.selection = new Set(sec.itemIds);
    this.anchorId = sec.itemIds[0] || null;
    this.activeLayerId = null;
    this.emit({ selection: true, panel: true });
  }

  clearSelection() {
    if (!this.project) return;
    this.selection.clear();
    this.anchorId = null;
    this.activeLayerId = null;
    this.emit({ selection: true, panel: true });
  }

  // ---------------------------------------------------------- item structure
  deleteItems(ids = [...this.selection]) {
    if (!this.project || !ids.length) return;
    this.pushHistory();
    const drop = new Set(ids);
    for (const sec of this.project.sections) sec.itemIds = sec.itemIds.filter((id) => !drop.has(id));
    for (const id of drop) {
      delete this.project.items[id];
      this.selection.delete(id);
    }
    if (this.project.sections.length > 1) {
      const nonEmpty = this.project.sections.filter((s) => s.itemIds.length > 0);
      const empty = this.project.sections.filter((s) => s.itemIds.length === 0 && /^Untitled|^Imported|^Section/.test(s.name));
      if (nonEmpty.length > 0 && empty.length > 0) {
        this.project.sections = this.project.sections.filter((s) => nonEmpty.includes(s) || empty.indexOf(s) === 0);
      }
    }
    this.activeLayerId = null;
    this.touch();
    this.emit({ structure: true, selection: true, panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
  }

  duplicateItem(id) {
    if (!this.project || !this.project.items[id]) return;
    this.pushHistory();
    const src = this.project.items[id];
    const copy = deepClone(src);
    copy.id = uid('itm');
    copy.name = `${src.name} copy`;
    this.project.items[copy.id] = copy;
    const sec = this.project.sections.find((s) => s.itemIds.includes(id));
    if (sec) {
      const idx = sec.itemIds.indexOf(id);
      sec.itemIds.splice(idx + 1, 0, copy.id);
      copy.sectionId = sec.id;
    } else {
      this.project.sections[this.project.sections.length - 1].itemIds.push(copy.id);
    }
    this.touch();
    this.emit({ structure: true, history: true });
    this.scheduleSave();
  }

  renameItem(id, name) {
    if (!this.project || !this.project.items[id]) return;
    const next = String(name || '').trim();
    if (!next || next === this.project.items[id].name) return;
    this.pushHistory();
    this.project.items[id].name = next;
    this.touch();
    this.emit({ ids: [id], structure: true, history: true });
    this.scheduleSave();
  }

  // ----------------------------------------------------------------- sections
  addSection(name = 'New section') {
    if (!this.project) return;
    this.pushHistory();
    this.project.sections.push({ id: uid('sec'), name, itemIds: [] });
    this.touch();
    this.emit({ structure: true, panel: true, history: true });
    this.scheduleSave();
  }

  renameSection(sectionId, name) {
    if (!this.project) return;
    const sec = this.project.sections.find((s) => s.id === sectionId);
    const next = String(name || '').trim();
    if (!sec || !next || sec.name === next) return;
    this.pushHistory();
    sec.name = next;
    this.touch();
    this.emit({ structure: true, history: true });
    this.scheduleSave();
  }

  moveSection(sectionId, dir) {
    if (!this.project) return;
    const i = this.project.sections.findIndex((s) => s.id === sectionId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.project.sections.length) return;
    this.pushHistory();
    const arr = this.project.sections;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.touch();
    this.emit({ structure: true, history: true });
    this.scheduleSave();
  }

  deleteSection(sectionId) {
    if (!this.project || this.project.sections.length <= 1) return;
    const idx = this.project.sections.findIndex((s) => s.id === sectionId);
    if (idx < 0) return;
    this.pushHistory();
    const sec = this.project.sections[idx];
    const ids = sec.itemIds;
    if (ids.length) {
      const target = this.project.sections[idx === 0 ? 1 : idx - 1];
      const drop = new Set(ids);
      for (const s of this.project.sections) if (s !== sec) s.itemIds = s.itemIds.filter((id) => !drop.has(id));
      target.itemIds.push(...ids);
      for (const id of ids) if (this.project.items[id]) this.project.items[id].sectionId = target.id;
    }
    this.project.sections.splice(idx, 1);
    // Ensure any items orphaned are reattached
    for (const [id, item] of Object.entries(this.project.items)) {
      const owner = this.project.sections.find((s) => s.itemIds.includes(id));
      if (!owner) {
        const first = this.project.sections[0];
        first.itemIds.push(id);
        item.sectionId = first.id;
      }
    }
    this.touch();
    this.emit({ structure: true, panel: true, history: true });
    this.scheduleSave();
  }

  moveItem(itemId, targetSectionId, targetIndex) {
    if (!this.project || !this.project.items[itemId]) return;
    const from = this.project.sections.find((s) => s.itemIds.includes(itemId));
    const to = this.project.sections.find((s) => s.id === targetSectionId);
    if (!from || !to) return;
    if (from === to && from.itemIds.indexOf(itemId) === targetIndex) return;
    this.pushHistory();
    const oldIdx = from.itemIds.indexOf(itemId);
    from.itemIds.splice(oldIdx, 1);
    let insertAt = targetIndex;
    if (from === to && oldIdx < targetIndex) insertAt = targetIndex - 1;
    insertAt = Math.max(0, Math.min(to.itemIds.length, insertAt));
    to.itemIds.splice(insertAt, 0, itemId);
    this.project.items[itemId].sectionId = to.id;
    this.touch();
    this.emit({ structure: true, history: true });
    this.scheduleSave();
  }

  // ----------------------------------------------------------------- doc edit
  updateSelectedDocs(mutator, { history = true, panel = false } = {}) {
    if (!this.project) return;
    const items = this.selectedItems;
    if (!items.length) return;
    if (history) this.pushHistory();
    for (const item of items) mutator(item.doc, item);
    this.touch();
    this.emit({ ids: items.map((i) => i.id), panel, history });
    if (history) this.scheduleSave();
    return items;
  }

  updateItemDoc(itemId, mutator, { history = true, panel = false } = {}) {
    if (!this.project || !this.project.items[itemId]) return;
    if (history) this.pushHistory();
    mutator(this.project.items[itemId].doc, this.project.items[itemId]);
    this.touch();
    this.emit({ ids: [itemId], panel, history });
    if (history) this.scheduleSave();
  }

  setDefaultBackground(bg) {
    if (!this.project) return;
    this.pushHistory();
    this.project.defaultBackground = deepClone(bg);
    this.touch();
    this.emit({ structure: false, panel: true, history: true });
    this.scheduleSave();
  }

  applyBackground(bg) {
    this.updateSelectedDocs((doc) => {
      doc.background = deepClone(bg);
    });
    this.scheduleThumbnail();
  }

  setPlacement(patch) {
    this.updateSelectedDocs((doc) => {
      doc.placement = { ...doc.placement, ...patch };
    });
  }

  resetPlacement() {
    this.updateSelectedDocs((doc) => {
      doc.placement = { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false };
    });
  }

  setOutputSize(patch) {
    this.updateSelectedDocs((doc) => {
      doc.outputSize = { ...doc.outputSize, ...patch };
    });
  }

  setAdjust(patch, opts = {}) {
    this.updateSelectedDocs((doc) => {
      doc.adjust = { ...doc.adjust, ...patch };
    }, opts);
  }

  setShadow(patch, opts = {}) {
    this.updateSelectedDocs((doc) => {
      doc.shadow = { ...doc.shadow, ...patch };
    }, opts);
  }

  // -------------------------------------------------------------------- layers
  addLayer(template) {
    if (!this.firstSelected) return null;
    const layer = deepClone(template);
    layer.id = uid('lyr');
    this.updateSelectedDocs((doc) => {
      doc.layers = doc.layers || [];
      doc.layers.push(deepClone(layer));
    });
    this.activeLayerId = layer.id;
    this.emit({ panel: true });
    return layer;
  }

  updateActiveLayer(patch, opts = {}) {
    const id = this.activeLayerId;
    if (!id) return;
    this.updateSelectedDocs((doc) => {
      const l = (doc.layers || []).find((x) => x.id === id);
      if (l) Object.assign(l, patch);
    }, opts);
  }

  deleteActiveLayer() {
    const id = this.activeLayerId;
    if (!id) return;
    this.updateSelectedDocs((doc) => {
      doc.layers = (doc.layers || []).filter((x) => x.id !== id);
    });
    this.activeLayerId = null;
    this.emit({ panel: true });
  }

  moveActiveLayer(dir) {
    const id = this.activeLayerId;
    if (!id) return;
    this.updateSelectedDocs((doc) => {
      const arr = doc.layers || [];
      const i = arr.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i >= 0 && j >= 0 && j < arr.length) [arr[i], arr[j]] = [arr[j], arr[i]];
    });
    this.emit({ panel: true });
  }

  selectLayer(layerId) {
    this.activeLayerId = this.activeLayerId === layerId ? null : layerId;
    this.emit({ panel: true });
  }

  // ------------------------------------------------------------ edits on all
  copyEdits(itemId = null) {
    const id = itemId || this.firstSelected?.id;
    if (!id || !this.project?.items[id]) return false;
    this.clipboard = deepClone(this.project.items[id].doc);
    this.emit({ panel: true });
    return true;
  }

  pasteEdits(targetIds = null) {
    if (!this.clipboard || !this.project) return 0;
    const targets = (targetIds || [...this.selection]).map((id) => this.project.items[id]).filter(Boolean);
    if (!targets.length) return 0;
    this.pushHistory();
    for (const item of targets) item.doc = deepClone(this.clipboard);
    this.touch();
    this.emit({ ids: targets.map((t) => t.id), structure: true, panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return targets.length;
  }

  applyEditsToAll(sourceId = null) {
    if (!this.project) return 0;
    const srcId = sourceId || this.firstSelected?.id;
    const source = srcId ? this.project.items[srcId] : null;
    if (!source) return 0;
    const targets = this.allItemsInOrder().filter((it) => it.id !== srcId);
    if (!targets.length) return 0;
    this.pushHistory();
    for (const item of targets) item.doc = deepClone(source.doc);
    this.touch();
    this.emit({ ids: [srcId, ...targets.map((t) => t.id)], structure: true, panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return targets.length;
  }

  async setBackgroundImageBlob(blob, name = 'Custom background') {
    const blobId = this.putBlob(blob);
    this.applyBackground({ type: 'image', blobId, name });
    return blobId;
  }

  async addImageLayerFromBlob(blob) {
    if (!this.firstSelected) return null;
    let aspect = 1;
    try {
      const image = await acquireImage(blob);
      aspect = image.width / image.height || 1;
      image.release();
    } catch {
      /* ignore */
    }
    const blobId = this.putBlob(blob);
    return this.addLayer({
      id: '',
      type: 'image',
      name: 'Image',
      blobId,
      w: 0.25,
      aspect,
      x: 0.5,
      y: 0.5,
      rot: 0,
      opacity: 1,
    });
  }

  // -------------------------------------------------------------------- export
  async exportItems({ ids, folderName = 'batch', format = 'auto', upscale = 1, pack = 'zip' }, onProgress, shouldCancel) {
    if (!this.project) throw new Error('No open project');
    const list = ids && ids.length ? ids.map((id) => this.project.items[id]).filter(Boolean) : this.allItemsInOrder();
    if (!list.length) throw new Error('Nothing to export');
    const files = [];
    const total = list.length;
    for (let i = 0; i < total; i++) {
      if (shouldCancel?.()) throw new CancelError();
      const item = list[i];
      onProgress?.({ phase: 'render', current: i, total, name: item.name, state: 'rendering' });
      try {
        const canvas = await renderItem(item, this.getBlob, { upscale: Math.max(1, Math.min(4, upscale || 1)) });
        const mime = mimeForFormat(format, item.doc);
        const blob = await canvasToBlob(canvas, mime, 0.92);
        releaseCanvas(canvas);
        // Safari cannot encode WebP and returns PNG: name the file for what it is.
        const ext = extForMime(blob.type || mime);
        files.push({ name: `${sanitizeFileName(item.name)}.${ext}`, blob });
      } catch (e) {
        console.warn('export item failed', item.name, e);
      }
      onProgress?.({ phase: 'render', current: i + 1, total, name: item.name, state: 'done' });
    }
    if (shouldCancel?.()) throw new CancelError();
    if (!files.length) throw new Error('All items failed to render');
    const failed = total - files.length;
    const name = sanitizeFileName(folderName, 'batch');
    if (pack === 'images') return { files: uniqueNames(files), name, count: files.length, failed, total };
    const zipBlob = await createZip(files, {
      onProgress: (cur, tot) => onProgress?.({ phase: 'zip', current: cur, total: tot, name: 'ZIP' }),
    });
    return { files: [{ name: `${name}.zip`, blob: zipBlob }], name, count: files.length, failed, total };
  }
}

export function displayItemName(name) {
  return escapeHtml(name || 'Untitled');
}
