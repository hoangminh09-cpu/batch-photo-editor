/** Full-screen pixel tools: Fix cut-out, Retouch, Enhance and Crop. */
import { clamp, holdFocus, roomIn } from '../util.js';
import { bend } from '../glass.js';
import { handoff } from '../handoff.js';
import { openMenu } from '../menu.js';
import { isTouch, keepAwake } from '../platform.js';
import { rubberPan } from '../rubber.js';
import { pickedAlpha, releaseCanvas } from '../imageproc.js';
import { enhancedSize, enhancePhoto } from './enhance.js';
import { openPicker, pickerSaved } from './picker.js';
import { copyCanvas, floodMask, inpaint, makeCanvas } from './fx.js';
import { $, busy, icon, toast } from './ui.js';

const HISTORY = isTouch ? 4 : 10;
let active = null;
export const toolOpen = () => !!active;
export const cancelTool = () => active?.close(null);

/** Shared shell: header, zoomable canvas, controls. Resolves with close(value). */
function openTool(title, width, height, controls, setup, maxView = 1400) {
  return new Promise((resolve) => {
    const el = $('tool');
    el.innerHTML = `<header class="tool-head"><button class="btn bar-glass" data-t="cancel">Cancel</button><h2 class="bar-glass">${title}</h2>
        <button class="icon-btn bar-glass" data-t="undo" aria-label="Undo" disabled>${icon('undo', 18)}</button><button class="btn primary" data-t="done">Done</button></header>
      <div class="tool-stage"><canvas></canvas><div class="tool-cursor hidden"></div></div>
      <footer class="tool-foot">${controls}</footer>`;
    el.classList.remove('hidden');
    el.ariaLabel = title;
    const release = holdFocus(el);
    // Phones bend only the bar, as in platform.js.
    for (const x of el.querySelectorAll(isTouch ? '.glass-bar' : '.glass-bar, .bar-glass, .tool-card')) bend(x);
    const stage = el.querySelector('.tool-stage');
    const canvas = el.querySelector('canvas');
    const k = Math.min(1, maxView / Math.max(width, height));
    canvas.width = Math.round(width * k);
    canvas.height = Math.round(height * k);
    const view = { zoom: 1, x: 0, y: 0, fit: 1 };
    const place = () => {
      canvas.style.transform = `translate(${pan.x}px, ${pan.y}px)`;
      api.hand?.fit();
    };
    const pan = rubberPan(place);
    const layout = () => {
      stage.style.setProperty('--foot-h', `${api.$('.tool-foot').offsetHeight}px`); // the photo rests above the controls
      const r = roomIn(stage);
      view.fit = Math.min((r.width - 32) / width, (r.height - 32) / height);
      const s = view.fit * view.zoom;
      const mx = Math.max(0, (width * s - r.width) / 2 + 60);
      const my = Math.max(0, (height * s - r.height) / 2 + 60);
      Object.assign(view, pan.limit(view.x, view.y, mx, my));
      Object.assign(canvas.style, { width: `${width * s}px`, height: `${height * s}px` });
      place();
      api.onLayout?.();
    };
    const api = {
      el, stage, canvas, ctx: canvas.getContext('2d'), k, view,
      scale: () => view.fit * view.zoom,
      $: (sel) => el.querySelector(sel),
      point(e) {
        const r = canvas.getBoundingClientRect();
        return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
      },
      /** Shows work in progress on the photo. */
      shimmer: (options) => (api.hand = handoff(stage, canvas, { match: canvas, ...options })),
      close(value) {
        api.hand?.drop();
        removeEventListener('resize', layout);
        active = null;
        el.classList.add('hidden');
        el.replaceChildren();
        release();
        resolve(value);
      },
    };
    active = api;
    setup(api);

    // One pointer draws; two pan and zoom.
    const pts = new Map();
    let pinch = null;
    let drawing = false;
    const zoomAt = (next, cx, cy) => {
      const r = roomIn(stage);
      const px = cx - r.left - r.width / 2;
      const py = cy - r.top - r.height / 2;
      const z = clamp(next, 1, 10);
      view.x = px - ((px - view.x) * z) / view.zoom;
      view.y = py - ((py - view.y) * z) / view.zoom;
      view.zoom = z;
      layout();
    };
    const mid = () => {
      const [a, b] = [...pts.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    stage.onpointerdown = (e) => {
      if (e.button || api.$('.menu')) return; // that tap only closes the menu
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        if (drawing) api.onAbort?.();
        drawing = false;
        pinch = { ...mid(), zoom: view.zoom };
        const past = pan.hold(true); // it may go past its limits
        view.x += past.x;
        view.y += past.y;
      } else if (pts.size === 1) {
        drawing = true;
        pan.hold(false); // so the stroke lands under the finger
        api.onDown?.(api.point(e), e);
      }
    };
    stage.onpointermove = (e) => {
      api.onHover?.(e);
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size === 2) {
        const m = mid();
        view.x += m.x - pinch.x;
        view.y += m.y - pinch.y;
        pinch.x = m.x;
        pinch.y = m.y;
        zoomAt((pinch.zoom * m.d) / pinch.d, m.x, m.y);
      } else if (drawing) api.onMove?.(api.point(e), e);
    };
    stage.onpointerup = stage.onpointercancel = (e) => {
      if (pts.delete(e.pointerId) && pts.size < 2) {
        pinch = null;
        if (pan.release()) layout();
      }
      if (drawing) {
        drawing = false;
        api.onUp?.(e);
      }
    };
    stage.onwheel = (e) => {
      e.preventDefault();
      zoomAt(view.zoom * Math.exp(-e.deltaY / 400), e.clientX, e.clientY);
    };
    el.onclick = (e) => {
      const b = e.target.closest('[data-t]');
      if (b?.dataset.t === 'cancel') api.close(null);
      else if (b?.dataset.t === 'done') api.onDone();
      else if (b?.dataset.t === 'undo') api.onUndo?.();
    };
    addEventListener('resize', layout);
    layout();
    api.redraw();
    api.onReady?.();
  });
}

