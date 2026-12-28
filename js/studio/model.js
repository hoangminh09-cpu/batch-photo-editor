/** Documents, layers, size presets, templates and styles. Data only: no DOM. */
import { deepClone, uid } from '../util.js';
import { layoutText } from './render.js';

/* ---------------------------------------------------------------- sizes */
const S = (group, list) => list.map(([name, w, h]) => ({ group, name, w, h }));
export const SIZES = [
  ...S('Standard', [['Square', 1512, 1512], ['Portrait', 1512, 2016], ['Landscape', 2016, 1512]]),
  ...S('Social', [
    ['Instagram Post', 1080, 1080], ['Instagram Post 4:5', 1080, 1350], ['Instagram Story', 1080, 1920], ['Instagram Reel', 1080, 1920],
    ['TikTok Post', 1080, 1920], ['TikTok Thumbnail', 1080, 1440], ['YouTube Cover', 1280, 720], ['YouTube Channel Art', 2560, 1440],
    ['Facebook Post', 1200, 628], ['Facebook Cover', 820, 312], ['LinkedIn Banner', 820, 312], ['LinkedIn Profile Picture', 800, 800],
    ['Pinterest', 735, 1102], ['WhatsApp Sticker', 512, 512], ['LINE', 1040, 1040],
  ]),
  ...S('Marketplace', [
    ['Amazon', 2000, 2000], ['eBay', 1600, 1600], ['Etsy Square', 2048, 2048], ['Etsy Landscape', 2700, 2025], ['Shopify Square', 2048, 2048],
    ['Shopify Landscape', 2000, 1800], ['Shopify Portrait', 1600, 2000], ['Facebook Marketplace', 1080, 1080], ['Vinted', 800, 600],
    ['Depop', 1280, 1280], ['Poshmark', 1080, 1080], ['Mercari', 1080, 1080], ['Shopee', 1080, 1080], ['Lazada', 1080, 1080],
    ['Mercado Libre', 1080, 1080], ['Nuvemshop', 1080, 1080], ['WhatsApp Business', 1080, 1080], ['OLX', 640, 480], ['Kaufland', 2048, 2048],
    ['Otto Market', 480, 960], ['Zalando', 1800, 2600], ['Rakuten', 700, 700], ['Mercari JP', 720, 720], ['Creema', 600, 600],
    ['BUYMA', 1000, 1000], ['Qoo10', 800, 800], ['Naver Product', 500, 500], ['Naver Banner', 1920, 400], ['Karrot', 1080, 1080],
    ['G Market', 1000, 1000], ['11st', 1000, 1000], ['Auction', 1000, 1000], ['SSG', 720, 720], ['Idus', 1500, 1500],
    ['KakaoTalk Store', 750, 750], ['LINE Shop', 640, 640], ['MOMO', 1000, 1000], ['Shopline Product', 750, 750], ['Shopline Banner', 1500, 2000],
  ]),
];

/* --------------------------------------------------------------- layers */
export const defaultFx = () => ({
  adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, highlights: 0, shadows: 0, sharpen: 0 },
  filter: { name: 'none', amount: 100 },
  blur: { type: 'gaussian', amount: 0, angle: 0 },
  outline: { on: false, width: 30, color: '#ffffff', blur: 0 },
  shadow: { type: 'none', intensity: 45, spread: 35, hardness: 20, dir: 'right', flat: false, dx: 6, dy: 10, blur: 20, color: '#000000' },
  reflection: { on: false, opacity: 40, length: 45, gap: 0, blur: 0 },
  persp: { h: 0, v: 0 },
  tile: { on: false, gap: 20, brick: false },
  gain: null,
});

const base = (type, name, doc) => ({
  id: uid('lyr'), type, name, x: doc.w / 2, y: doc.h / 2, w: 100, h: 100, rot: 0, opacity: 100, blend: 'normal', hidden: false, locked: false, fx: defaultFx(),
});
const unit = (doc) => Math.min(doc.w, doc.h);

export function photoLayer(doc, srcId, iw, ih, name = 'Photo', share = 0.7) {
  const s = Math.min((doc.w * share) / iw, (doc.h * share) / ih);
  return { ...base('photo', name, doc), srcId, maskId: null, crop: null, iw, ih, w: iw * s, h: ih * s, flipH: false, flipV: false };
}

