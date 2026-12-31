/** Rubber banding: what slides past its end follows the finger less and less, and springs back when it is let go. */
import { clamp } from './util.js';

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const SLACK = 12; // px that do nothing, so a tap or a scroll that just reaches the end stays still
const MOST = 64;
const FIRM = 150;

/** How far to move something that was pulled this far past its end. Works in both directions. */
export function band(pull) {
  if (calm.matches) return 0;
  const over = Math.max(0, Math.abs(pull) - SLACK);
  return (Math.sign(pull) * MOST * over) / (over + FIRM);
}

/** The pull behind an offset, to catch something while it springs back. */
export function unband(offset) {
  const o = Math.min(Math.abs(offset), MOST - 1);
  return o ? Math.sign(offset) * (SLACK + (FIRM * o) / (MOST - o)) : 0;
}

/** Springs `from` px back to 0 in about 0.4 s, without overshoot. `speed` (px per ms) is for a flick. Returns stop(). */
export function springBack(from, draw, speed = 0) {
  const k = 0.017; // per ms
  let start = null;
  let frame = requestAnimationFrame(function step(now) {
    start ??= now;
    const t = now - start;
    const at = (from + (speed + k * from) * t) * Math.exp(-k * t);
    const done = t > 100 && Math.abs(at) < 0.3;
    if (!done) frame = requestAnimationFrame(step);
    draw(done ? 0 : at, done);
  });
  return () => cancelAnimationFrame(frame);
}

/**
 * For a picture that is dragged around with limits. draw() shows it at `x` and `y`.
 * limit() returns the position to keep: free while a finger pans, inside the limits otherwise.
 */
