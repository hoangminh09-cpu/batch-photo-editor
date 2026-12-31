/** The dropdown menu of both pages. It grows out of its button, settles beside it, and shrinks back into it. */
import { bend } from './glass.js';
import { escapeHtml, svgIcon } from './util.js';

const GAP = 6; // px between the button and the menu. Covering it would put an item under the finger.
const EDGE = 8; // px kept free around the screen
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

let open = null; // { menu, anchor, rest }: rest is the box where the menu settles
let byKeyboard = false; // how the last button was pressed
let pressed = null; // the button whose press just closed its menu, so the click that follows does not reopen it

function boxOf(button) {
  const r = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = button; // it may still be springing back from the press
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height, radius: getComputedStyle(button).borderRadius };
}

function restBox(menu, from, anchor) {
  const { width: w, height: full } = menu.getBoundingClientRect();
  const width = Math.ceil(w);
  const below = from.top + from.height + GAP;
  // The floating bars are glass too, so the menu stays between them, and scrolls if it has to.
  const edge = (sel) => [...document.querySelectorAll(sel)].find((el) => el.offsetWidth && !el.contains(anchor))?.getBoundingClientRect();
  let floor = (edge('.glass-bar, .selection-bar')?.top ?? innerHeight) - EDGE;
  let ceiling = (edge('.topbar .bar-glass')?.bottom ?? 0) + EDGE;
  const room = () => Math.max(floor - below, from.top - GAP - ceiling);
  if (room() < Math.min(full, 260)) [floor, ceiling] = [innerHeight - EDGE, EDGE]; // a phone on its side: over the bars after all
  const height = Math.min(full, Math.max(room(), 260));
  menu.style.maxHeight = `${height}px`;
  return {
    left: Math.round(Math.max(EDGE, Math.min(innerWidth - width - EDGE, menu.matches('.slim') ? from.left : from.left + from.width - width))),
    top: Math.round(below + height <= floor ? below : Math.max(EDGE, from.top - height - GAP)),
    width,
    height,
    radius: '',
  };
}

/** Gives the menu this box. The items stay where they are on screen, so the box uncovers them. */
function shape(menu, box, rest) {
  const px = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v}px`]));
  Object.assign(menu.style, px({ left: box.left, top: box.top, width: box.width, height: box.height }), { borderRadius: box.radius });
  Object.assign(menu.firstChild.style, px({ left: rest.left - box.left, top: rest.top - box.top, width: rest.width }));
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
  const from = boxOf(anchor);
  const rest = restBox(menu, from, anchor);
  open = { menu, anchor, rest };
  menu.classList.add('small');
  shape(menu, from, rest);
  menu.getBoundingClientRect(); // it starts from here
  menu.classList.add('moving');
  menu.classList.remove('small');
  shape(menu, rest, rest);
  (byKeyboard && itemsOf(menu)[0] || menu).focus({ preventScroll: true });
  settled(menu, () => {
    if (open?.menu !== menu) return;
    menu.classList.remove('moving');
    menu.style.height = ''; // after turning the phone it must still fit
    bend(menu);
  });
}

/** Returns whether a menu was open. */
export function closeMenu() {
  if (!open) return false;
  const { menu, anchor, rest } = open;
  open = null;
  anchor.ariaExpanded = 'false';
  if (menu.contains(document.activeElement)) anchor.focus({ preventScroll: true });
  menu.inert = true;
  if (!menu.classList.contains('moving')) {
    menu.style.height = `${menu.offsetHeight}px`;
    menu.getBoundingClientRect();
  }
  menu.classList.add('moving', 'small', 'leaving');
  // Without its button, or with less motion, it only fades.
  if (!calm.matches && anchor.getClientRects().length) shape(menu, boxOf(anchor), rest);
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
