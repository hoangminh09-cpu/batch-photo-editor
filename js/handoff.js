/** Shows an edit on the photo itself: it fades under a moving light, which then dissolves into the result. */
import { releaseCanvas } from './imageproc.js';

const DISSOLVE = 500; // .handoff.leaving in styles.css
const running = new WeakMap(); // host -> its handoff in progress
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Shown in turn while a photo is cut out. All photos draw from one shuffled deck, so neighbours differ. */
const MUSINGS = [
  'Perusing', 'Imagining', 'Meandering', 'Pondering', 'Tinkering', 'Noodling', 'Musing', 'Conjuring',
  'Percolating', 'Simmering', 'Puzzling', 'Untangling', 'Snipping', 'Tailoring', 'Finessing', 'Whittling',
  'Moseying', 'Marinating', 'Ruminating', 'Squinting', 'Sculpting', 'Doodling', 'Daydreaming', 'Unravelling',
].map((word) => [Math.random(), word]).sort((a, b) => a[0] - b[0]).map(([, word]) => `${word}…`);
let drawn = 0;
const nextMusing = () => MUSINGS[drawn++ % MUSINGS.length];

/** Fills `el` with a musing that keeps changing: the old word blurs away upwards, the next one comes in from below. Returns a function that stops it. */
function muse(el) {
  let timer = 0;
  let word = null;
  const show = (text) => {
    word = document.createElement('span');
    word.textContent = text;
    el.replaceChildren(word);
  };
  const wait = () => (timer = setTimeout(leave, 2200 + Math.random() * 1200));
  function leave() {
    if (!el.isConnected) return; // the grid was drawn again
    if (el.closest('.away')) return wait();
    word.className = 'out';
    timer = setTimeout(enter, 150); // .handoff .out in styles.css
  }
  function enter() {
    const from = el.offsetWidth;
    const last = word.textContent;
    let text = nextMusing();
    if (text === last) text = nextMusing();
    show(text);
    if (!calm.matches) el.animate({ width: [`${from}px`, `${el.offsetWidth}px`] }, { duration: 250, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    wait();
  }
  show(nextMusing());
  wait();
  return () => clearTimeout(timer);
}

function copyOf(canvas, side = Infinity) {
  const s = Math.min(1, side / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(canvas.width * s));
  c.height = Math.max(1, Math.round(canvas.height * s));
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

/**
 * Covers `host` with a copy of the `before` canvas, which can also come later through picture().
 * Paint the result underneath, then call finish(). A handoff that starts before the last one
 * began to dissolve continues it, so several steps look like one.
 * label: a few words on the photo. musing: shows changing words instead, and the label only to screen readers. area: a mask canvas; only that part shimmers and nothing fades.
 * match: an element in host to lie exactly over, again after each fit().
 */
export function handoff(host, before, { label = '', musing = false, area, match } = {}) {
  const going = running.get(host);
  if (going) return going.resume(label, musing);

  const el = document.createElement('div');
  el.className = area ? 'handoff part' : 'handoff';
  const light = document.createElement('i');
  const words = document.createElement('b');
  if (area) {
    const veil = document.createElement('div');
    const small = copyOf(area, 480);
    veil.style.webkitMaskImage = veil.style.maskImage = `url(${small.toDataURL()})`;
    releaseCanvas(small);
    veil.append(light);
    el.append(veil);
  } else el.append(light);
  let frame = 0;
  let stopMusing = null;

  const hand = {
    get pictured() {
      return !!el.querySelector('canvas');
    },
    say(text, changing = false) {
      stopMusing?.();
      stopMusing = null;
      words.classList.toggle('musing', changing);
      if (changing) {
        words.role = 'img';
        words.ariaLabel = text;
        stopMusing = muse(words);
      } else {
        words.removeAttribute('role');
        words.removeAttribute('aria-label');
        words.textContent = text;
      }
      if (!text) words.remove();
      else if (!words.isConnected) el.append(words);
    },
    resume(text, changing) {
      cancelAnimationFrame(frame);
      hand.say(text, changing);
      return hand;
    },
    picture(canvas) {
      if (hand.pictured) return;
      const c = copyOf(canvas);
      if (el.isConnected) c.className = 'late';
      el.prepend(c);
    },
    /** Moves the old picture to where it will be in a canvas of another shape, in fractions of it. */
    place(x, y, w, h) {
      const [left, top, width, height] = [x, y, w, h].map((v) => `${v * 100}%`);
      Object.assign(el.querySelector('canvas').style, { position: 'absolute', left, top, width, height });
    },
    fit() {
      if (!match || !el.isConnected) return;
      const a = host.getBoundingClientRect();
      const b = match.getBoundingClientRect();
      Object.assign(el.style, { inset: 'auto', left: `${b.left - a.left}px`, top: `${b.top - a.top}px`, width: `${b.width}px`, height: `${b.height}px` });
    },
    /** Dissolves in the next frame, when the result has been painted. */
    finish() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (running.get(host) === hand) running.delete(host);
        el.classList.add('leaving');
        stopMusing?.();
        setTimeout(hand.drop, DISSOLVE);
      });
    },
    drop() {
      cancelAnimationFrame(frame);
      stopMusing?.();
      if (running.get(host) === hand) running.delete(host);
      el.remove();
      const c = el.querySelector('canvas');
      if (c) releaseCanvas(c);
    },
  };

  if (before) hand.picture(before);
  hand.say(label, musing);
  host.append(el);
  hand.fit();
  running.set(host, hand);
  return hand;
}
