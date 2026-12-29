/** Toasts, dialogs, menus and file pickers for the Studio page. */
import { escapeHtml, leave, placeMenu, showBackdrop, svgIcon } from '../util.js';
import { isIOS } from '../platform.js';

export const $ = (id) => document.getElementById(id);
export const esc = escapeHtml;
export const icon = svgIcon;

export function toast(message, type = 'info', ms = 3400) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('toasts').append(el);
  setTimeout(() => leave(el), ms);
}

let modalClose = null;
export const closeModal = () => modalClose?.();
export const modalOpen = () => !!modalClose;

/** Shows a dialog; returns its element. onClose runs however it is closed. */
export function openModal(title, body, { foot = '', wide = false, onClose } = {}) {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon('close', 18)}</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  const before = document.activeElement;
  modalClose = () => {
    modalClose = null;
    leave(back);
    before?.focus?.();
    onClose?.();
  };
  back.addEventListener('pointerdown', (e) => e.target === back && closeModal());
  back.addEventListener('click', (e) => e.target.closest('[data-close]') && closeModal());
  showBackdrop($('modalRoot'), back);
  return back;
}

export function askText(title, label, initial = '', confirm = 'Save') {
  return new Promise((resolve) => {
    let value = null;
    const el = openModal(title, `<div class="field"><label for="askField">${esc(label)}</label><input class="input" id="askField" maxlength="120" value="${esc(initial)}" autocomplete="off"></div>`, {
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="askOk">${esc(confirm)}</button>`,
      onClose: () => resolve(value),
    });
    const field = el.querySelector('#askField');
    const ok = () => {
      value = field.value.trim() || null;
      closeModal();
    };
    el.querySelector('#askOk').onclick = ok;
    field.onkeydown = (e) => e.key === 'Enter' && ok();
    field.select();
  });
}

export function askConfirm(title, message, confirm = 'Delete') {
  return new Promise((resolve) => {
    let yes = false;
    const el = openModal(title, `<p style="margin:0;color:var(--ink-2)">${esc(message)}</p>`, {
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn danger-solid" id="askOk">${esc(confirm)}</button>`,
      onClose: () => resolve(yes),
    });
    el.querySelector('#askOk').onclick = () => {
      yes = true;
      closeModal();
    };
  });
}

let menuClose = null;
export const closeMenu = () => menuClose?.();

export function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  for (const it of items) {
    const b = document.createElement('button');
    b.className = `menu-item ${it.danger ? 'danger' : ''}`;
    b.setAttribute('role', 'menuitem');
    b.innerHTML = `${icon(it.icon, 15)}<span>${esc(it.label)}</span>`;
    b.onclick = () => {
      closeMenu();
      it.action();
    };
    menu.append(b);
  }
  document.body.append(menu);
  placeMenu(menu, anchor);
  const outside = (e) => !menu.contains(e.target) && closeMenu();
  menuClose = () => {
    menuClose = null;
    leave(menu);
    document.removeEventListener('pointerdown', outside, true);
  };
  document.addEventListener('pointerdown', outside, true);
}

/** Opens the file picker; resolves to an array of files (empty when cancelled). */
export function pickFiles({ accept, multiple = false, camera = false } = {}) {
  return new Promise((resolve) => {
    const input = $('picker');
    // With an explicit list (no HEIC), iOS converts photos to JPG while picking.
    input.accept = accept || (isIOS ? 'image/jpeg,image/png,image/webp,image/gif' : 'image/*');
    input.multiple = multiple;
    if (camera) input.setAttribute('capture', 'environment');
    else input.removeAttribute('capture');
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      resolve(files);
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/**
 * Blocks the page with a spinner while `work` runs. Errors become toasts; resolves
 * undefined then. With quiet, errors are left to the caller. `over` starts a handoff: the
 * work then shows on the photo, and the page is blocked without being covered.
 */
export async function busy(label, work, { quiet = false, over } = {}) {
  const el = $('busy');
  const hand = over?.();
  el.classList.toggle('on-photo', !!hand);
  el.querySelector('span').textContent = label;
  el.classList.remove('hidden');
  // Let the spinner paint before heavy pixel work starts.
  await new Promise((r) => setTimeout(r, 30));
  try {
    return await work((text) => (el.querySelector('span').textContent = text), hand);
  } catch (e) {
    if (quiet) throw e;
    console.warn(e);
    toast(e?.message || 'Something went wrong', e?.declined ? 'info' : 'danger', 6000);
    return undefined;
  } finally {
    el.classList.add('hidden');
    hand?.finish();
  }
}
