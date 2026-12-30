/**
 * Where are we running? The same code ships as a website, an installed PWA and
 * the Android / iOS apps. `window.NativeBridge` only exists in the apps: it is
 * bundled from native/bridge.js by scripts/build-web.mjs.
 */
import { bend } from './glass.js';
import { host } from './host.js';
import { rubberLists } from './rubber.js';
import { downloadBlob } from './util.js';

export const native = (host ? window.parent : window).NativeBridge || null;
export const isNative = !!native;
export const isTouch = window.matchMedia('(pointer: coarse)').matches;
export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
/** iPhones offer no install button, so the site has to explain how to install it. */
export const showInstallHint = isIOS && !isNative && !isInstalled;
export const compactQuery = window.matchMedia('(max-width: 960px)');
export const undoHint = isTouch ? '' : ' — Ctrl+Z to undo';
export const canPickFolder = !isNative && !isTouch;

export function haptic() {
  if (native) native.haptic();
  else navigator.vibrate?.(12);
}

const toFiles = (files) => files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));

export function canShare(files) {
  if (native) return true;
  try {
    return !!navigator.canShare?.({ files: toFiles(files) });
  } catch {
    return false;
  }
}

/** Opens the system share sheet. Resolves false when the user dismisses it. */
export async function shareFiles(files, title) {
  if (native) return native.share(files, title);
  try {
    await navigator.share({ files: toFiles(files), title });
    return true;
  } catch (e) {
    if (e?.name === 'AbortError') return false;
    throw e;
  }
}

/** Saves files on the device and resolves to a description of where they went. */
export async function saveFiles(files, folder) {
  if (native) return native.save(files, folder);
  for (const f of files) {
    downloadBlob(f.blob, f.name);
    // Browsers drop downloads that are started in the same instant.
    await new Promise((r) => setTimeout(r, 250));
  }
  return 'your downloads';
}

/** Keeps the screen on while a long export runs. Returns a release function. */
export async function keepAwake() {
  try {
    const lock = await navigator.wakeLock.request('screen');
    return () => lock.release().catch(() => {});
  } catch {
    return () => {};
  }
}

/** Ask the browser not to evict saved projects, and enable offline use on the web. */
export function setupPlatform() {
  if (isTouch) document.addEventListener('touchstart', () => {}, { passive: true }); // without it, iPhone Safari shows no pressed state
  if (!isIOS) rubberLists();
  // Phones bend only the bar at the bottom, menus and dialogs, to stay smooth.
  for (const el of document.querySelectorAll(isTouch ? '.glass-bar, .rail' : '.rail, .bar-glass, .stage-tools')) bend(el);
  // Light and dark swap at once, instead of some parts fading behind the rest.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { transition: none !important; }';
    document.head.append(style);
    void document.body.offsetHeight;
    requestAnimationFrame(() => requestAnimationFrame(() => style.remove()));
  });
  document.documentElement.classList.toggle('is-native', isNative);
  document.documentElement.classList.toggle('is-ios', isIOS);
  document.documentElement.classList.toggle('is-touch', isTouch);
  if (isNative || isTouch) navigator.storage?.persist?.().catch(() => {});
  if (!isNative && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