export function textLayer(doc, props = {}) {
  const l = {
    ...base('text', 'Text', doc), text: 'Your text', font: 'Inter', size: Math.round(unit(doc) * 0.09), color: '#12141a', bold: true, italic: false,
    align: 'center', spacing: 0, lineHeight: 1.15, wrapW: 0, curve: 0, box: { on: false, color: '#ffe14d', pad: 0.25, radius: 30, perLine: false, knockout: false }, ...props,
  };
  return fitText(l);
}

/** Text boxes follow their content; call after any change to the text. */
export function fitText(l) {
  const t = layoutText(l);
  l.w = t.w;
  l.h = t.h;
  return l;
}

export function shapeLayer(doc, shape = 'rect', props = {}) {
  const u = unit(doc);
  const thin = shape === 'line' ? 0.02 : shape === 'arrow' ? 0.18 : 0.35;
  return { ...base('shape', shape[0].toUpperCase() + shape.slice(1), doc), shape, w: u * 0.35, h: u * thin, fill: '#ffe14d', fillOn: true, stroke: '#12141a', strokeW: 0, radius: 0, ...props };
}

export function newDoc(name, w, h, bg = { type: 'color', color: '#ffffff' }) {
  return { id: uid('dsn'), name, w: Math.round(w), h: Math.round(h), bg, layers: [] };
}

/** The product: the largest photo, preferring cut-outs. */
export const mainSubject = (doc) =>
  doc.layers.filter((l) => l.type === 'photo' && !l.sticker).sort((a, b) => !!b.maskId - !!a.maskId || b.w * b.h - a.w * a.h)[0] || null;

/** Everything that is measured in document pixels. */
export function scaleLayer(l, s) {
  l.w *= s;
  l.h *= s;
  if (l.type === 'text') {
    l.size *= s;
    l.wrapW *= s;
    fitText(l);
  }
  if (l.strokeW) l.strokeW *= s;
}

/** mode: 'fit' keeps everything visible, 'fill' covers the new size. */
export function resizeDoc(doc, w, h, mode = 'fit') {
  const s = (mode === 'fill' ? Math.max : Math.min)(w / doc.w, h / doc.h);
  for (const l of doc.layers) {
    const cover = l.type !== 'text' && l.w >= doc.w * 0.98 && l.h >= doc.h * 0.98 && !l.rot && l.type === 'shape';
    if (cover) {
      Object.assign(l, { w, h, x: w / 2, y: h / 2 });
      continue;
    }
    // Text pinned near an edge keeps its relative place; the rest scales as a group.
    l.x = w / 2 + (l.x - doc.w / 2) * s;
    l.y = h / 2 + (l.y - doc.h / 2) * s;
    scaleLayer(l, s);
  }
  doc.w = Math.round(w);
  doc.h = Math.round(h);
}

/* ----------------------------------------------------------- templates */
const T = (text, x, y, size, color, props = {}) => ({ type: 'text', text, x, y, size, color, ...props });
const B = (shape, x, y, w, h, fill, props = {}) => ({ type: 'shape', shape, x, y, w, h, fill, ...props });
const grad = (from, to, props = {}) => ({ type: 'gradient', from, to, angle: 180, ...props });
const soft = { type: 'soft', intensity: 40, spread: 30, hardness: 15, dir: 'right' };
const floating = { type: 'floating', intensity: 40, spread: 45, hardness: 10 };

