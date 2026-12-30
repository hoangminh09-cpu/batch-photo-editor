const DB_NAME = 're-photoroom';
const DB_VERSION = 1;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null; // the next call tries again
      reject(req.error || new Error('Failed to open IndexedDB'));
    };
  });
  return dbPromise;
}

/** Starts a transaction. The browser can close the database at any time (iPhones do), so then it is opened again. */
async function begin(stores, mode) {
  const conn = await openDB();
  try {
    return conn.transaction(stores, mode);
  } catch (e) {
    if (e.name !== 'InvalidStateError') throw e;
    dbPromise = null;
    return (await openDB()).transaction(stores, mode);
  }
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqResult(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Ids of every image these projects use. */
const blobIdsIn = (projects) => new Set(JSON.stringify(projects.map((p) => p.state)).match(/blob_[a-z0-9]+/gi));

export const db = {
  /**
   * Reads and writes a project in one transaction, so two tabs cannot overwrite
   * each other. change(old) returns the new record, or null to write nothing.
   */
  async updateProject(id, change) {
    const tx = await begin('projects', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('projects');
    let failure = null;
    store.get(id).onsuccess = (e) => {
      try {
        const record = change(e.target.result || null);
        if (record) store.put(record);
      } catch (err) {
        failure = err;
        tx.abort();
      }
    };
    await done.catch((e) => {
      throw failure || e;
    });
  },

  async getProject(id) {
    const tx = await begin('projects', 'readonly');
    return reqResult(tx.objectStore('projects').get(id));
  },

  async listProjects() {
    const tx = await begin('projects', 'readonly');
    const all = await reqResult(tx.objectStore('projects').getAll());
    return (all || []).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  },

  /** Deletes a project and the images no other project uses. */
  async deleteProject(id) {
    const tx = await begin(['projects', 'blobs'], 'readwrite');
    tx.objectStore('projects').getAll().onsuccess = (e) => {
      const all = e.target.result;
      const used = blobIdsIn(all.filter((p) => p.id !== id));
      for (const blobId of blobIdsIn(all.filter((p) => p.id === id))) {
        if (!used.has(blobId)) tx.objectStore('blobs').delete(blobId);
      }
      tx.objectStore('projects').delete(id);
    };
    await txDone(tx);
  },

  /** Deletes images no project uses. Only safe while no tab is editing: undo steps are not stored. */
  async deleteUnusedBlobs() {
    const tx = await begin(['projects', 'blobs'], 'readwrite');
    tx.objectStore('projects').getAll().onsuccess = (e) => {
      const used = blobIdsIn(e.target.result);
      const blobs = tx.objectStore('blobs');
      blobs.getAllKeys().onsuccess = (k) => {
        for (const blobId of k.target.result) if (/^blob_/.test(blobId) && !used.has(blobId)) blobs.delete(blobId);
      };
    };
    await txDone(tx);
  },

  async putBlob(id, blob) {
    const put = async (record) => {
      const tx = await begin('blobs', 'readwrite');
      tx.objectStore('blobs').put(record);
      return txDone(tx);
    };
    try {
      await put({ id, blob });
    } catch {
      // Safari's private mode cannot store Blobs, but it can store their bytes.
      await put({ id, buffer: await blob.arrayBuffer(), type: blob.type });
    }
  },

  async getBlob(id) {
    const tx = await begin('blobs', 'readonly');
    const rec = await reqResult(tx.objectStore('blobs').get(id));
    if (rec?.buffer) return new Blob([rec.buffer], { type: rec.type });
    return rec?.blob || null;
  },

  async storageEstimate() {
    try {
      if (navigator.storage?.estimate) return await navigator.storage.estimate();
    } catch {
      /* ignore */
    }
    return null;
  },
};