const slider = (id, label, min, max, value) =>
  `<label class="tool-slider">${label}<input type="range" id="${id}" min="${min}" max="${max}" value="${value}"></label>`;
/** The glass bar with the modes. The first is on. */
const modeBar = (items) =>
  `<div class="glass-bar" role="group" style="--n:${items.length}">${items.map(([id, label, ic], i) => `<button data-mode="${id}" class="${i ? '' : 'active'}" aria-pressed="${!i}">${ic ? icon(ic, 23) : ''}<span>${label}</span></button>`).join('')}</div>`;

function bindModes(api, onPick) {
  const bar = api.$('.glass-bar');
  bar.onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    [...bar.children].forEach((x, i) => {
      x.classList.toggle('active', x === b);
      x.setAttribute('aria-pressed', x === b);
      if (x === b) bar.style.setProperty('--at', i);
    });
    onPick(b.dataset.mode);
  };
}

function cursorRing(api, size) {
  const ring = api.$('.tool-cursor');
  api.onHover = (e) => {
    const d = size() * api.scale();
    const r = api.stage.getBoundingClientRect();
    ring.classList.toggle('hidden', !d);
    Object.assign(ring.style, { width: `${d}px`, height: `${d}px`, left: `${e.clientX - r.left - d / 2}px`, top: `${e.clientY - r.top - d / 2}px` });
  };
  api.stage.onpointerleave = () => ring.classList.add('hidden');
}

function stroke(ctx, a, b, size, softness = 0) {
  ctx.lineCap = 'round';
  ctx.lineWidth = size;
  if (!softness) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x + 0.01, b.y);
    ctx.stroke();
    return;
  }
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (size * 0.15)));
  for (let i = 0; i < n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const y = a.y + ((b.y - a.y) * i) / n;
    const g = ctx.createRadialGradient(x, y, (size / 2) * (1 - softness), x, y, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - size / 2, y - size / 2, size, size);
  }
}