/** x, y, w, h are fractions of the canvas, text size a fraction of its short side. */
export const TEMPLATES = [
  { id: 'white', name: 'Marketplace white', cat: 'Listing', bg: { type: 'color', color: '#ffffff' }, subject: { x: 0.5, y: 0.5, s: 0.85 }, layers: [] },
  { id: 'studio', name: 'Studio', cat: 'Listing', bg: grad('#fdfdfd', '#dcdde1'), subject: { x: 0.5, y: 0.5, s: 0.7, shadow: soft }, layers: [] },
  { id: 'circle', name: 'Spotlight', cat: 'Listing', bg: { type: 'color', color: '#f3ede4' }, subject: { x: 0.5, y: 0.52, s: 0.68, shadow: floating }, layers: [B('ellipse', 0.5, 0.5, 0.8, 0.8, '#e6d3b8', { square: true })] },
  { id: 'podium', name: 'Podium', cat: 'Listing', bg: grad('#e6eefc', '#bcd0f5'), subject: { x: 0.5, y: 0.45, s: 0.58, foot: 0.75 }, layers: [B('ellipse', 0.5, 0.79, 0.78, 0.15, '#9db8ea'), B('ellipse', 0.5, 0.76, 0.78, 0.15, '#f4f8ff')] },
  { id: 'sale', name: 'Big sale', cat: 'Promo', bg: { type: 'color', color: '#ff4b3e' }, subject: { x: 0.5, y: 0.58, s: 0.62, shadow: soft }, layers: [T('SALE', 0.5, 0.26, 0.36, '#ffffff', { font: 'Impact', bold: false }), T('Up to 50% off', 0.5, 0.92, 0.055, '#12141a', { front: true, box: { on: true, color: '#ffe14d', pad: 0.5, radius: 100 } })] },
  { id: 'badge', name: 'Discount badge', cat: 'Promo', bg: grad('#fff3c4', '#ffd84d'), subject: { x: 0.46, y: 0.55, s: 0.72, shadow: soft }, layers: [B('badge', 0.81, 0.2, 0.27, 0.27, '#e5261f', { square: true, front: true }), T('-30%', 0.81, 0.2, 0.08, '#ffffff', { front: true, rot: -10 })] },
  { id: 'arrival', name: 'New arrival', cat: 'Promo', bg: { type: 'color', color: '#1d2b24' }, subject: { x: 0.5, y: 0.6, s: 0.62, shadow: floating }, layers: [T('New arrival', 0.5, 0.14, 0.11, '#f0e6cf', { font: 'Georgia', bold: false, italic: true }), T('AVAILABLE NOW', 0.5, 0.24, 0.032, '#f0e6cf', { spacing: 0.25 })] },
  { id: 'price', name: 'Price tag', cat: 'Promo', bg: { type: 'color', color: '#eef1f4' }, subject: { x: 0.5, y: 0.42, s: 0.62, shadow: soft }, layers: [B('rect', 0.5, 0.89, 1, 0.22, '#12141a'), T('Product name', 0.06, 0.86, 0.055, '#ffffff', { align: 'left' }), T('Free shipping', 0.06, 0.93, 0.034, '#aeb4bf', { align: 'left', bold: false }), T('$49', 0.94, 0.89, 0.11, '#ffe14d', { align: 'right' })] },
  { id: 'split', name: 'Split', cat: 'Social', bg: { type: 'color', color: '#f7c6d4' }, subject: { x: 0.5, y: 0.5, s: 0.7, shadow: soft }, layers: [B('rect', 0.75, 0.5, 0.5, 1, '#e4486f'), T('made with love', 0.5, 0.94, 0.045, '#ffffff', { font: 'Script', front: true })] },
  { id: 'magazine', name: 'Magazine', cat: 'Social', bg: { type: 'color', color: '#e9e4db' }, subject: { x: 0.5, y: 0.57, s: 0.76, shadow: soft }, layers: [T('EDITION', 0.5, 0.15, 0.21, '#12141a', { font: 'Didot', bold: true }), T('No. 01', 0.08, 0.05, 0.03, '#12141a', { align: 'left', bold: false }), T('Winter', 0.92, 0.05, 0.03, '#12141a', { align: 'right', bold: false })] },
  { id: 'frame', name: 'Framed', cat: 'Social', bg: { type: 'color', color: '#cfe3d4' }, subject: { x: 0.5, y: 0.48, s: 0.62, shadow: soft }, layers: [B('rect', 0.5, 0.5, 0.9, 0.9, '#ffffff', { fillOn: false, stroke: '#214d3a', strokeW: 0.008 }), T('Your headline here', 0.5, 0.88, 0.055, '#214d3a', { font: 'Georgia' })] },
  { id: 'curve', name: 'Round label', cat: 'Social', bg: { type: 'color', color: '#ffe14d' }, subject: { x: 0.5, y: 0.54, s: 0.52, shadow: floating }, layers: [T('HANDMADE  ·  SMALL BATCH  ·  NATURAL', 0.5, 0.2, 0.05, '#12141a', { curve: 48 })] },
  { id: 'story', name: 'Quote', cat: 'Social', bg: grad('#6a5cff', '#c05cff', { angle: 135 }), subject: { x: 0.5, y: 0.66, s: 0.5, shadow: floating }, layers: [T('“Best thing\nI bought\nthis year”', 0.5, 0.22, 0.085, '#ffffff', { font: 'Georgia' }), T('★★★★★', 0.5, 0.4, 0.05, '#ffe14d')] },
  { id: 'night', name: 'Dark premium', cat: 'Ads', bg: { type: 'gradient', from: '#3a3f4b', to: '#08090c', radial: true }, subject: { x: 0.5, y: 0.47, s: 0.6, reflection: true }, layers: [T('PURE DESIGN', 0.5, 0.9, 0.045, '#d9c08a', { spacing: 0.4, bold: false })] },
  { id: 'cta', name: 'Shop now', cat: 'Ads', bg: { type: 'color', color: '#d8ecff' }, subject: { x: 0.5, y: 0.5, s: 0.55, shadow: soft }, layers: [T('Made for\nevery day', 0.5, 0.13, 0.085, '#0b3a75'), T('Shop now', 0.5, 0.92, 0.05, '#ffffff', { box: { on: true, color: '#0b3a75', pad: 0.6, radius: 100 } })] },
];