export function rubberPan(draw) {
  const pull = { x: 0, y: 0 };
  let rest = { x: 0, y: 0 };
  let held = false;
  let panning = false;
  let stop = () => {};
  return {
    get x() { return rest.x + pull.x; },
    get y() { return rest.y + pull.y; },
    limit(x, y, mx, my) {
      rest = { x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
      if (!panning) return rest;
      pull.x = band(x - rest.x);
      pull.y = band(y - rest.y);
      return { x, y };
    },
    /** A finger is down, so it stays where it is. Returns how far a pan starts past the limits. */
    hold(pan) {
      stop();
      const past = pan && !panning ? { x: unband(pull.x), y: unband(pull.y) } : { x: 0, y: 0 };
      held = true;
      panning ||= pan;
      return past;
    },
    /** The last finger left. Returns whether it was panning. */
    release() {
      const panned = panning;
      const { x, y } = pull;
      if (!held) return false;
      held = panning = false;
      if (!x && !y) return panned;
      stop = springBack(1, (part) => {
        pull.x = x * part;
        pull.y = y * part;
        draw();
      });
      return panned;
    },
  };
}

/** The nearest list around `el` that can slide in this direction. */
function listAround(el, sideways) {
  for (; el && el !== document.body; el = el.parentElement) {
    const room = sideways ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
    if (room <= 1) continue;
    const css = getComputedStyle(el);
    if (!/auto|scroll/.test(sideways ? css.overflowX : css.overflowY)) continue;
    return el.matches('textarea, select') ? null : el; // these have nothing inside to move
  }
  return null;
}

/** Rubber banding for every scrolling list, by touch. iPhones do this themselves. */
export function rubberLists() {
  document.documentElement.classList.add('rubber');
  let pulled = null; // { list, sideways, offset, stop }: the list that is past its end
  let finger = null; // { x, y, time, speed, list, sideways, over }: over is the pull so far, plus at the start and minus at the end
  let flick = null; // { list, sideways, at, time, speed }: a list that still rolls after the finger left

  const show = (offset, done) => {
    const { list, sideways } = pulled;
    pulled.offset = offset;
    // Each time for all of them: a panel can be drawn again during a pull.
    // No will-change: a layer as large as 250 photos made it slower.
    for (const child of list.children) child.style.translate = offset ? (sideways ? `${offset}px 0` : `0 ${offset}px`) : '';
    if (done) pulled = null;
  };
  const letGo = (speed) => {
    if (!pulled) return;
    pulled.stop?.();
    pulled.stop = springBack(pulled.offset, show, speed);
  };
  const place = (list, sideways) => (sideways
    ? { at: list.scrollLeft, end: list.scrollWidth - list.clientWidth }
    : { at: list.scrollTop, end: list.scrollHeight - list.clientHeight });

  /** Pulling a row sideways past its end must not turn into the browser's swipe to the last page. */
  const claim = (e, step) => {
    if (!step || !finger.list || !e.cancelable) return;
    const { at, end } = place(finger.list, true);
    if (finger.over || (step > 0 && at <= 1) || (step < 0 && at >= end - 1)) e.preventDefault();
  };

  const move = (e) => {
    if (!finger) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (finger.list === undefined) {
      const dx = Math.abs(x - finger.x);
      const dy = Math.abs(y - finger.y);
      if (Math.max(dx, dy) < 8) return;
      finger.sideways = dx > dy;
      finger.list = listAround(e.target, finger.sideways);
      claim(e, finger.sideways ? x - finger.x : 0);
      Object.assign(finger, { x, y, time: e.timeStamp });
      return;
    }
    if (!finger.list) return;
    const step = finger.sideways ? x - finger.x : y - finger.y;
    claim(e, finger.sideways ? step : 0);
    Object.assign(finger, { x, y, time: e.timeStamp, speed: step / (e.timeStamp - finger.time || 1) });
    const { at, end } = place(finger.list, finger.sideways);
    const before = finger.over;
    if (before) finger.over = (before + step) * before > 0 ? before + step : 0;
    else if ((step > 0 && at <= 1) || (step < 0 && at >= end - 1)) finger.over = step;
    const offset = band(finger.over);
    if (!offset && !pulled) return;
    if (pulled && pulled.list !== finger.list) {
      pulled.stop?.();
      finger.over = 0;
      show(0, true);
      return;
    }
    pulled ??= { list: finger.list, sideways: finger.sideways };
    show(offset);
  };

  const drop = (target) => {
    target.removeEventListener('touchmove', move);
    target.removeEventListener('touchend', up);
    target.removeEventListener('touchcancel', up);
  };
  const up = (e) => {
    drop(e.currentTarget);
    const last = finger;
    finger = null;
    if (pulled) letGo();
    else if (last?.list && e.type === 'touchend') {
      // Starts at the finger's speed: a fast list can reach its end before two scroll events tell its own.
      const speed = e.timeStamp - last.time < 60 ? last.speed : 0; // a finger that rested does not flick
      flick = { list: last.list, sideways: last.sideways, at: null, time: e.timeStamp, speed };
    }
  };

  document.addEventListener('touchstart', (e) => {
    flick = null;
    finger = null;
    if (e.touches.length > 1) {
      if (pulled) letGo();
      return;
    }
    const { clientX: x, clientY: y } = e.touches[0];
    finger = { x, y, time: e.timeStamp, speed: 0, over: 0 };
    if (pulled?.list.contains(e.target)) {
      pulled.stop?.();
      Object.assign(finger, { list: pulled.list, sideways: pulled.sideways, over: unband(pulled.offset) });
    }
    // On the target itself: if it is drawn again meanwhile, its touches no longer reach the document.
    drop(e.target);
    e.target.addEventListener('touchmove', move, { passive: !listAround(e.target, true) }); // only sideways rows need to claim it
    e.target.addEventListener('touchend', up, { passive: true });
    e.target.addEventListener('touchcancel', up, { passive: true });
  }, { passive: true });

  // A list that rolls into its end bounces a little.
  document.addEventListener('scroll', (e) => {
    if (!flick || e.target !== flick.list) return;
    const { at, end } = place(flick.list, flick.sideways);
    const wait = e.timeStamp - flick.time;
    const known = flick.speed;
    const speed = flick.at === null || !wait ? known : known + ((flick.at - at) / wait - known) * (known ? 0.4 : 1); // steps are whole px, so evened out
    if (wait > 120) flick = null; // it had stopped: this is something else
    else if ((known > 0 && at <= 1) || (known < 0 && at >= end - 1)) {
      pulled = { list: flick.list, sideways: flick.sideways, offset: 0 };
      flick = null;
      if (calm.matches || Math.abs(known) < 0.3) pulled = null;
      else letGo(clamp(known, -1.1, 1.1));
    } else Object.assign(flick, { at, time: e.timeStamp, speed });
  }, { passive: true, capture: true });
}