/** Resolves to the new mask canvas, 'none' (keep the whole photo) or null when cancelled. */
export async function editCutout(src, mask, makeAuto) {
  const W = src.width;
  const H = src.height;
  const full = () => {
    const c = makeCanvas(W, H);
    c.getContext('2d').fillRect(0, 0, W, H);
    return c;
  };
  let cur = mask ? copyCanvas(mask, W, H) : full();
  let untouched = !mask;
  const history = [];
  let mode = 'erase';
  let last = null;
  const long = Math.max(W, H);
  let picker = null;

  const out = await openTool(
    'Fix cut-out', W, H,
    `<div class="tool-card hidden" data-for="brush">${slider('tSize', 'Brush size', 1, 100, 25)}${slider('tSoft', 'Soft edge', 0, 100, 20)}</div>
     <div class="tool-card hidden" data-for="colour">${slider('tTol', 'Tap sensitivity', 2, 80, 22)}</div>
     <div class="tool-row hidden" data-for="area"><div class="bar-glass"><button class="btn" id="tLess" aria-label="Smaller area">Smaller</button><button class="btn" id="tMore" aria-label="Larger area">Larger</button></div></div>
     <p class="tool-card tool-status" role="status"></p>
     <div class="tool-bar"><button class="btn bar-glass" id="tBrush" aria-expanded="false">${icon('brush', 23)}Brush</button>
       ${modeBar([['erase', 'Erase', 'eraser'], ['restore', 'Restore', 'plusCircle']])}
       <button class="btn bar-glass" id="tReset" aria-haspopup="menu" aria-expanded="false">${icon('retry', 23)}Reset</button></div>`,
    (api) => {
      const { ctx, canvas } = api;
      const size = () => ((+api.$('#tSize').value / 100) ** 1.6 * 0.35 + 0.004) * long;
      cursorRing(api, size);
      const undoBtn = api.$('[data-t="undo"]');
      const status = (text) => active === api && (api.$('.tool-status').textContent = text);
      let fresh = true; // nothing done yet
      let saved = true; // the model is on this device
      const hint = () => status(!fresh ? '' : `${mode === 'erase' ? 'Tap what should go, or paint over it.' : 'Tap what is missing, or paint it back.'} ${saved || picker.ready() ? 'Pinch or scroll to zoom.' : 'The first tap downloads up to 29 MB, once.'}`);
      let byColour = false; // the model cannot run here
      let picking = false;
      let brushOpen = false;
      let choice = null; // the last tap: its areas and the one in use
      /** One thing at a time above the bar. With none of these, there is room for the status. */
      const showControls = () => {
        const now = brushOpen ? 'brush' : byColour ? 'colour' : choice?.list.length > 1 && 'area';
        api.el.querySelectorAll('[data-for]').forEach((x) => x.classList.toggle('hidden', x.dataset.for !== now));
        api.$('#tBrush').ariaExpanded = brushOpen;
      };
      const setChoice = (c) => {
        choice = c;
        api.$('#tLess').disabled = !(c?.at > 0);
        api.$('#tMore').disabled = !(c && c.at < c.list.length - 1);
        showControls();
      };
      picker = openPicker(src, (text) => (text ? status(text) : hint()));
      hint();
      pickerSaved().then((yes) => {
        if (active !== api) return;
        saved = yes;
        // Getting ready now saves waiting at the first tap, but a download waits until it is needed.
        if (saved) picker.start().catch(() => {});
        else hint();
      });

      const snapshot = () => {
        fresh = false;
        status('');
        setChoice(null);
        history.push([copyCanvas(cur), untouched]);
        if (history.length > HISTORY) history.shift();
        undoBtn.disabled = false;
        untouched = false;
      };
      api.redraw = () => {
        ctx.globalCompositeOperation = 'copy';
        ctx.globalAlpha = 1;
        ctx.drawImage(cur, 0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = 'source-in';
        ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = 'destination-over';
        ctx.globalAlpha = 0.22;
        ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = 1;
      };
      const combine = (layer, how) => {
        const c = cur.getContext('2d');
        c.globalCompositeOperation = how;
        c.drawImage(layer, 0, 0);
        c.globalCompositeOperation = 'source-over';
        api.redraw();
      };
      const paint = (a, b) => {
        const c = cur.getContext('2d');
        c.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
        c.strokeStyle = '#000';
        stroke(c, a, b, size(), +api.$('#tSoft').value / 100);
        c.globalCompositeOperation = 'source-over';
        api.redraw();
      };
      let pixels = null;
      const applyArea = (area, at, erase) => {
        pixels ||= src.getContext('2d').getImageData(0, 0, W, H);
        const alpha = pickedAlpha(pixels, area, at, erase);
        const layer = makeCanvas(W, H);
        const img = new ImageData(W, H);
        for (let p = 0; p < alpha.length; p++) img.data[p * 4 + 3] = alpha[p];
        layer.getContext('2d').putImageData(img, 0, 0);
        combine(layer, erase ? 'destination-in' : 'source-over');
        releaseCanvas(layer);
      };
      const tap = async (p) => {
        if (picking || p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) return;
        const erase = mode === 'erase';
        brushOpen = false;
        showControls();
        if (!byColour) {
          picking = true;
          const find = () => picker.pick(p.x, p.y);
          let found = null;
          try {
            found = picker.ready() ? await find() : await busy('Finding what you tapped…', find, { quiet: true });
          } catch (e) {
            if (active !== api) return;
            console.info('Tap to select failed:', e.message);
            toast(e.message === 'DOWNLOAD' ? 'The model could not be downloaded, so taps select by colour this time.' : 'The model could not run here, so taps select by colour.', 'warning', 6000);
            byColour = true;
            showControls();
          } finally {
            picking = false;
          }
          if (active !== api) return;
          if (!byColour) {
            if (!found.list.length) {
              setChoice(null);
              return status('Nothing found there. Tap another spot, or paint over it.');
            }
            snapshot();
            const point = { x: p.x / W, y: p.y / H };
            applyArea(found.list[found.best], point, erase);
            setChoice({ list: found.list, at: found.best, point, erase });
            return status(`${erase ? 'Erased' : 'Restored'}. ${found.list.length > 1 ? 'Smaller and Larger change the area.' : 'Not right? Undo it and tap another spot.'}`);
          }
        }
        snapshot();
        return combine(floodMask(src, p.x, p.y, +api.$('#tTol').value), erase ? 'destination-out' : 'source-over');
      };
      const resize = (step) => () => {
        if (!choice || picking) return;
        cur = copyCanvas(history.at(-1)[0]);
        applyArea(choice.list[choice.at + step], choice.point, choice.erase);
        setChoice({ ...choice, at: choice.at + step });
      };
      api.$('#tLess').onclick = resize(-1);
      api.$('#tMore').onclick = resize(1);
      let from = null; // where the finger went down
      let painting = false;
      api.onDown = (p, e) => {
        if (picking) return;
        last = p;
        from = [e.clientX, e.clientY];
        painting = false;
      };
      api.onMove = (p, e) => {
        if (!last) return;
        if (!painting) {
          // It is a tap until it moves further than a finger shakes.
          if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) < (e.pointerType === 'mouse' ? 4 : 12)) return;
          painting = true;
          snapshot();
        }
        paint(last, p);
        last = p;
      };
      api.onUp = () => {
        const p = last;
        last = null;
        if (p && !painting) tap(p);
      };
      api.onUndo = () => {
        if (!history.length || picking) return;
        [cur, untouched] = history.pop();
        status('');
        setChoice(null);
        undoBtn.disabled = !history.length;
        api.redraw();
      };
      api.onAbort = () => {
        if (last && painting) api.onUndo();
        last = null;
      };
      api.onDone = () => picking || api.close(untouched ? 'none' : cur);
      bindModes(api, (m) => {
        mode = m;
        setChoice(null);
        hint();
      });
      api.$('#tBrush').onclick = () => {
        brushOpen = !brushOpen;
        showControls();
      };
      const wholePhoto = () => {
        if (picking) return;
        snapshot();
        cur = full();
        untouched = true;
        api.redraw();
      };
      const automatic = async () => {
        if (picking) return;
        picker.rest(); // makes room for the cut-out model
        const label = 'Finding the subject…';
        const auto = await busy(label, makeAuto, { over: () => api.shimmer({ label }) });
        if (active !== api) return;
        hint();
        if (!auto) return;
        snapshot();
        cur = copyCanvas(auto, W, H);
        api.redraw();
      };
      api.$('#tReset').onclick = (e) => openMenu(e.currentTarget, [
        { label: 'Automatic cut-out', icon: 'sparkles', action: automatic },
        { label: 'Whole photo', icon: 'image', action: wholePhoto },
      ]);
    },
  );
  picker.rest();
  return out;
}

