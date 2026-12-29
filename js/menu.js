/** The dropdown menu of both pages. It grows out of its button, settles beside it, and shrinks back into it. */
import { escapeHtml, svgIcon } from './util.js';

const GAP = 6; // px between the button and the menu. Covering it would put an item under the finger.
const EDGE = 8; // px kept free around the screen
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

let open = null; // { menu, anchor, rest }: rest is the box where the menu settles
let pressed = null; // the button whose press just closed its menu, so the click that follows does not reopen it

function boxOf(button) {
  const r = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = button; // it may still be springing back from the press
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height, radius: getComputedStyle(button).borderRadius };
}

function restBox(menu, from) {
  const r = menu.getBoundingClientRect();
  const width = Math.ceil(r.width);
  const below = from.top + from.height + GAP;
  return {
    left: Math.round(Math.max(EDGE, Math.min(innerWidth - width - EDGE, from.left + from.width - width))),
    top: Math.round(below + r.height <= innerHeight - EDGE ? below : Math.max(EDGE, from.top - r.height - GAP)),
    width,
    height: r.height,
    radius: '',
  };
}

/** Gives the menu this box. The items stay where they are on screen, so the box uncovers them. */
function shape(menu, box, rest) {
  const px = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, `${v}px`]));
  Object.assign(menu.style, px({ left: box.left, top: box.top, width: box.width, height: box.height }), { borderRadius: box.radius });
  Object.assign(menu.firstChild.style, px({ left: rest.left - box.left, top: rest.top - box.top, width: rest.width - 2 }));
}

/** Runs `then` once the menu has stopped moving. */
const settled = (menu, then) => Promise.allSettled(menu.getAnimations().map((a) => a.finished)).then(then);

/** Items are { label, icon, action, danger, disabled } or { sep: true }. The button of an open menu closes it. */
export function openMenu(anchor, items) {
  const again = open?.anchor === anchor || pressed === anchor;
  pressed = null;
  closeMenu();
  if (again) return;
  const menu = document.createElement('div');
  menu.className = 'menu';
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
  document.body.append(menu);
  const from = boxOf(anchor);
  const rest = restBox(menu, from);
  open = { menu, anchor, rest };
  menu.classList.add('small');
  shape(menu, from, rest);
  menu.getBoundingClientRect(); // it starts from here
  menu.classList.add('moving');
  menu.classList.remove('small');
  shape(menu, rest, rest);
  settled(menu, () => {
    if (open?.menu !== menu) return;
    menu.classList.remove('moving');
    menu.style.height = ''; // after turning the phone it must still fit
  });
}

/** Returns whether a menu was open. */
export function closeMenu() {
  if (!open) return false;
  const { menu, anchor, rest } = open;
  open = null;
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
  pressed = null;
  if (!open || open.menu.contains(e.target)) return;
  if (open.anchor.contains(e.target)) pressed = open.anchor;
  closeMenu();
}, true);

document.addEventListener('keydown', (e) => {
  pressed = null;
  if (e.key === 'Escape' && closeMenu()) e.stopPropagation();
}, true);
