/** Studio storage. A database of its own, so Batch projects are never migrated or touched. */
const STORES = ['designs', 'templates', 'brand', 'blobs'];
let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('re-photoroom-studio', 1);
    req.onupgradeneeded = () => {
      for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null; // the next call tries again
      reject(req.error);
    };
  });
  return opening;
}

/** Starts a transaction. The browser can close the database at any time (iPhones do), so then it is opened again. */
async function begin(store, mode) {
  const db = await open();
  try {
    return db.transaction(store, mode);
  } catch (e) {
    if (e.name !== 'InvalidStateError') throw e;
    opening = null;
    return (await open()).transaction(store, mode);
  }
}

async function run(store, mode, fn) {
  const tx = await begin(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Could not save on this device'));
  });
}

export const sdb = {
  get: (store, id) => run(store, 'readonly', (s) => s.get(id)),
  all: (store) => run(store, 'readonly', (s) => s.getAll()),
  put: (store, record) => run(store, 'readwrite', (s) => s.put(record)),
  remove: (store, id) => run(store, 'readwrite', (s) => s.delete(id)),

  async putBlob(id, blob) {
    const at = Date.now();
    try {
      await this.put('blobs', { id, blob, at });
    } catch {
      // Safari's private mode cannot store Blobs, but it can store their bytes.
      await this.put('blobs', { id, buffer: await blob.arrayBuffer(), type: blob.type, at });
    }
  },
  async getBlob(id) {
    const rec = await this.get('blobs', id);
    if (rec?.buffer) return new Blob([rec.buffer], { type: rec.type });
    return rec?.blob || null;
  },

  /** Deletes images nothing refers to. Recent ones stay: another tab may still be using them. */
  async collectGarbage(minAge = 864e5) {
    const [designs, templates, brand] = await Promise.all(['designs', 'templates', 'brand'].map((s) => this.all(s)));
    const used = JSON.stringify([designs.map((d) => d.doc), templates, brand]);
    const tx = await begin('blobs', 'readwrite');
    tx.objectStore('blobs').openCursor().onsuccess = (e) => {
      const cur = e.target.result;
      if (!cur) return;
      if (Date.now() - cur.value.at > minAge && !used.includes(cur.value.id)) cur.delete();
      cur.continue();
    };
    return new Promise((resolve) => (tx.oncomplete = tx.onerror = resolve));
  },
};
