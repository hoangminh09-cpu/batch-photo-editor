import { uid, deepClone, debounce, escapeHtml } from './util.js';
import { db } from './db.js';
import {
  MAX_ITEMS,
  CONCURRENCY,
  defaultDoc,
  computeCutout,
  cutoutLikeOthers,
  isSupportedImage,
  canvasToBlob,
  mimeForFormat,
  extForMime,
  acquireImage,
  moveCutout,
  releaseCanvas,
} from './imageproc.js';
import { resetLook, setBackground, setLook, showCut, unplace } from './look.js';
import { renderItem } from './render-item.js';
import { NEEDS_MODEL, withoutModel } from './matte.js';
import { createZip, uniqueNames } from './zip.js';
import { mergeProject, same, VERSION_FIELDS } from './merge.js';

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

/** What the background cut-out writes to a photo. Undo must not take these results away. */
const CUTOUT_FIELDS = ['status', 'error', 'sourceDims', 'cutoutBlobId', 'cutoutBox', 'cutoutOk', 'cutoutCoverage', 'cutoutMethod'];
function takeCutout(item, from) {
  for (const k of CUTOUT_FIELDS) item[k] = deepClone(from[k]);
  delete item.recut;
}

const versionOf = (item) => deepClone(Object.fromEntries(VERSION_FIELDS.map((k) => [k, item[k] ?? null])));

/** The cut-out that `now` has for the picture `item` shows; null if AI enhance replaced that picture meanwhile. */
function cutoutFor(item, now) {
  if (now?.sourceBlobId === item.sourceBlobId) return now;
  const from = now?.enhance?.from;
  return from?.sourceBlobId === item.sourceBlobId ? { ...from, status: 'ready', error: null } : null;
}