/** Paint over something and it is replaced with its surroundings. Resolves to a canvas or null. */
export function retouch(source) {
  const W = source.width;
  const H = source.height;
  const long = Math.max(W, H);
  let src = source;
  let mask = makeCanvas(W, H);
  const history = [];
  let last = null;
  let painted = false;
  return openTool(
    'Retouch', W, H,
    `<p class="tool-card">Paint over anything you want gone, then let go. Several small strokes work better than one large one.</p>
     <div class="tool-card">${slider('tSize', 'Brush size', 1, 100, 30)}</div>`,
    (api) => {
      const { ctx, canvas } = api;
      const size = () => ((+api.$('#tSize').value / 100) ** 1.6 * 0.3 + 0.006) * long;
      cursorRing(api, size);
      const undoBtn = api.$('[data-t="undo"]');
      api.redraw = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = 0.55;
        ctx.drawImage(mask, 0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = 1;
      };
      const paint = (a, b) => {
        const c = mask.getContext('2d');
        c.strokeStyle = '#ff2f6d';
        stroke(c, a, b, size());
        painted = true;
        api.redraw();
      };
      api.onDown = (p) => paint((last = p), p);
      api.onMove = (p) => {
        if (!last) return;
        paint(last, p);
        last = p;
      };
      api.onUp = async () => {
        last = null;
        if (!painted) return;
        painted = false;
        const area = mask;
        mask = makeCanvas(W, H);
        const out = await busy('Retouching…', () => inpaint(src, area), { over: () => api.shimmer({ area }) });
        if (active !== api) return;
        if (out) {
          history.push(src);
          if (history.length > HISTORY) history.shift();
          undoBtn.disabled = false;
          src = out;
        }
        api.redraw();
      };
      api.onAbort = () => {
        last = null;
        painted = false;
        mask = makeCanvas(W, H);
        api.redraw();
      };
      api.onUndo = () => {
        if (!history.length) return;
        src = history.pop();
        undoBtn.disabled = !history.length;
        api.redraw();
      };
      api.onDone = () => api.close(src === source ? null : src);
    },
  );
}

