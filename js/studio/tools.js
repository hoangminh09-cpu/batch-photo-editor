/** Full-screen pixel tools: Edit cutout, Retouch and Crop. */
import { clamp } from '../util.js';
import { isTouch } from '../platform.js';
import { copyCanvas, floodMask, inpaint, makeCanvas } from './fx.js';
import { $, busy, icon } from './ui.js';

const HISTORY = isTouch ? 4 : 10;
let active = null;
export const toolOpen = () => !!active;
export const cancelTool = () => active?.close(null);

/** Shared shell: header, zoomable canvas, controls. Resolves with close(value). */
function openTool(title, width, height, controls, setup) {
  return new Promise((resolve) => {
    const el = $('tool');
    el.innerHTML = `<header class="tool-head"><button class="btn ghost" data-t="cancel">Cancel</button><h2>${title}</h2>
        <button class="icon-btn" data-t="undo" aria-label="Undo" disabled>${icon('undo', 18)}</button><button class="btn primary" data-t="done">Done</button></header>
      <div class="tool-stage"><canvas></canvas><div class="tool-cursor hidden"></div></div>
      <footer class="tool-foot">${controls}</footer>`;
    el.classList.remove('hidden');
    const stage = el.querySelector('.tool-stage');
    const canvas = el.querySelector('canvas');
    const k = Math.min(1, 1400 / Math.max(width, height));
    canvas.width = Math.round(width * k);
    canvas.height = Math.round(height * k);
    const view = { zoom: 1, x: 0, y: 0, fit: 1 };
    const layout = () => {
      const r = stage.getBoundingClientRect();
      view.fit = Math.min((r.width - 32) / width, (r.height - 32) / height);
      const s = view.fit * view.zoom;
      const mx = Math.max(0, (width * s - r.width) / 2 + 60);
      const my = Math.max(0, (height * s - r.height) / 2 + 60);
      view.x = clamp(view.x, -mx, mx);
      view.y = clamp(view.y, -my, my);
      Object.assign(canvas.style, { width: `${width * s}px`, height: `${height * s}px`, transform: `translate(${view.x}px, ${view.y}px)` });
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
      close(value) {
        removeEventListener('resize', layout);
        active = null;
        el.classList.add('hidden');
        el.replaceChildren();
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
      const r = stage.getBoundingClientRect();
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
      if (e.button) return;
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        if (drawing) api.onAbort?.();
        drawing = false;
        pinch = { ...mid(), zoom: view.zoom };
      } else if (pts.size === 1) {
        drawing = true;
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
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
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
  });
}

const slider = (id, label, min, max, value) =>
  `<label class="tool-slider">${label}<input type="range" id="${id}" min="${min}" max="${max}" value="${value}"></label>`;
const seg = (items, current) =>
  `<div class="seg" role="group">${items.map(([id, label]) => `<button data-mode="${id}" class="${id === current ? 'active' : ''}">${label}</button>`).join('')}</div>`;

function bindSeg(api, onPick) {
  api.$('.seg').onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    api.el.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('active', x === b));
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
export function editCutout(src, mask, makeAuto) {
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

  return openTool(
    'Edit cutout', W, H,
    `${seg([['erase', 'Erase'], ['restore', 'Restore'], ['smartErase', 'Tap to erase'], ['smartRestore', 'Tap to restore']], mode)}
     <div class="tool-row">${slider('tSize', 'Brush size', 1, 100, 25)}${slider('tSoft', 'Soft edge', 0, 100, 20)}${slider('tTol', 'Tap sensitivity', 2, 80, 22)}</div>
     <div class="tool-row"><button class="btn sm" id="tAuto">Original cutout</button><button class="btn sm" id="tNone">No cutout</button><p class="hint">Pinch or scroll to zoom. “Tap” modes select everything nearby with a similar colour.</p></div>`,
    (api) => {
      const { ctx, canvas } = api;
      const size = () => ((+api.$('#tSize').value / 100) ** 1.6 * 0.35 + 0.004) * long;
      const smart = () => mode.startsWith('smart');
      cursorRing(api, () => (smart() ? 0 : size()));
      const undoBtn = api.$('[data-t="undo"]');
      const snapshot = () => {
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
      const paint = (a, b) => {
        const c = cur.getContext('2d');
        c.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
        c.strokeStyle = '#000';
        stroke(c, a, b, size(), +api.$('#tSoft').value / 100);
        c.globalCompositeOperation = 'source-over';
        api.redraw();
      };
      api.onDown = (p) => {
        snapshot();
        if (smart()) {
          const area = floodMask(src, p.x, p.y, +api.$('#tTol').value);
          const c = cur.getContext('2d');
          c.globalCompositeOperation = mode === 'smartErase' ? 'destination-out' : 'source-over';
          c.drawImage(area, 0, 0);
          c.globalCompositeOperation = 'source-over';
          api.redraw();
          return;
        }
        last = p;
        paint(p, p);
      };
      api.onMove = (p) => {
        if (smart() || !last) return;
        paint(last, p);
        last = p;
      };
      api.onUp = () => (last = null);
      api.onUndo = () => {
        if (!history.length) return;
        [cur, untouched] = history.pop();
        undoBtn.disabled = !history.length;
        api.redraw();
      };
      api.onAbort = () => {
        last = null;
        api.onUndo();
      };
      api.onDone = () => api.close(untouched ? 'none' : cur);
      bindSeg(api, (m) => (mode = m));
      api.$('#tNone').onclick = () => {
        snapshot();
        cur = full();
        untouched = true;
        api.redraw();
      };
      api.$('#tAuto').onclick = async () => {
        const auto = await busy('Finding the subject…', makeAuto);
        if (!auto || active !== api) return;
        snapshot();
        cur = copyCanvas(auto, W, H);
        api.redraw();
      };
    },
  );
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
    `<div class="tool-row">${slider('tSize', 'Brush size', 1, 100, 30)}</div><p class="hint">Paint over anything you want gone, then let go. Several small strokes work better than one large one.</p>`,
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
        const out = await busy('Retouching…', () => inpaint(src, area));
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

const RATIOS = [['free', 'Free'], ['1', '1:1'], ['0.8', '4:5'], ['0.75', '3:4'], ['1.3333', '4:3'], ['1.7778', '16:9'], ['0.5625', '9:16']];

/** Resolves to { x, y, w, h } as fractions of the image, or null. */
export function cropTool(src, start) {
  const W = src.width;
  const H = src.height;
  let box = { ...(start || { x: 0, y: 0, w: 1, h: 1 }) };
  let ratio = 0;
  let drag = null;
  return openTool('Crop', W, H, `${seg(RATIOS, 'free')}<div class="tool-row"><button class="btn sm" id="tReset">Whole photo</button><p class="hint">Drag the corners or edges to resize, the middle to move.</p></div>`, (api) => {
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
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * u;
      ctx.strokeRect(x, y, bw, bh);
      ctx.fillStyle = '#fff';
      for (const [cx, cy] of [[x, y], [x + bw, y], [x, y + bh], [x + bw, y + bh]]) ctx.fillRect(cx - 7 * u, cy - 7 * u, 14 * u, 14 * u);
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
    bindSeg(api, (m) => {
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