const TAB_LOCK = 're-photoroom-batch';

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
    this.cutting = new Set(); // items whose cut-out is being made right now
    this._jobs = new Set(); // ids of photos whose cut-out is queued or running
    this._saved = new Map(); // project id -> { rev, state, thumbnail } as last read or written
    this._tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(TAB_LOCK);
    if (this._tabs) this._tabs.onmessage = (e) => e.data === this.project?.id && this.pullChanges();
    this._keptWhole = []; // ids of photos in which the model found no subject
    this._asked = { declined: false }; // whether the user does not want to download a model now
    this._run = null; // AI enhance at work: { done, failed, skipped, id, progress, rate }
    this._held = false; // AI enhance has to wait
    this._thumbTimer = null;
    this.getBlob = (id) => this.blobs.get(id) || null;
    this.scheduleSave = debounce(async () => {
      if (!this.project || this._txSnapshot) return; // endTx saves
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
      if (!this._saveWarned && !this._notSaved) this._notice('danger', 'Photos could not be saved on this device. Export your work before closing the app.');
      this._saveWarned = true;
    });
    return id;
  }

  _notice(type, message) {
    this.dispatchEvent(new CustomEvent('notice', { detail: { type, message } }));
  }

  // ------------------------------------------------------------- persistence
  /**
   * Marks this tab as open, for as long as it lives. If no other tab is open, images no
   * project uses are deleted first; otherwise another tab's undo steps may need them.
   * Only call this while no project is open. onlyTab: the app cannot have several tabs.
   */
  async claimTab({ onlyTab = this._onlyTab } = {}) {
    this._onlyTab = onlyTab;
    const cleanUp = () => db.deleteUnusedBlobs().catch((e) => console.warn('clean-up failed', e));
    if (!navigator.locks) return onlyTab ? cleanUp() : undefined;
    this._freeTab?.();
    await this._tabHeld;
    await navigator.locks.request(TAB_LOCK, { ifAvailable: true }, (lock) => lock && cleanUp()).catch(() => {});
    await new Promise((claimed) => {
      this._tabHeld = navigator.locks
        .request(TAB_LOCK, { mode: 'shared' }, () => {
          claimed();
          return new Promise((free) => (this._freeTab = free));
        })
        .catch(claimed);
    });
  }

  /** True if the open project differs from the version last read or written. */
  _isChanged(p) {
    const saved = this._saved.get(p.id);
    if (!saved) return true;
    const { updatedAt: _, ...now } = cloneProject(p);
    const { updatedAt: __, ...then } = saved.state;
    return !same(now, then) || (p.thumbnail || null) !== saved.thumbnail;
  }

  async persist() {
    const p = this.project;
    if (!p) return;
    const before = this._saved.get(p.id);
    let written = null;
    let gone = false;
    try {
      if (this._isChanged(p)) {
        await db.updateProject(p.id, (old) => {
          const saved = this._saved.get(p.id);
          if (saved && !old) {
            gone = true; // deleted in another tab: saving would bring it back without its photos
            return null;
          }
          p.updatedAt = new Date().toISOString();
          if (saved && old.rev !== saved.rev) this._mergeIn(p, old);
          written = { rev: uid('rev'), state: cloneProject(p), thumbnail: p.thumbnail || null };
          this._saved.set(p.id, written);
          return { id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt, ...written };
        });
      }
      if (gone) return this._deletedElsewhere(p.id);
      if (written) this._tabs?.postMessage(p.id);
      this._notSaved = false;
      this.dispatchEvent(new CustomEvent('saved', { detail: { id: p.id } }));
    } catch (e) {
      if (written && this._saved.get(p.id) === written) {
        if (before) this._saved.set(p.id, before);
        else this._saved.delete(p.id);
      }
      console.warn('persist failed', e);
      if (!this._saveWarned && !this._notSaved) this._notice('danger', 'This batch could not be saved on this device. Export your work before closing the app.');
      this._notSaved = true;
      this.dispatchEvent(new CustomEvent('notsaved'));
    }
  }

  /** Adds what another tab saved to project p, in place. */
  _mergeIn(p, rec) {
    const theirs = deepClone(rec.state);
    this._settle(theirs);
    const { state, thumbnail } = this._saved.get(p.id);
    const merged = this._isChanged(p) ? mergeProject(state, cloneProject(p), theirs) : theirs;
    this._settle(merged);
    Object.assign(p, merged, { thumbnail: (p.thumbnail || null) === thumbnail ? rec.thumbnail : p.thumbnail });
    if (p !== this.project) return;
    this.past = []; // older steps would undo the other tab's edits as well
    this.future = [];
    this._dropMissing();
    this._loadBlobs(p).then(() => {
      if (p === this.project) this.emit({ structure: true, selection: true, panel: true, history: true });
    });
  }

  /** Another tab saved the open project, or this tab came back into view. */
  async pullChanges() {
    const p = this.project;
    if (!p || this._txSnapshot) return; // saving merges too
    let rec;
    try {
      rec = await db.getProject(p.id);
    } catch {
      return;
    }
    const saved = this._saved.get(p.id);
    if (p !== this.project || !saved) return;
    if (!rec) return this._deletedElsewhere(p.id);
    if (rec.rev === saved.rev || this._txSnapshot) return;
    const edited = this._isChanged(p);
    this._mergeIn(p, rec);
    const state = edited ? deepClone(rec.state) : cloneProject(p);
    if (edited) this._settle(state);
    this._saved.set(p.id, { rev: rec.rev, state, thumbnail: rec.thumbnail || null });
    if (edited) this.scheduleSave();
  }

  _deletedElsewhere(id) {
    this._saved.delete(id);
    if (this.project?.id !== id) return;
    this.closeProject({ save: false });
    this.dispatchEvent(new CustomEvent('removed'));
  }

  /** Only photos with a running cut-out may stay "processing"; the rest were interrupted. */
  _settle(state) {
    for (const item of Object.values(state.items || {})) {
      if (item.status === 'ready') continue;
      if (this._jobs.has(item.id)) item.status = 'processing';
      else if (item.status === 'processing') item.status = item.cutoutBlobId ? 'ready' : 'failed';
    }
  }

  /** Loads the images a project uses that are not in memory yet. */
  async _loadBlobs(project) {
    const ids = [project.defaultBackground?.blobId];
    for (const item of Object.values(project.items || {})) {
      ids.push(item.sourceBlobId, item.cutoutBlobId, item.doc?.background?.blobId, ...(item.doc?.layers || []).flatMap((l) => [l.blobId, l.srcId, l.maskId]));
      if (item.enhance?.from) ids.push(item.enhance.from.sourceBlobId, item.enhance.from.cutoutBlobId);
    }
    await Promise.all(
      [...new Set(ids)].filter((id) => id && !this.blobs.has(id)).map(async (id) => {
        const blob = await db.getBlob(id);
        if (blob) this.blobs.set(id, blob);
      }),
    );
  }

  /** Forgets selected photos and layers that no longer exist. */
  _dropMissing() {
    for (const id of [...this.selection]) if (!this.project.items[id]) this.selection.delete(id);
    if (this.activeLayerId && !this.activeLayer) this.activeLayerId = null;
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
      ctx.fillStyle = '#f3f3f3';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.project.thumbnail = canvas.toDataURL('image/jpeg', 0.72);
      this.scheduleSave();
    } catch {
      /* ignore thumbnail errors */
    }
  }

  async createProject(name = 'Untitled batch') {
    this._stopRun();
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
      defaultBackground: null, // set by "Use for new photos"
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
    this._stopRun();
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
    this._settle(this.project); // interrupted cut-outs can be retried by the user
    this._saved.set(id, { rev: rec.rev, state: cloneProject(this.project), thumbnail: this.project.thumbnail });
    await this._loadBlobs(this.project);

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
    this._saved.delete(id);
    try {
      await db.deleteProject(id);
      this._tabs?.postMessage(id);
      if (!this.project) {
        this.blobs = new Map();
        await this.claimTab(); // also clears photos that were removed from the batch earlier
      }
    } catch (e) {
      console.warn('delete failed', e);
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
      await db.updateProject(id, (rec) => {
        if (!rec) return null;
        rec.name = next;
        rec.state.name = next;
        rec.updatedAt = new Date().toISOString();
        rec.rev = uid('rev');
        return rec;
      });
      this._tabs?.postMessage(id);
    } catch {
      /* ignore */
    }
    if (this.project && this.project.id === id) this.project.name = next;
    await this.loadProjects();
  }

  closeProject({ save = true } = {}) {
    this._stopRun();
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
    const { thumbnail, items } = this.project;
    this.project = deepClone(snap);
    this.project.thumbnail = thumbnail;
    this._dropMissing();
    this._resumeCutouts(items);
    this._resumeEnhance(items);
    this.emit({ structure: true, selection: true, panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
  }

  /**
   * The project was replaced by an older or newer copy of itself. Cut-outs run in the
   * background, outside undo: keep the ones that finished since that copy was made
   * (before: the photos until now), and start those that nothing is working on.
   */
  _resumeCutouts(before = {}) {
    for (const item of Object.values(this.project.items)) {
      const now = cutoutFor(item, before[item.id]);
      if (item.status === 'ready') {
        // Close-ups get theirs after the photo was already marked ready.
        if (!item.cutoutOk && now?.status === 'ready' && now.cutoutMethod === 'colour') takeCutout(item, now);
      } else if (this._jobs.has(item.id)) {
        item.status = 'processing';
      } else if (now && now.status !== 'processing' && !(item.recut && now.cutoutBlobId === item.cutoutBlobId)) {
        takeCutout(item, now);
      } else if (item.status === 'processing') {
        this._startCutout(item.id, item.recut ? 'always' : 'auto');
      }
    }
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
    const projectId = this.project.id;

    const existing = this.itemCount;
    const room = MAX_ITEMS - existing;
    if (room <= 0) {
      this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'danger', message: `Batch limit reached: up to ${MAX_ITEMS} photos at once.` } }));
      return { added: 0, skipped: entries.length };
    }
    const accepted = entries.slice(0, room);
    if (entries.length > room) {
      this.dispatchEvent(new CustomEvent('notice', { detail: { type: 'warning', message: `Only ${room} more photo${room === 1 ? '' : 's'} fit: the batch limit is ${MAX_ITEMS}.` } }));
    }

    await this._warnIfFull(accepted.reduce((s, e) => s + (e.file.size || 0), 0));

    const project = this.project;
    if (project?.id !== projectId) return { added: 0, skipped: raw.length }; // closed in the meantime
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
      // Older batches were saved with see-through as their default; one the user chose has a presetId.
      const bg = project.defaultBackground;
      if (bg && (bg.presetId || bg.color?.[3] !== 0)) item.doc.background = deepClone(bg);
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

    for (const item of created) this._startCutout(item.id);
    return { added: created.length, skipped: raw.length - created.length };
  }

  /** Best effort. incoming: bytes about to be saved. */
  async _warnIfFull(incoming) {
    try {
      const est = await db.storageEstimate();
      if (est?.quota && est.usage + incoming > est.quota * 0.9) this._notice('warning', 'Device storage is almost full — photos may not be saved locally.');
    } catch {
      /* ignore */
    }
  }

  _startCutout(itemId, ai = 'auto') {
    this._asked.declined = false;
    if (this._jobs.has(itemId)) return;
    const pid = this.project.id;
    this._jobs.add(itemId);
    this._enqueue(() => this._processItem(pid, itemId, ai).finally(() => this._jobs.delete(itemId)));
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
          this._pumpEnhance();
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
      this.cutting.add(itemId);
      this.dispatchEvent(new CustomEvent('cutting', { detail: itemId }));
      const res = await computeCutout(srcBlob, { ai, asked: this._asked }).finally(() => this.cutting.delete(itemId));
      this._jobs.delete(itemId);
      if (!this.project || this.project.id !== projectId) return;
      const live = this.project.items[itemId];
      if (live?.status !== 'processing') return; // undone in the meantime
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
      delete live.recut;
      this.emit({ ids: [itemId] });
      this.scheduleSave();
      this.scheduleThumbnail();
    } catch (e) {
      if (!this.project || this.project.id !== projectId) return;
      const live = this.project.items[itemId];
      if (live?.status !== 'processing') return;
      live.status = 'failed';
      delete live.recut;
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

  /** Uses a cut-out made by hand on this picture; { whole: true } uses the whole photo. One undo step. */
  setManualCutout(id, res, sourceBlobId) {
    const item = this.project?.items[id];
    if (item?.status !== 'ready' || (sourceBlobId && item.sourceBlobId !== sourceBlobId)) return false;
    this.pushHistory();
    showCut(item.doc);
    if (res.whole) Object.assign(item, { cutoutOk: false, cutoutBlobId: null, cutoutBox: null, cutoutCoverage: 0, cutoutMethod: 'manual' });
    else this._setCutout(item, res);
    this.emit({ ids: [id], panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return true;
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
        .filter(({ item: o }) => o?.cutoutOk && ['plain', 'model', 'manual'].includes(o.cutoutMethod))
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

  /** Photos that only failed for want of a model all try again together. Returns how many do. */
  retryItem(itemId) {
    if (!this.project) return 0;
    const item = this.project.items[itemId];
    if (!item) return 0;
    const items = item.error === NEEDS_MODEL ? this.allItemsInOrder().filter((i) => i.status === 'failed' && i.error === NEEDS_MODEL) : [item];
    for (const i of items) {
      i.status = 'processing';
      i.error = null;
    }
    this.emit({ ids: items.map((i) => i.id) });
    for (const i of items) this._startCutout(i.id);
    return items.length;
  }

  /** Cuts the photos out again with the on-device model. One undo step. */
  redoCutouts(ids) {
    const items = ids.map((id) => this.project?.items[id]).filter((i) => i && i.status !== 'processing');
    if (!items.length) return 0;
    this.pushHistory();
    for (const item of items) {
      showCut(item.doc);
      item.status = 'processing';
      item.error = null;
      item.recut = true;
    }
    this.emit({ ids: items.map((i) => i.id), history: true });
    for (const { id } of items) this._startCutout(id, 'always');
    return items.length;
  }

  // --------------------------------------------------------------- AI enhance
  /*
   * item.enhance is { state } and more:
   *   queued  waits for its turn. large: also if it is large already. tries: how often it was started
   *   failed  can be tried again
   *   done    from: the version before, to go back to; missing once the photo was retouched since then.
   *           cutoutBlobId: the cut-out as it was then moved over
   * Like cut-outs, the work runs in the background, outside undo. It never runs beside a cut-out:
   * phones cannot hold both models.
   */

  /** Queues photos as one undo step. Those already enhanced or without a cut-out result are left out. */
  enhanceItems(ids, { large = false } = {}) {
    const items = ids.map((id) => this.project?.items[id]).filter((i) => i && i.status !== 'failed' && !['queued', 'done'].includes(i.enhance?.state));
    if (!items.length) return 0;
    this.pushHistory();
    for (const item of items) item.enhance = { state: 'queued', large };
    this.touch();
    this.emit({ history: true });
    this.scheduleSave();
    this._warnIfFull(items.reduce((n, i) => n + 2 * (this.blobs.get(i.sourceBlobId)?.size || 0), 0));
    this.continueEnhance();
    return items.length;
  }

  _queued() {
    return this.allItemsInOrder().filter((i) => i.enhance?.state === 'queued');
  }

  /** For the progress bar; null when nothing is queued. left: seconds, once that can be told. */
  get enhancing() {
    const queued = this._queued();
    const run = this._run;
    if (!queued.length) return null;
    if (!run) return { waiting: queued.length };
    const before = run.done + run.failed + run.skipped;
    const { done = 0, total = 0, download } = run.progress || {};
    const others = queued.filter((i) => i.id !== run.id && i.sourceDims && run.tiles && (i.enhance.large || !run.isLarge(i.sourceDims.width, i.sourceDims.height)));
    const tiles = others.reduce((n, i) => n + run.tiles(i.sourceDims.width, i.sourceDims.height), total - done);
    return {
      id: run.id,
      held: this._held,
      at: before + 1,
      total: before + queued.length,
      download: total ? undefined : download,
      part: (before + (total ? done / total : 0)) / (before + queued.length),
      left: run.rate ? run.rate * tiles : null,
    };
  }

  /** The photo being enhanced right now. */
  get enhancingId() {
    return this._run?.id || null;
  }

  _tellEnhance() {
    this.dispatchEvent(new CustomEvent('enhance'));
  }

  /** Starts or goes on with the queued photos. */
  continueEnhance() {
    this._run ||= { done: 0, failed: 0, skipped: 0, id: null, progress: null, rate: 0 };
    this._tellEnhance();
    this._pumpEnhance();
  }

  /** Drops what is still queued; finished photos stay enhanced. */
  cancelEnhance() {
    // Undo must not bring the queue back either.
    for (const p of [this.project, ...this.past, ...this.future]) {
      for (const item of Object.values(p?.items || {})) if (item.enhance?.state === 'queued') delete item.enhance;
    }
    this._endRun();
    this.scheduleSave();
  }

  /** While something else needs the memory or the photos. The photo in work starts again later. */
  holdEnhance(on) {
    this._held = on;
    if (on) this._interrupt();
    this._tellEnhance();
    this._pumpEnhance();
  }

  _interrupt() {
    const { id } = this._run || {};
    if (!id) return;
    const { enhance } = this.project?.items[id] || {};
    if (enhance?.state === 'queued') enhance.tries = Math.max(0, (enhance.tries || 0) - 1); // not its fault
    this._run.id = null;
    this._run.progress = null;
    this._stopper.abort();
    this.emit({ ids: [id] });
  }

  /** Leaves the queue as it is, to go on later. */
  _stopRun() {
    this._interrupt();
    this._run = null;
    this._tellEnhance();
  }

  _endRun() {
    const { done = 0, failed = 0, skipped = 0 } = this._run || {};
    this._stopRun();
    if (done + failed + skipped) this.dispatchEvent(new CustomEvent('enhanced', { detail: { done, failed, skipped } }));
  }

  async _pumpEnhance() {
    if (!this._run || !this.project || this._enhanceBusy || this._held || this._active || this._queue.length) return;
    const queued = this._queued();
    if (!queued.some((i) => i.status === 'ready')) {
      for (const item of queued) delete item.enhance; // their cut-out failed
      this._run.failed += queued.length;
      if (queued.length) this.scheduleSave();
      this._endRun();
      return;
    }
    this._enhanceBusy = true;
    try {
      await withoutModel(() => this._enhanceSeries());
    } catch (e) {
      console.warn('enhance failed', e);
      this._stopRun();
      this._notice('danger', 'Enhance could not be loaded. Check your connection and try again.');
    }
    this._enhanceBusy = false;
    this._pumpEnhance();
  }

  /** One photo after the other, until there are none left or something else needs the memory. */
  async _enhanceSeries() {
    const { isLarge, openBatchEnhancer, tileCount } = await import('./enhance-photos.js');
    const enhancer = openBatchEnhancer();
    const run = this._run;
    let misses = 0; // in a row
    try {
      while (run && this._run === run && !this._held && !this._active && !this._queue.length) {
        const item = this._queued().find((i) => i.status === 'ready');
        if (!item) return;
        Object.assign(run, { isLarge, tiles: tileCount });
        const { id, sourceBlobId, cutoutBlobId, sourceDims } = item;
        if (!item.enhance.large && sourceDims && isLarge(sourceDims.width, sourceDims.height)) {
          delete item.enhance;
          run.skipped++;
          this.scheduleSave();
          continue;
        }
        const fail = (live) => {
          live.enhance = { state: 'failed' };
          run.failed++;
          this.scheduleSave();
        };
        // Phones close a page that runs out of memory. A photo that keeps doing this must not block the rest.
        if (item.enhance.tries >= 3) {
          fail(item);
          continue;
        }
        item.enhance.tries = (item.enhance.tries || 0) + 1;
        this.scheduleSave();

        const stopper = (this._stopper = new AbortController());
        Object.assign(run, { id, progress: null });
        /** The photo, unless it was changed, deleted or taken back in the meantime. */
        const live = () => {
          const i = !stopper.signal.aborted && this.project?.items[id];
          const same = i && i.status === 'ready' && i.enhance?.state === 'queued' && i.sourceBlobId === sourceBlobId && i.cutoutBlobId === cutoutBlobId;
          if (!same && run.id === id) this._interrupt();
          return same ? i : null;
        };
        this.dispatchEvent(new CustomEvent('enhancing', { detail: id }));
        this._tellEnhance();
        try {
          const source = this.blobs.get(sourceBlobId);
          const cutout = this.blobs.get(cutoutBlobId);
          if (!source || (cutoutBlobId && !cutout)) throw new Error('missing image');
          const res = await enhancer.run(source, cutout, (p) => {
            if (!live()) return;
            run.progress = p;
            if (p.done && p.done < p.total) run.rate = p.left / (p.total - p.done);
            this._tellEnhance();
          }, stopper.signal);
          const kept = await this._keep(res);
          const now = live();
          if (!now) continue;
          this._useEnhanced(now, kept);
          run.done++;
          misses = 0;
          this.scheduleSave();
          this.scheduleThumbnail();
        } catch (e) {
          const now = live();
          if (!now) continue;
          console.warn('enhance failed', now.name, e);
          if (e.offline || e.unsaved) {
            this._notice('danger', e.message);
            this._stopRun();
            return;
          }
          fail(now);
          if (++misses === 3) {
            this._notice('danger', 'Enhance stopped, because it keeps failing on this device.');
            this.cancelEnhance();
            return;
          }
        }
        if (run.id === id) Object.assign(run, { id: null, progress: null });
        this.emit({ ids: [id] });
        this._tellEnhance();
      }
    } finally {
      enhancer.close();
    }
  }

  /** Saves the images first: a project must not point to a photo that did not fit on the device. */
  async _keep({ blob, dims, cut }) {
    const save = (b) => this.keepBlob(b).catch(() => {
      throw Object.assign(new Error('Enhance stopped, because the result could not be saved on this device.'), { unsaved: true });
    });
    return { sourceBlobId: await save(blob), sourceDims: dims, cut: cut && { cutoutBlobId: await save(cut.blob), cutoutBox: cut.box, cutoutCoverage: cut.coverage } };
  }

  /** Stores an image and resolves to its id; fails if it does not fit on the device. */
  async keepBlob(blob) {
    const id = uid('blob');
    // If nothing can be saved here, the user already knows, and works in memory.
    if (!this._saveWarned) {
      await db.putBlob(id, blob).catch((e) => {
        console.warn('saving an image failed', e);
        throw e;
      });
    }
    this.blobs.set(id, blob);
    return id;
  }

  _useEnhanced(item, { cut, ...photo }) {
    const from = item.enhance?.from || versionOf(item);
    Object.assign(item, photo, cut);
    item.enhance = { state: 'done', from, cutoutBlobId: item.cutoutBlobId };
  }

  /** The picture to enhance: always the original, as a second pass would only add to the first one's mistakes. */
  originalId(item) {
    return item.enhance?.from?.sourceBlobId || item.sourceBlobId;
  }

  /** Uses a photo enhanced by hand, made from the version with these images. One undo step. */
  async setEnhanced(id, res, { sourceBlobId, cutoutBlobId }) {
    const pid = this.project?.id;
    const kept = await this._keep(res);
    const item = this.project?.id === pid && this.project?.items[id];
    if (item?.status !== 'ready' || item.sourceBlobId !== sourceBlobId || item.cutoutBlobId !== cutoutBlobId) return false;
    this.pushHistory();
    this._useEnhanced(item, kept);
    this.emit({ ids: [id], panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return true;
  }

  /** Back to the photos from before AI enhance. Cut-outs fixed since then are kept. One undo step. */
  async revertEnhance(ids) {
    const pid = this.project?.id;
    const back = [];
    for (const id of ids) {
      const item = this.project?.items[id];
      if (item?.status !== 'ready' || !item.enhance?.from) continue;
      const { sourceBlobId, cutoutBlobId, cutoutMethod, enhance: { from, cutoutBlobId: moved } } = item;
      let version = from;
      if (cutoutBlobId !== moved) {
        const cut = cutoutBlobId && (await moveCutout(this.blobs.get(from.sourceBlobId), this.blobs.get(cutoutBlobId)));
        if (this.project?.id !== pid) return 0;
        version = {
          ...from, cutoutMethod,
          ...(cut ? { cutoutBlobId: this.putBlob(cut.blob), cutoutBox: cut.box, cutoutOk: true, cutoutCoverage: cut.coverage } : { cutoutBlobId: null, cutoutBox: null, cutoutOk: false, cutoutCoverage: 0 }),
        };
      }
      back.push({ id, sourceBlobId, cutoutBlobId, version });
    }
    const same = back.filter((b) => {
      const item = this.project.items[b.id];
      return item?.status === 'ready' && item.sourceBlobId === b.sourceBlobId && item.cutoutBlobId === b.cutoutBlobId;
    });
    if (!same.length) return 0;
    this.pushHistory();
    for (const { id, version } of same) {
      Object.assign(this.project.items[id], deepClone(version));
      delete this.project.items[id].enhance;
    }
    this.emit({ ids: same.map((b) => b.id), panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return same.length;
  }

  /** After undo or redo: keeps photos that were finished since that copy was made. See _resumeCutouts(). */
  _resumeEnhance(before = {}) {
    for (const item of Object.values(this.project.items)) {
      if (item.enhance?.state !== 'queued') continue;
      const now = before[item.id];
      const from = now?.enhance?.from;
      if (from && from.sourceBlobId === item.sourceBlobId && from.cutoutBlobId === (item.cutoutBlobId ?? null)) Object.assign(item, versionOf(now), { enhance: deepClone(now.enhance) });
      else if (now?.enhance?.state === 'failed') item.enhance = deepClone(now.enhance);
    }
    const doing = this._run?.id;
    if (doing && this.project.items[doing]?.enhance?.state !== 'queued') this._interrupt();
    this._pumpEnhance();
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
    if (copy.status === 'processing') this._startCutout(copy.id, copy.recut ? 'always' : 'auto');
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

  // ------------------------------------------------------ in the photo editor
  /**
   * Edits of the photo editor, see studio/in-batch.js. patch: the new name, doc and, if the photo
   * itself changed, its version and enhance. All of one visit is one undo step: the first call returns
   * it, and the later ones get it back.
   */
  saveEdit(id, patch, step) {
    const item = this.project?.items[id];
    if (!item) return null;
    if (!step) {
      const before = deepClone(item);
      this.pushHistory();
      step = { id, before, snap: this.past.at(-1) };
    }
    const { enhance, ...fields } = deepClone(patch);
    Object.assign(item, fields);
    if (enhance) item.enhance = enhance;
    else if (enhance === null) delete item.enhance;
    this.touch();
    this.emit({ ids: [id], panel: true, history: true });
    this.scheduleSave();
    this.scheduleThumbnail();
    return step;
  }

  /** The visit is over. If everything was taken back, there is nothing to undo here either. */
  endEdit(step) {
    const item = this.project?.items[step.id];
    if (!item || !same(item, step.before) || this.past.at(-1) !== step.snap) return;
    this.past.pop();
    this.emit({ history: true });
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
      // Shown whole and shown cut out, a photo needs different places.
      if (bg.type === 'original') unplace(doc);
      showCut(doc);
      doc.background = deepClone(bg);
    });
    this.scheduleThumbnail();
  }

  setPlacement(patch, opts) {
    this.updateSelectedDocs((doc) => {
      // A photo that was moved by hand can be turned where it is; all else puts it back in line.
      if (Object.keys(patch).some((k) => !['rotation', 'flipH'].includes(k))) unplace(doc);
      doc.placement = { ...doc.placement, ...patch };
    }, opts);
  }

  resetPlacement() {
    this.updateSelectedDocs((doc) => {
      unplace(doc);
      if (doc.photo) delete doc.photo.flipV;
      doc.placement = { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false };
    });
  }

  setOutputSize(patch) {
    this.updateSelectedDocs((doc) => {
      doc.outputSize = { ...doc.outputSize, ...patch };
    });
  }

  /**
   * Changes one setting of the look of the selected photos. path: 'fx.shadow.blur', 'opacity' or
   * 'blend' for the photo, 'background.angle', or 'adjust.blur' for older settings of the whole picture.
   */
  setLook(path, value, opts = {}) {
    const [part, ...keys] = path.split('.');
    this.updateSelectedDocs((doc, item) => {
      if (part === 'fx') setLook(item, keys, value);
      else if (part === 'background') setBackground(doc, keys, value);
      else if (keys.length) doc[part] = { ...doc[part], [keys[0]]: value };
      else doc[part] = value;
    }, opts);
  }

  resetLook(part) {
    this.updateSelectedDocs((doc, item) => {
      if (part === 'whole') delete doc.adjust;
      else resetLook(item, part, defaultDoc().fx[part]);
    });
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
      // Layers of the photo editor can be behind the photo. The next step up brings them in front of it.
      if (dir > 0 && arr[i]?.below && !arr[j]?.below) delete arr[i].below;
      else if (i >= 0 && j >= 0 && j < arr.length && !arr[i].below === !arr[j].below) [arr[i], arr[j]] = [arr[j], arr[i]];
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
    const pid = this.project.id;
    const list = ids && ids.length ? ids.filter((id) => this.project.items[id]) : this.allItemsInOrder().map((i) => i.id);
    if (!list.length) throw new Error('Nothing to export');
    const files = [];
    const total = list.length;
    for (let i = 0; i < total; i++) {
      // A photo that is still being cut out would come out with its old background.
      for (;;) {
        if (shouldCancel?.()) throw new CancelError();
        if (this.project?.id !== pid) throw new Error('The batch was closed');
        const waiting = this.project.items[list[i]];
        if (waiting?.status !== 'processing') break;
        onProgress?.({ phase: 'render', current: i, total, name: waiting.name, state: 'waiting' });
        await new Promise((r) => setTimeout(r, 200));
      }
      const item = this.project.items[list[i]];
      if (!item) continue; // deleted in another tab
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
