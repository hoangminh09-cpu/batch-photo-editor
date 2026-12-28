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
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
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

export const db = {
  async putProject(record) {
    const conn = await openDB();
    const tx = conn.transaction('projects', 'readwrite');
    tx.objectStore('projects').put(record);
    await txDone(tx);
  },

  async getProject(id) {
    const conn = await openDB();
    const tx = conn.transaction('projects', 'readonly');
    return reqResult(tx.objectStore('projects').get(id));
  },

  async listProjects() {
    const conn = await openDB();
    const tx = conn.transaction('projects', 'readonly');
    const all = await reqResult(tx.objectStore('projects').getAll());
    return (all || []).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  },

  async deleteProject(id) {
    const conn = await openDB();
    const tx = conn.transaction('projects', 'readwrite');
    tx.objectStore('projects').delete(id);
    await txDone(tx);
  },

  async putBlob(id, blob) {
    const conn = await openDB();
    const put = (record) => {
      const tx = conn.transaction('blobs', 'readwrite');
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
    const conn = await openDB();
    const tx = conn.transaction('blobs', 'readonly');
    const rec = await reqResult(tx.objectStore('blobs').get(id));
    if (rec?.buffer) return new Blob([rec.buffer], { type: rec.type });
    return rec?.blob || null;
  },

  async deleteBlob(id) {
    const conn = await openDB();
    const tx = conn.transaction('blobs', 'readwrite');
    tx.objectStore('blobs').delete(id);
    await txDone(tx);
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
