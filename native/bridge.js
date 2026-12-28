/** Native features for the Android / iOS apps, bundled into www/native.js. */
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Share } from '@capacitor/share';

const SHARE_DIR = 'exports';
const SAVE_DIR = 'rePhotoroom';
// Multiple of 3, so every base64 chunk stands alone and can be appended.
const CHUNK = 3 * 512 * 1024;

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** Writes in chunks: a large ZIP as one base64 string would exhaust memory. */
async function writeBlob(directory, path, blob) {
  const { uri } = await Filesystem.writeFile({ directory, path, data: await toBase64(blob.slice(0, CHUNK)), recursive: true });
  for (let at = CHUNK; at < blob.size; at += CHUNK) {
    await Filesystem.appendFile({ directory, path, data: await toBase64(blob.slice(at, at + CHUNK)) });
  }
  return uri;
}

window.NativeBridge = {
  platform: Capacitor.getPlatform(),

  async share(files, title) {
    // Receiving apps may still be reading after share() resolves, so the
    // previous export is cleaned up here rather than right after sharing.
    await Filesystem.rmdir({ directory: Directory.Cache, path: SHARE_DIR, recursive: true }).catch(() => {});
    const uris = [];
    for (const f of files) uris.push(await writeBlob(Directory.Cache, `${SHARE_DIR}/${f.name}`, f.blob));
    try {
      await Share.share({ files: uris, dialogTitle: title });
      return true;
    } catch (e) {
      if (/cancel/i.test(e?.message || '')) return false;
      throw e;
    }
  },

  async save(files, folder) {
    // A new folder per export, so an earlier one is never overwritten.
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const dir = `${SAVE_DIR}/${folder} ${stamp}`;
    for (const f of files) await writeBlob(Directory.Documents, `${dir}/${f.name}`, f.blob);
    return Capacitor.getPlatform() === 'ios' ? `Files › On My iPhone › re:Photoroom › ${dir}` : `Documents/${dir}`;
  },

  haptic: () => Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}),

  /** handler returns false when there is nothing left to go back to. */
  onBack: (handler) => App.addListener('backButton', () => {
    if (handler() === false) App.minimizeApp();
  }),
};