/** Applies a template: replaces background and extras, keeps the user's product. */
export function applyTemplate(doc, tpl) {
  const subject = mainSubject(doc);
  const u = unit(doc);
  doc.bg = deepClone(tpl.bg);
  const behind = [];
  const front = [];
  for (const t of tpl.layers) {
    const { x, y, w, h, square, front: isFront, size, strokeW, box, pad, ...rest } = deepClone(t);
    let l;
    if (rest.type === 'photo') {
      const k = u * w;
      l = { ...photoLayer(doc, rest.srcId, rest.iw, rest.ih), ...rest, id: uid('lyr'), w: k, h: k * h };
    } else if (rest.type === 'text') {
      l = textLayer(doc, { ...rest, size: size * u, wrapW: (rest.wrapW || 0) * u, name: rest.text.split('\n')[0].slice(0, 24) });
      if (box) l.box = { ...l.box, ...box };
      fitText(l);
      // Long lines shrink to fit narrow formats.
      const max = doc.w * 0.94;
      if (l.w > max) scaleLayer(l, max / l.w);
    } else {
      l = shapeLayer(doc, rest.shape, { ...rest, w: square ? w * u : w * doc.w, h: square ? h * u : h * doc.h });
      if (strokeW) l.strokeW = strokeW * u;
    }
    if (rest.fx) l.fx = { ...defaultFx(), ...rest.fx };
    l.x = x * doc.w;
    l.y = y * doc.h;
    if (l.type === 'text' && !rest.saved) l.x += l.align === 'left' ? l.w / 2 : l.align === 'right' ? -l.w / 2 : 0;
    delete l.saved;
    (isFront ? front : behind).push(l);
  }
  if (subject && tpl.subject) {
    const p = tpl.subject;
    const s = Math.min((doc.w * p.s) / subject.w, (doc.h * p.s) / subject.h);
    scaleLayer(subject, s);
    subject.x = p.x * doc.w;
    subject.y = p.foot ? p.foot * doc.h - subject.h / 2 : p.y * doc.h;
    subject.rot = 0;
    const d = defaultFx();
    subject.fx.shadow = { ...d.shadow, ...p.shadow };
    subject.fx.reflection = { ...d.reflection, on: !!p.reflection };
  }
  doc.layers = [...behind, ...(subject ? [subject] : []), ...front];
}

/** Turns the current design into a reusable template. The main subject becomes the replaceable slot. */
export function toTemplate(doc, name) {
  const subject = mainSubject(doc);
  const u = unit(doc);
  const at = doc.layers.indexOf(subject);
  return {
    id: uid('tpl'), name, cat: 'Mine', bg: deepClone(doc.bg),
    subject: subject && { x: subject.x / doc.w, y: subject.y / doc.h, s: Math.max(subject.w / doc.w, subject.h / doc.h), shadow: subject.fx.shadow, reflection: subject.fx.reflection.on },
    layers: doc.layers.filter((l) => l !== subject).map((l) => {
      const c = { ...deepClone(l), x: l.x / doc.w, y: l.y / doc.h, front: doc.layers.indexOf(l) > at, saved: true };
      delete c.id;
      if (l.type === 'text') Object.assign(c, { size: l.size / u, wrapW: l.wrapW / u });
      else if (l.type === 'photo') Object.assign(c, { w: l.w / u, h: l.h / l.w });
      else Object.assign(c, { w: l.w / doc.w, h: l.h / doc.h, strokeW: l.strokeW / u });
      return c;
    }),
  };
}

