/** The glass controls: the lens that bends what is behind their edge, and the tab bar that shrinks on scroll. The look itself is in styles.css. */
import { debounce } from './util.js';

const EDGE = 22; // px at the edge that bend
const PULL = 48; // how far the outermost pixel looks inwards, in px times two
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
// Only Chromium can bend a backdrop. Others claim to, and would then show no blur at all.
const canBend = !!navigator.userAgentData?.brands.some((b) => b.brand === 'Chromium');

let filters = null; // the hidden <svg> with one filter for each lens
let count = 0;

/** How far each point looks to the side (red) and up or down (green). Grey stays where it is. Half size, as it is smooth. */
function lensMap(w, h, radius) {
  const [cw, ch, r] = [Math.ceil(w / 2), Math.ceil(h / 2), Math.min(radius, w / 2, h / 2) / 2];
  const canvas = Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const px = x + 0.5 - cw / 2;
      const py = y + 0.5 - ch / 2;
      const qx = Math.abs(px) - cw / 2 + r;
      const qy = Math.abs(py) - ch / 2 + r;
      const [ox, oy] = [Math.max(qx, 0), Math.max(qy, 0)];
      const out = Math.hypot(ox, oy);
      const depth = r - (out || Math.max(qx, qy)); // to the nearest edge
      const bend = Math.max(0, 1 - (2 * depth) / EDGE) ** 2;
      const [nx, ny] = out ? [ox / out, oy / out] : qx > qy ? [1, 0] : [0, 1];
      img.data.set([128 - Math.sign(px) * nx * bend * 127, 128 - Math.sign(py) * ny * bend * 127, 128, 255], (y * cw + x) * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

/** Gives glass its lens, and keeps it fitting. Goes away with the element. Without support, the plain blur stays. */
export function bend(el) {
  if (!canBend || el.dataset.lens) return;
  const id = `lens${++count}`;
  el.dataset.lens = id;
  if (!filters) {
    document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute" aria-hidden="true"></svg>');
    filters = document.body.lastElementChild;
  }
  filters.insertAdjacentHTML('beforeend', `<filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="0" y="0">
    <feImage preserveAspectRatio="none" x="0" y="0" result="map"/><feGaussianBlur in="SourceGraphic" stdDeviation="8" result="soft"/>
    <feDisplacementMap in="soft" in2="map" scale="${PULL}" xChannelSelector="R" yChannelSelector="G"/></filter>`);
  const filter = filters.lastElementChild;
  const map = filter.firstElementChild;
  const draw = async () => {
    const img = new Image();
    img.src = lensMap(el.offsetWidth, el.offsetHeight, parseFloat(getComputedStyle(el).borderRadius) || 0);
    await img.decode(); // or it flashes
    map.setAttribute('href', img.src);
    el.style.backdropFilter = `url(#${id}) var(--tone)`;
  };
  const redraw = debounce(() => el.offsetWidth && draw().catch(() => {}), 80);
  const watch = new ResizeObserver(() => {
    if (!el.isConnected) {
      watch.disconnect();
      filter.remove();
      return;
    }
    const { offsetWidth: w, offsetHeight: h } = el;
    if (!w) return;
    // The old map stretches along while the glass changes its size.
    for (const x of [filter, map]) {
      x.setAttribute('width', w);
      x.setAttribute('height', h);
    }
    redraw();
  });
  watch.observe(el);
}

/** A bar over a list: it shrinks to its icons while the list scrolls down, and grows again on the way up. */
export function shrinkOnScroll(list, bar) {
  let last = 0;
  const small = (on) => bar.classList.toggle('compact', on && !calm.matches && !bar.querySelector(':focus-visible'));
  list.addEventListener('scroll', () => {
    const at = Math.max(0, Math.min(list.scrollTop, list.scrollHeight - list.clientHeight)); // an iPhone goes past both ends
    if (at > 24 && Math.abs(at - last) < 8) return;
    small(at > 24 && at > last);
    last = at;
  }, { passive: true });
  bar.addEventListener('focusin', () => small(bar.classList.contains('compact')));
}
