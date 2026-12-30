/** Text and shapes: their layout and drawing. Also turns layers of a design into ones that fit a picture of any size, and back. */
import { makeCanvas } from './studio/fx.js';
import { deepClone } from './util.js';

/* ----------------------------------------------------------------- text */
export const FONTS = {
  Inter: '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif',
  Arial: 'Arial, Helvetica, sans-serif',
  'Arial Black': '"Arial Black", "Arial Bold", Gadget, sans-serif',
  Impact: 'Impact, "Haettenschweiler", "Arial Narrow Bold", sans-serif',
  Verdana: 'Verdana, Geneva, sans-serif',
  'Trebuchet MS': '"Trebuchet MS", "Lucida Grande", sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
  'Times New Roman': '"Times New Roman", Times, serif',
  Didot: 'Didot, "Bodoni MT", "Playfair Display", Georgia, serif',
  'Courier New': '"Courier New", Courier, monospace',
  Script: '"Segoe Script", "Snell Roundhand", "Dancing Script", cursive',
};
const fontOf = (l, px) => `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${px}px ${FONTS[l.font] || `"${l.font}", sans-serif`}`;

const measure = makeCanvas(1, 1).getContext('2d');

/** Line breaks and box of a text layer, in document pixels. */
export function layoutText(l) {
  measure.font = fontOf(l, l.size);
  const spacing = (l.spacing || 0) * l.size;
  const width = (s) => measure.measureText(s).width + spacing * Math.max(0, [...s].length - 1);
  const lines = [];
  for (const raw of String(l.text || ' ').split('\n')) {
    if (!l.wrapW) {
      lines.push(raw);
      continue;
    }
    let cur = '';
    for (const word of raw.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && width(next) > l.wrapW) {
        lines.push(cur);
        cur = word;
      } else cur = next;
    }
    lines.push(cur);
  }
  const widths = lines.map(width);
  const lh = l.size * (l.lineHeight || 1.15);
  const textW = Math.max(l.wrapW || 0, 1, ...widths);
  const pad = l.box?.on ? l.box.pad * l.size : 0;
  let w = textW;
  let h = lh * lines.length;
  let arc = null;
  if (l.curve) {
    // Bend a single line around a circle; the sign picks which way.
    const total = widths.reduce((a, b) => a + b, 0) || 1;
    const angle = (Math.abs(l.curve) / 100) * Math.PI * 1.9;
    const r = total / angle;
    arc = { r, angle, total };
    w = angle >= Math.PI ? 2 * (r + l.size) : 2 * (r + l.size / 2) * Math.sin(angle / 2) + l.size;
    h = r * (1 - Math.cos(Math.min(Math.PI, angle / 2))) + l.size * 1.5;
  }
  return { lines, widths, lh, textW, pad, spacing, arc, w: w + pad * 2, h: h + pad * 2 };
}

export function drawText(ctx, l) {
  const t = layoutText(l);
  const { w, h, pad } = t;
  const xOf = (i) => (l.align === 'left' ? -t.textW / 2 : l.align === 'right' ? t.textW / 2 - t.widths[i] : -t.widths[i] / 2);
  const yOf = (i) => (i - (t.lines.length - 1) / 2) * t.lh;
  if (l.box?.on) {
    ctx.fillStyle = l.box.color;
    const r = (l.box.radius / 100) * (t.lh / 2 + pad);
    if (l.box.perLine && !t.arc) {
      t.lines.forEach((line, i) => {
        if (!line.trim()) return;
        ctx.beginPath();
        ctx.roundRect(xOf(i) - pad, yOf(i) - t.lh / 2 - pad * 0.4, t.widths[i] + pad * 2, t.lh + pad * 0.8, r);
        ctx.fill();
      });
    } else {
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, r);
      ctx.fill();
    }
    if (l.box.knockout) ctx.globalCompositeOperation = 'destination-out';
  }
  ctx.font = fontOf(l, l.size);
  ctx.fillStyle = l.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const each = (line, fn) => {
    let x = 0;
    for (const ch of line) {
      const cw = ctx.measureText(ch).width;
      fn(ch, x, cw);
      x += cw + t.spacing;
    }
  };
  if (t.arc) {
    const { r, total } = t.arc;
    const up = l.curve > 0;
    const cy = up ? -h / 2 + pad + l.size * 0.75 + r : h / 2 - pad - l.size * 0.75 - r;
    each(t.lines.join(' '), (ch, x, cw) => {
      const a = (x + cw / 2 - total / 2) / r;
      ctx.save();
      ctx.translate(Math.sin(a) * r, up ? cy - Math.cos(a) * r : cy + Math.cos(a) * r);
      ctx.rotate(up ? a : -a);
      ctx.fillText(ch, -cw / 2, 0);
      ctx.restore();
    });
  } else {
    t.lines.forEach((line, i) => {
      if (!t.spacing) ctx.fillText(line, xOf(i), yOf(i));
      else each(line, (ch, x) => ctx.fillText(ch, xOf(i) + x, yOf(i)));
    });
  }
  ctx.globalCompositeOperation = 'source-over';
}

