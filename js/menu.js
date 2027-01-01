/** The dropdown menu of both pages. It grows out of its button, and shrinks back into it. */
import { bend } from './glass.js';
import { escapeHtml, svgIcon } from './util.js';

const GAP = 6; // px between the button and the menu. Covering it would put an item under the finger.
const EDGE = 8; // px kept free around the screen

let open = null; // { menu, anchor }
let byKeyboard = false; // how the last button was pressed
let pressed = null; // the button whose press just closed its menu, so the click that follows does not reopen it

function boxOf(button) {
  const r = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = button; // it may still be springing back from the press
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height };
}

/** Puts the menu beside its button, and lets it grow from there. */
function place(menu, from, anchor) {
  const { offsetWidth, offsetHeight: full } = menu; // without the scale it starts with
  const width = offsetWidth + 1; // it was rounded, and must not cut a name
  const below = from.top + from.height + GAP;
  // The floating bars are glass too, so the menu stays between them, and scrolls if it has to.
  const edge = (sel) => [...document.querySelectorAll(sel)].find((el) => el.offsetWidth && !el.contains(anchor))?.getBoundingClientRect();
  let floor = (edge('.glass-bar, .selection-bar')?.top ?? innerHeight) - EDGE;
  let ceiling = (edge('.topbar .bar-glass')?.bottom ?? 0) + EDGE;
  const room = () => Math.max(floor - below, from.top - GAP - ceiling);
  if (room() < Math.min(full, 260)) [floor, ceiling] = [innerHeight - EDGE, EDGE]; // a phone on its side: over the bars after all
  const height = Math.min(full, Math.max(room(), 260));
  const left = Math.round(Math.max(EDGE, Math.min(innerWidth - width - EDGE, menu.matches('.slim') ? from.left : from.left + from.width - width)));
  const fits = below + height <= floor;
  const top = Math.round(fits ? below : Math.max(EDGE, from.top - height - GAP));
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${height}px`, transformOrigin: `${from.left + from.width / 2 - left}px ${fits ? 0 : 100}%` });
}

const itemsOf = (menu) => [...menu.querySelectorAll('.menu-item:not(:disabled)')];

/** Runs `then` once the menu has stopped moving. */
const settled = (menu, then) => Promise.allSettled(menu.getAnimations().map((a) => a.finished)).then(then);

/** Items are { label, icon, action, danger, disabled } or { sep: true }. The button of an open menu closes it. */
export function openMenu(anchor, items, kind = '') {
  const again = open?.anchor === anchor || pressed === anchor;
  pressed = null;
  closeMenu();
  if (again) return;
  const menu = document.createElement('div');
  menu.className = `menu ${kind}`;
  menu.setAttribute('role', 'menu');
  const list = document.createElement('div');
  list.className = 'menu-list';
  list.setAttribute('role', 'presentation');
  menu.append(list);
  for (const it of items) {
    if (it.sep) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      list.append(sep);
      continue;
    }
    const b = document.createElement('button');
    b.className = `menu-item ${it.danger ? 'danger' : ''}`;
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    b.innerHTML = `${svgIcon(it.icon, 15)}<span>${escapeHtml(it.label)}</span>`;
    b.onclick = (e) => {
      e.stopPropagation();
      closeMenu();
      it.action();
    };
    list.append(b);
  }
  menu.tabIndex = -1;
  (anchor.closest('.tool') || document.body).append(menu); // outside that dialog, screen readers would miss it
  anchor.ariaExpanded = 'true';
  place(menu, boxOf(anchor), anchor);
  open = { menu, anchor };
  (byKeyboard && itemsOf(menu)[0] || menu).focus({ preventScroll: true });
  settled(menu, () => open?.menu === menu && bend(menu));
}

/** Returns whether a menu was open. */
export function closeMenu() {
  if (!open) return false;
  const { menu, anchor } = open;
  open = null;
  anchor.ariaExpanded = 'false';
  if (menu.contains(document.activeElement)) anchor.focus({ preventScroll: true });
  menu.inert = true;
  menu.classList.add('leaving');
  if (!anchor.getClientRects().length) menu.style.scale = 1; // without its button it only fades
  settled(menu, () => menu.remove());
  return true;
}

document.addEventListener('pointerdown', (e) => {
  byKeyboard = false;
  pressed = null;
  if (!open || open.menu.contains(e.target)) return;
  if (open.anchor.contains(e.target)) pressed = open.anchor;
  closeMenu();
}, true);

document.addEventListener('keydown', (e) => {
  byKeyboard = true;
  pressed = null;
  if (!open) return;
  if (e.key === 'Escape') {
    closeMenu();
    e.stopPropagation();
    return;
  }
  if (e.key === 'Tab') closeMenu(); // the button has the keyboard again, so Tab goes on from there
  if (!open) return;
  const items = itemsOf(open.menu);
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: Math.max(at, 0) - 1, Home: 0, End: -1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  e.stopPropagation(); // arrows also move layers
  items.at(to % items.length)?.focus();
}, true);