/* --------------------------------------------------------------- styles */
export const TEXT_STYLES = [
  { name: 'Headline', props: { text: 'Headline', font: 'Inter', bold: true } },
  { name: 'Elegant', props: { text: 'Elegant', font: 'Didot', bold: false } },
  { name: 'Impact', props: { text: 'IMPACT', font: 'Impact', bold: false } },
  { name: 'Script', props: { text: 'Handwritten', font: 'Script', bold: false } },
  { name: 'Label', props: { text: 'NEW IN', bold: true, spacing: 0.15, box: { on: true, color: '#ffe14d', pad: 0.35, radius: 20, perLine: false, knockout: false } } },
  { name: 'Pill', props: { text: 'Shop now', bold: true, color: '#ffffff', box: { on: true, color: '#12141a', pad: 0.5, radius: 100, perLine: false, knockout: false } } },
  { name: 'Knockout', props: { text: 'CUT OUT', font: 'Arial Black', bold: true, box: { on: true, color: '#e4486f', pad: 0.3, radius: 10, perLine: false, knockout: true } } },
  { name: 'Arc', props: { text: 'AROUND THE WORLD', bold: true, curve: 45 } },
  { name: 'Neon', props: { text: 'Neon', color: '#ffffff', bold: true }, outline: { on: true, width: 45, color: '#ff2fd0', blur: 45 } },
  { name: 'Sticker', props: { text: 'Sticker!', font: 'Arial Black', color: '#e5261f' }, outline: { on: true, width: 60, color: '#ffffff', blur: 0 } },
];

export const GRADIENTS = [
  ['#ffffff', '#e2e3e8'], ['#e8e8ea', '#b5b6bd'], ['#f3e9dc', '#d6bfa3'], ['#fff7d6', '#ffe08a'], ['#ffeadb', '#ffb98a'],
  ['#e5f7e6', '#a5dcae'], ['#e5f1ff', '#a3c8ff'], ['#ffe8f1', '#ffb0cd'], ['#c9b8ff', '#7b5cff'], ['#3a3f4b', '#0d0f14'],
].map(([from, to]) => ({ type: 'gradient', from, to, angle: 180 }));

export const COLORS = ['#ffffff', '#f2f2f2', '#d4d4d4', '#9a9a9a', '#474747', '#000000', '#f3ede4', '#ffe14d', '#ffb347', '#ff4b3e', '#f7c6d4', '#e4486f', '#c9b8ff', '#6a5cff', '#d8ecff', '#2563eb', '#cfe3d4', '#2f9e62', '#214d3a', '#7a4a2b'];

export const PALETTES = [
  ['Warm', ['#fff3e0', '#ffcc80', '#ff8a65', '#d84315', '#4e342e']],
  ['Fresh', ['#e8f5e9', '#a5d6a7', '#4db6ac', '#00796b', '#1b3a34']],
  ['Bold', ['#ffe14d', '#ff4b3e', '#6a5cff', '#12141a', '#ffffff']],
  ['Calm', ['#f3ede4', '#d6c6b0', '#a3b1a2', '#6f7f86', '#2f3a40']],
];

export const SCENE_PROMPTS = {
  Studio: ['studio white', 'pink studio', 'blue studio', 'warm orange studio'],
  Surfaces: ['white marble', 'wooden table', 'concrete', 'kitchen tiles'],
  Outdoors: ['beach sand', 'ocean water', 'sunset', 'forest bokeh'],
  Mood: ['pastel shapes', 'dark luxury bokeh', 'garden leaves', 'night'],
};

/** Prompts for the optional connected AI service. */
export const AI_TOOLS = [
  { id: 'studio-shot', name: 'Studio shot', icon: 'camera', prompt: 'Professional studio product photograph of this exact product. Keep its shape, colours, logos and text unchanged. Soft diffused lighting, seamless backdrop, natural contact shadow.' },
  { id: 'scene', name: 'AI background', icon: 'image', prompt: 'Place this exact product, unchanged, in a realistic scene that suits it, with matching light and a natural shadow.' },
  { id: 'model', name: 'Virtual model', icon: 'user', prompt: 'Fashion e-commerce photo of a professional adult model wearing this exact garment. Keep the garment unchanged. Neutral studio background, full body, natural pose.' },
  { id: 'mannequin', name: 'Ghost mannequin', icon: 'shirt', prompt: 'Ghost mannequin e-commerce photo of this exact garment: worn shape with no person or mannequin visible, clean white background.' },
  { id: 'flatlay', name: 'Flat lay', icon: 'layout', prompt: 'Neat top-down flat lay photo of this exact product, wrinkle-free, on a light neutral surface with a soft shadow.' },
  { id: 'angle', name: 'New angle', icon: 'rotate', prompt: 'The same product photographed from a three-quarter angle. Keep materials, colours, logos and proportions consistent.' },
  { id: 'edit', name: 'Describe an edit', icon: 'edit', prompt: '' },
];