/* --------------------------------------------------------------- shapes */
export const SHAPES = ['rect', 'ellipse', 'triangle', 'star', 'badge', 'heart', 'line', 'arrow', 'bubble'];

function shapePath(l, w, h) {
  const p = new Path2D();
  const x = -w / 2;
  const y = -h / 2;
  const poly = (pts) => {
    pts.forEach(([a, b], i) => (i ? p.lineTo(a, b) : p.moveTo(a, b)));
    p.closePath();
  };
  const spikes = (n, inner) =>
    poly(Array.from({ length: n * 2 }, (_, i) => {
      const a = (Math.PI / n) * i - Math.PI / 2;
      const r = i % 2 ? inner : 1;
      return [(Math.cos(a) * r * w) / 2, (Math.sin(a) * r * h) / 2];
    }));
  switch (l.shape) {
    case 'ellipse': p.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'triangle': poly([[0, y], [w / 2, h / 2], [x, h / 2]]); break;
    case 'star': spikes(5, 0.45); break;
    case 'badge': spikes(18, 0.86); break;
    case 'heart':
      p.moveTo(0, h / 2);
      p.bezierCurveTo(x * 1.5, 0, x * 0.9, y * 1.35, 0, y * 0.45);
      p.bezierCurveTo(-x * 0.9, y * 1.35, -x * 1.5, 0, 0, h / 2);
      p.closePath();
      break;
    case 'arrow': {
      const head = Math.min(w * 0.45, h);
      poly([[x, -h / 6], [w / 2 - head, -h / 6], [w / 2 - head, y], [w / 2, 0], [w / 2 - head, h / 2], [w / 2 - head, h / 6], [x, h / 6]]);
      break;
    }
    case 'bubble': {
      const b = h * 0.8;
      p.roundRect(x, y, w, b, Math.min(w, b) * 0.22);
      p.moveTo(x + w * 0.2, y + b - 1);
      p.lineTo(x + w * 0.18, h / 2);
      p.lineTo(x + w * 0.42, y + b - 1);
      p.closePath();
      break;
    }
    default: p.roundRect(x, y, w, h, l.shape === 'line' ? h / 2 : ((l.radius || 0) / 100) * (Math.min(w, h) / 2));
  }
  return p;
}

export function drawShape(ctx, l) {
  const inset = l.strokeW || 0;
  const path = shapePath(l, Math.max(1, l.w - inset), Math.max(1, l.h - inset));
  if (l.fillOn !== false) {
    ctx.fillStyle = l.fill;
    ctx.fill(path);
  }
  if (inset) {
    ctx.strokeStyle = l.stroke;
    ctx.lineWidth = inset;
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  }
}

/** Text boxes follow their content; call after any change to the text. */
export function fitText(l) {
  const t = layoutText(l);
  l.w = t.w;
  l.h = t.h;
  return l;
}

/* --------------------------------------------------- layers for any size */
/** A layer with its place and size as shares of a picture of W x H: of its shorter side u, or shapes of both sides. */
export function packLayer(l, W, H) {
  const u = Math.min(W, H);
  const c = { ...deepClone(l), x: l.x / W, y: l.y / H };
  if (l.type === 'text') Object.assign(c, { size: l.size / u, wrapW: l.wrapW / u });
  else if (l.type === 'photo') Object.assign(c, { w: l.w / u, h: l.h / l.w });
  else Object.assign(c, { w: l.w / W, h: l.h / H, strokeW: l.strokeW / u });
  return c;
}

/** The opposite of packLayer(). */
export function unpackLayer(c, W, H) {
  const u = Math.min(W, H);
  const l = { ...deepClone(c), x: c.x * W, y: c.y * H };
  if (l.type === 'text') return fitText(Object.assign(l, { size: c.size * u, wrapW: c.wrapW * u }));
  if (l.type === 'photo') return Object.assign(l, { w: c.w * u, h: c.w * u * c.h });
  return Object.assign(l, { w: c.w * W, h: c.h * H, strokeW: c.strokeW * u });
}