/** Runs the AI enhancer, then compares before and after. Resolves to a canvas or null. */
export async function aiEnhance(source) {
  const { w: W, h: H } = enhancedSize(source.width, source.height);
  const after = makeCanvas(W, H);
  const stopper = new AbortController();
  const allowSleep = await keepAwake();
  const out = await openTool(
    'Enhance', W, H,
    `<div class="tool-card enhance"><div class="enhance-run"><div class="enhance-status" role="status"><span>Starting…</span></div>
      <p>Runs on this device and can take a few minutes on a phone. The first use downloads up to 34 MB. Keep this page open.</p></div>
    <div class="enhance-result hidden">${slider('tStrength', 'Strength', 0, 100, 70)}
      <p>Drag across the photo to compare. Pinch or scroll to zoom. AI redraws fine detail, so check logos, small text and fabric before you use it.</p></div></div>`,
    (api) => {
      const { ctx, canvas } = api;
      const done = api.$('[data-t="done"]');
      const text = api.$('.enhance-status span');
      let split = null; // no comparison while it runs
      done.disabled = true;
      api.$('[data-t="undo"]').classList.add('hidden');
      const strength = () => +api.$('#tStrength').value / 100;
      api.redraw = () => {
        const { width: w, height: h } = canvas;
        const x = split === null ? 0 : split * w;
        ctx.clearRect(0, 0, w, h);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, w, h);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, 0, w - x, h);
        ctx.clip();
        // A cut-out needs its old pixels cleared first, or they would show at soft edges.
        if (split !== null && strength() === 1) ctx.clearRect(x, 0, w - x, h);
        ctx.globalAlpha = strength();
        ctx.drawImage(after, 0, 0, w, h);
        ctx.restore();
        if (split === null) return;
        const px = w / canvas.getBoundingClientRect().width; // one screen pixel
        ctx.fillStyle = '#fff';
        ctx.fillRect(x - px, 0, 2 * px, h);
        ctx.font = `700 ${13 * px}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
        ctx.textBaseline = 'middle';
        for (const [label, side] of [['Before', -1], ['After', 1]]) {
          const tw = ctx.measureText(label).width + 16 * px;
          const tx = side < 0 ? x - tw - 8 * px : x + 8 * px;
          ctx.fillStyle = 'rgba(0,0,0,.65)';
          ctx.fillRect(tx, 10 * px, tw, 24 * px);
          ctx.fillStyle = '#fff';
          ctx.fillText(label, tx + 8 * px, 22 * px);
        }
      };
      api.onLayout = () => split !== null && api.redraw();
      api.onDown = api.onMove = (p) => {
        if (split === null) return;
        split = clamp(p.x / W, 0, 1);
        api.redraw();
      };
      api.$('#tStrength').oninput = () => api.redraw();
      api.onDone = () => {
        const a = strength();
        if (a === 0) return api.close(null);
        if (a < 1) {
          const c = copyCanvas(source, W, H);
          const x = c.getContext('2d');
          x.globalAlpha = a;
          x.drawImage(after, 0, 0);
          releaseCanvas(after);
          return api.close(c);
        }
        return api.close(after);
      };
      const show = ({ download, done: n, total, left }) => {
        if (active !== api) return;
        const pct = n ? (n / total) * 100 : download || 0;
        if (!n) text.textContent = download < 100 ? `Loading the model: ${download}%` : 'Starting…';
        else text.textContent = `Enhancing: ${Math.round(pct)}%${n < total ? `, about ${left < 60 ? `${Math.max(1, Math.round(left))} s` : `${Math.ceil(left / 60)} min`} left` : ''}`;
      };
      api.onReady = () => api.shimmer();
      enhancePhoto(source, after, show, stopper.signal).then(
        () => {
          if (active !== api) return;
          split = 0.5;
          done.disabled = false;
          api.$('.enhance-run').classList.add('hidden');
          api.$('.enhance-result').classList.remove('hidden');
          api.redraw();
          api.hand.finish();
        },
        (e) => {
          if (active !== api) return;
          toast(e.message, 'danger', 6000);
          api.close(null);
        },
      );
    },
    2048,
  );
  stopper.abort();
  allowSleep();
  return out;
}

const RATIOS = [['free', 'Free'], ['1', '1:1'], ['0.8', '4:5'], ['0.75', '3:4'], ['1.3333', '4:3'], ['1.7778', '16:9'], ['0.5625', '9:16']];

/** Resolves to { x, y, w, h } as fractions of the image, or null. */
export function cropTool(src, start) {
  const W = src.width;
  const H = src.height;
  let box = { ...(start || { x: 0, y: 0, w: 1, h: 1 }) };
  let ratio = 0;
  let drag = null;
  return openTool('Crop', W, H, `<p class="tool-card">Drag the corners or edges to resize, the middle to move.</p><div class="tool-row"><button class="btn bar-glass" id="tReset">Whole photo</button></div>${modeBar(RATIOS)}`, (api) => {
    const { ctx, canvas } = api;
    api.redraw = () => {
      const { width: w, height: h } = canvas;
      const [x, y, bw, bh] = [box.x * w, box.y * h, box.w * w, box.h * h];
      const u = 1 / (api.scale() / api.k); // canvas px per screen px
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
      ctx.fillStyle = 'rgba(10,12,18,0.6)';
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.rect(x, y, bw, bh);
      ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = u;
      ctx.beginPath();
      for (const t of [1 / 3, 2 / 3]) {
        ctx.moveTo(x + bw * t, y);
        ctx.lineTo(x + bw * t, y + bh);
        ctx.moveTo(x, y + bh * t);
        ctx.lineTo(x + bw, y + bh * t);
      }
      ctx.stroke();
      // Dark first, so the white frame has an edge on a white photo.
      for (const [colour, edge] of [['rgba(0,0,0,0.5)', u], ['#fff', 0]]) {
        ctx.strokeStyle = ctx.fillStyle = colour;
        ctx.lineWidth = 2 * (u + edge);
        ctx.strokeRect(x, y, bw, bh);
        const s = 7 * u + edge;
        for (const [cx, cy] of [[x, y], [x + bw, y], [x, y + bh], [x + bw, y + bh]]) ctx.fillRect(cx - s, cy - s, 2 * s, 2 * s);
      }
    };
    api.onLayout = () => api.redraw?.();
    const fitRatio = () => {
      if (!ratio) return;
      const r = (ratio * H) / W; // in fractions
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      if (box.w / box.h > r) box.w = box.h * r;
      else box.h = box.w / r;
      box.x = cx - box.w / 2;
      box.y = cy - box.h / 2;
    };
    api.onDown = (p) => {
      const q = { x: p.x / W, y: p.y / H };
      const near = 24 / api.scale();
      const hit = (v, at, size) => Math.abs(v - at) * size < near;
      const inX = q.x > box.x - near / W && q.x < box.x + box.w + near / W;
      const inY = q.y > box.y - near / H && q.y < box.y + box.h + near / H;
      const sx = !inY ? 0 : hit(q.x, box.x, W) ? -1 : hit(q.x, box.x + box.w, W) ? 1 : 0;
      const sy = !inX ? 0 : hit(q.y, box.y, H) ? -1 : hit(q.y, box.y + box.h, H) ? 1 : 0;
      if (sx || sy || (inX && inY)) drag = { q, sx, sy, box: { ...box } };
    };
    api.onMove = (p) => {
      if (!drag) return;
      const dx = p.x / W - drag.q.x;
      const dy = p.y / H - drag.q.y;
      const b = drag.box;
      const { sx, sy } = drag;
      if (!sx && !sy) {
        box.x = clamp(b.x + dx, 0, 1 - b.w);
        box.y = clamp(b.y + dy, 0, 1 - b.h);
      } else {
        const min = 0.03;
        let x0 = sx < 0 ? clamp(b.x + dx, 0, b.x + b.w - min) : b.x;
        let x1 = sx > 0 ? clamp(b.x + b.w + dx, b.x + min, 1) : b.x + b.w;
        let y0 = sy < 0 ? clamp(b.y + dy, 0, b.y + b.h - min) : b.y;
        let y1 = sy > 0 ? clamp(b.y + b.h + dy, b.y + min, 1) : b.y + b.h;
        if (ratio) {
          const r = (ratio * H) / W;
          let w = x1 - x0;
          let h = y1 - y0;
          if (!sx || (sy && w / h > r)) w = h * r;
          else h = w / r;
          const room = Math.min(1, (sx < 0 ? b.x + b.w : 1 - b.x) / w, (sy < 0 ? b.y + b.h : 1 - b.y) / h);
          w *= room;
          h *= room;
          if (sx < 0) x0 = x1 - w;
          else x1 = x0 + w;
          if (sy < 0) y0 = y1 - h;
          else y1 = y0 + h;
        }
        box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      api.redraw();
    };
    api.onUp = api.onAbort = () => (drag = null);
    bindModes(api, (m) => {
      ratio = m === 'free' ? 0 : +m;
      fitRatio();
      api.redraw();
    });
    api.$('#tReset').onclick = () => {
      box = { x: 0, y: 0, w: 1, h: 1 };
      fitRatio();
      api.redraw();
    };
    api.onDone = () => api.close(box);
  });
}
