/** Saved batches, for the home screen. store.js works on the open one. */
import { db } from './db.js';
import { uid } from './util.js';

/** Every tab with an open batch holds this lock, and listens on a channel of the same name for the ids of changed batches. */
export const TAB_LOCK = 're-photoroom-batch';

function tellTabs(id) {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(TAB_LOCK);
  channel.postMessage(id);
  channel.close();
}

export async function renameBatch(id, name) {
  await db.updateProject(id, (rec) => {
    if (!rec) return null;
    rec.name = rec.state.name = name;
    rec.updatedAt = new Date().toISOString();
    rec.rev = uid('rev');
    return rec;
  });
  tellTabs(id);
}

export async function deleteBatch(id) {
  await db.deleteProject(id);
  tellTabs(id);
  // Photos that were removed from a batch are kept for its undo steps. With no batch open, nothing needs them.
  await navigator.locks?.request(TAB_LOCK, { ifAvailable: true }, (lock) => lock && db.deleteUnusedBlobs()).catch(() => {});
}
