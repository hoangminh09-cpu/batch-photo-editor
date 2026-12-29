/** The editor's side panel. Controls carry a path (data-p) into the selected layer (L.) or design (D.). */
import { computeCutout } from '../imageproc.js';
import { clamp, deepClone, uid } from '../util.js';
import { dataUrlToBlob, generateScenes, loadRecentBackgrounds, rememberBackground } from '../ai.js';
import { handoff } from '../handoff.js';
import { isTouch, saveFiles } from '../platform.js';
import { AI_TOOLS, COLORS, GRADIENTS, PALETTES, SCENE_PROMPTS, TEMPLATES, TEXT_STYLES, applyTemplate, defaultFx, fitText, mainSubject, photoLayer, scaleLayer, shapeLayer, textLayer, toTemplate } from './model.js';
import { sizeList } from '../sizes.js';
import { FONTS, SHAPES, blobToCanvas, canvasBlob, dropCaches, drawDoc, layerBitmap, loadImage, photoCanvas, renderDoc, storeImage } from './render.js';
import { FILTERS, copyCanvas, extractPalette } from './fx.js';
import { DEFAULTS, checkUrl, editImage, generateImages, getService, setService } from './ai-service.js';
import { MOTIONS, drawFrame, recordVideo, videoType } from './video.js';
import { sdb } from './db.js';
import * as E from './editor.js';
import { $, askConfirm, askText, busy, closeModal, esc, icon, openModal, pickFiles, toast } from './ui.js';
import { openMenu } from '../menu.js';

const { ed } = E;
const panel = $('panel');
const rail = $('rail');

const TABS = [['edit', 'Edit', 'sliders'], ['background', 'Background', 'palette'], ['insert', 'Add', 'plus'], ['resize', 'Resize', 'expand'], ['more', 'More', 'more']];
/** Panels behind More. Each opens with a way back. */
const MORE = [
  ['templates', 'Templates', 'Ready-made product layouts', 'layout'], ['layers', 'Layers', 'Order, hide and lock', 'layers'], ['brand', 'Brand', 'Your colours, logos and fonts', 'store'],
  ['animate', 'Animate', 'Turn the design into a video', 'play'], ['ai', 'AI studio', 'Models, flat lays, written edits', 'user'],
];
export const ui = { tab: 'edit', open: new Set(['Text', 'Shape', 'Shadow']), bg: 'color', scenes: [], prompt: '', sizeQuery: '', resizeMode: 'fit', aiTool: 'studio-shot', aiPrompt: '', aiResults: [], motion: 'push', seconds: 5, starter: null };

/* --------------------------------------------------------------- brand */
export const brand = { id: 'main', palettes: [], logos: [], backgrounds: [], texts: [], fonts: [], voice: '' };
export async function loadBrand() {
  Object.assign(brand, await sdb.get('brand', 'main').catch(() => null));
  for (const f of brand.fonts) await useFont(f).catch(() => {});
}
const saveBrand = () => sdb.put('brand', deepClone(brand));
async function useFont(f) {
  const blob = await sdb.getBlob(f.blobId);
  document.fonts.add(await new FontFace(f.name, await blob.arrayBuffer()).load());
}
const thumbs = new Map(); // blob id -> object URL
async function thumbUrl(id) {
  if (!thumbs.has(id)) {
    const c = copyCanvas(await loadImage(id));
    const s = 160 / Math.max(c.width, c.height);
    thumbs.set(id, URL.createObjectURL(await canvasBlob(copyCanvas(c, c.width * s, c.height * s))));
  }
  return thumbs.get(id);
}

/* ------------------------------------------------------------ controls */
const root = (path) => [path[0] === 'L' ? E.selected() : ed.doc, path.slice(2).split('.')];
function read(path) {
  const [obj, keys] = root(path);
  return keys.reduce((o, k) => o?.[k], obj);
}
function write(path, value) {
  let [obj, keys] = root(path);
  if (!obj) return;
  for (const k of keys.slice(0, -1)) obj = obj[k] ??= {};
  obj[keys.at(-1)] = value;
  const l = E.selected();
  if (path[0] === 'L' && l?.type === 'text') fitText(l);
}
const round = (v) => Math.round(v * 100) / 100;

const slide = (label, path, min, max, step = 1, fallback = 0) => {
  const v = read(path) ?? fallback;
  return `<div class="slider-row"><label class="field-label"><span>${label}</span><output class="val">${round(v)}</output></label>
    <input type="range" data-p="${path}" data-reset="${fallback}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${label}"></div>`;
};
const color = (label, path) => {
  const own = [...new Set(brand.palettes.flatMap((p) => p.colors))].slice(0, 10);
  return `<div class="field color-field"><span class="field-label">${label}</span><div class="input-row"><input type="color" class="color-input" data-p="${path}" value="${read(path) || '#000000'}" aria-label="${label}">
    ${own.map((c) => `<button class="dot" style="background:${c}" data-setcolor="${c}" data-for="${path}" aria-label="${c}"></button>`).join('')}
    ${window.EyeDropper ? `<button class="btn sm" data-eyedrop="${path}">Pick</button>` : ''}</div></div>`;
};
const choice = (path, options, fallback) => {
  const v = read(path) ?? fallback;
  return `<div class="seg wrap" role="group">${options.map(([id, label]) => `<button data-set="${path}" data-v="${esc(JSON.stringify(id))}" class="${v === id ? 'active' : ''}" aria-pressed="${v === id}">${label}</button>`).join('')}</div>`;
};
const check = (label, path) => `<label class="check"><input type="checkbox" data-p="${path}" ${read(path) ? 'checked' : ''}><span>${label}</span></label>`;
const toggle = (label, hint, path, ic) => `<label class="switch-row">${icon(ic, 20)}<span><b>${label}</b><small>${hint}</small></span><input type="checkbox" role="switch" data-p="${path}" ${read(path) ? 'checked' : ''}></label>`;
const act = (id, label, ic, extra = '') => `<button class="tool-btn ${extra}" data-act="${id}">${icon(ic, 18)}<span>${label}</span></button>`;
const group = (title, body, mark = false) =>
  `<details class="group" data-group="${title}" ${ui.open.has(title) ? 'open' : ''}><summary>${title}${mark ? '<i class="on" title="In use"></i>' : ''}${icon('chevronDown', 15)}</summary><div class="group-body">${body}</div></details>`;
const swatch = (attr, style, label, on) => `<button class="swatch-btn ${on ? 'active' : ''}" ${attr} aria-label="${esc(label)}" title="${esc(label)}"><span class="swatch-fill ${style ? '' : 'checker'}" style="${style}"></span></button>`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/* ---------------------------------------------------------------- edit */
function editPanel() {
  const l = E.selected();
  if (!l) {
    return `<div class="insp-empty"><div class="big-icon">${icon('sliders', 24)}</div><h3>Nothing selected</h3><p>Tap a photo, text or shape on the canvas to edit it.</p>
      <button class="btn" data-act="photo">${icon('image', 15)} Add a photo</button></div>`;
  }
  const f = l.fx;
  const out = [];
  if (l.type === 'photo') {
    if (ui.starter === l.id) {
      out.push(`<div class="starter">${l.maskId
        ? '<p>Check the edges. <b>Fix cut-out</b> removes leftovers and brings back missing parts. When it looks right, save it with <b>Export</b>.</p>'
        : `<button class="btn primary block" data-act="onwhite">${icon('scissors', 16)} Cut out on white</button><p>Removes the background and centres the product on white. Or pick a tool below.</p>`}</div>`);
    }
    out.push(`<div class="tool-grid">
      ${l.maskId ? act('cutout', 'Fix cut-out', 'brush') : act('removebg', 'Cut-out', 'scissors')}
      ${act('retouch', 'Retouch', 'edit')}${act('crop', 'Crop', 'crop')}${act('aienhance', 'Enhance', 'star')}
      ${act('relight', 'Match background', 'palette', f.gain ? 'hot' : '')}${act('replace', 'Replace', 'image')}</div>
      <div class="under-tools">${l.maskId ? '<button class="btn sm" data-act="restorebg">Restore background</button>' : '<button class="btn sm" data-act="cutout">Cut out by hand</button>'}</div>
      ${toggle('Improve lighting', 'Brightens dark photos', 'L.fx.adjust.light', 'sun')}`);
  }
  if (l.type === 'text') {
    const fonts = [...Object.keys(FONTS), ...brand.fonts.map((x) => x.name)];
    out.push(group('Text', `<textarea class="input" id="textField" rows="2" data-p="L.text" aria-label="Text">${esc(l.text)}</textarea>
      <div class="field" style="margin-top:10px"><select class="input" data-p="L.font" aria-label="Font">${fonts.map((n) => `<option ${n === l.font ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
      ${slide('Size', 'L.size', 8, Math.round(Math.min(ed.doc.w, ed.doc.h) * 0.6), 1)}
      ${color('Colour', 'L.color')}
      ${choice('L.align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']])}
      <div class="checks">${check('Bold', 'L.bold')}${check('Italic', 'L.italic')}</div>
      ${slide('Letter spacing', 'L.spacing', -0.1, 1, 0.01)}${slide('Line spacing', 'L.lineHeight', 0.7, 2.5, 0.05, 1.15)}${slide('Curve', 'L.curve', -100, 100)}
      ${l.wrapW ? '<button class="btn sm" data-act="autowidth">Auto width</button>' : '<p class="hint">Drag a side handle to set a fixed width.</p>'}`));
    out.push(group('Text background', `${check('Show background', 'L.box.on')}${l.box.on ? `${color('Colour', 'L.box.color')}${slide('Spread', 'L.box.pad', 0, 1.5, 0.05)}${slide('Roundness', 'L.box.radius', 0, 100)}
      <div class="checks">${check('Wrap around lines', 'L.box.perLine')}${check('Knockout text', 'L.box.knockout')}</div>` : ''}`, l.box.on));
  }
  if (l.type === 'shape') {
    out.push(group('Shape', `${check('Fill', 'L.fillOn')}${color('Fill colour', 'L.fill')}${color('Border colour', 'L.stroke')}${slide('Border width', 'L.strokeW', 0, Math.round(Math.min(ed.doc.w, ed.doc.h) * 0.08))}${l.shape === 'rect' ? slide('Roundness', 'L.radius', 0, 100) : ''}`));
  }
  const s = f.shadow;
  out.push(group('Shadow', `${choice('L.fx.shadow.type', [['none', 'None'], ['soft', 'Soft'], ['hard', 'Hard'], ['floating', 'Floating'], ['drop', '2D']])}
    ${s.type === 'none' ? '' : slide('Intensity', 'L.fx.shadow.intensity', 0, 100)}
    ${s.type === 'soft' || s.type === 'hard' ? `${choice('L.fx.shadow.dir', [['left', 'Left'], ['right', 'Right'], ['front', 'Front'], ['back', 'Back']])}${choice('L.fx.shadow.flat', [[false, 'Upright'], [true, 'Lying flat']])}` : ''}
    ${s.type === 'drop' ? `${slide('Horizontal', 'L.fx.shadow.dx', -100, 100)}${slide('Vertical', 'L.fx.shadow.dy', -100, 100)}${slide('Blur', 'L.fx.shadow.blur', 0, 100)}` : s.type === 'none' ? '' : `${slide(s.type === 'floating' ? 'Height' : 'Spread', 'L.fx.shadow.spread', 0, 100)}${slide('Hardness', 'L.fx.shadow.hardness', 0, 100)}`}
    ${s.type === 'none' ? '' : color('Colour', 'L.fx.shadow.color')}`, s.type !== 'none'));
  const a = 'L.fx.adjust.';
  out.push(group('Adjust', [['Brightness', 'brightness'], ['Contrast', 'contrast'], ['Highlights', 'highlights'], ['Shadows', 'shadows'], ['Saturation', 'saturation'], ['Warmth', 'warmth'], ['Hue', 'hue']]
    .map(([n, k]) => slide(n, a + k, -100, 100)).join('') + slide('Sharpen', a + 'sharpen', 0, 100) + '<button class="btn sm" data-act="resetadjust">Reset</button>', Object.entries(f.adjust).some(([k, v]) => v && k !== 'light')));
  out.push(group('Filter', `${choice('L.fx.filter.name', FILTERS.map((n) => [n, cap(n)]))}${f.filter.name === 'none' ? '' : slide('Strength', 'L.fx.filter.amount', 0, 100, 1, 100)}`, f.filter.name !== 'none'));
  out.push(group('Blur', `${choice('L.fx.blur.type', [['gaussian', 'Gaussian'], ['bokeh', 'Bokeh'], ['disc', 'Disc'], ['box', 'Box'], ['motion', 'Motion'], ['pixelate', 'Pixelate']])}${slide('Amount', 'L.fx.blur.amount', 0, 100)}${f.blur.type === 'motion' ? slide('Angle', 'L.fx.blur.angle', -90, 90) : ''}`, f.blur.amount > 0));
  out.push(group('Outline', `${check('Show outline', 'L.fx.outline.on')}${f.outline.on ? slide('Width', 'L.fx.outline.width', 1, 100) + slide('Blur', 'L.fx.outline.blur', 0, 100) + color('Colour', 'L.fx.outline.color') : ''}`, f.outline.on));
  out.push(group('Reflection', `${check('Show reflection', 'L.fx.reflection.on')}${f.reflection.on ? slide('Opacity', 'L.fx.reflection.opacity', 0, 100) + slide('Falloff', 'L.fx.reflection.length', 5, 100) + slide('Distance', 'L.fx.reflection.gap', -30, 100) + slide('Blur', 'L.fx.reflection.blur', 0, 100) : ''}`, f.reflection.on));
  out.push(group('Perspective', slide('Horizontal', 'L.fx.persp.h', -100, 100) + slide('Vertical', 'L.fx.persp.v', -100, 100), !!(f.persp.h || f.persp.v)));
  out.push(group('Position', `<div class="tool-grid six">${[['left', 'Left'], ['center', 'Centre'], ['right', 'Right'], ['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']].map(([id, n]) => `<button class="btn sm" data-align="${id}">${n}</button>`).join('')}</div>
    <div class="tool-grid six"><button class="btn sm" data-order="top">To front</button><button class="btn sm" data-order="up">Forward</button><button class="btn sm" data-order="down">Backward</button><button class="btn sm" data-order="bottom">To back</button>
    ${l.type === 'photo' ? '<button class="btn sm" data-act="fliph">Flip ↔</button><button class="btn sm" data-act="flipv">Flip ↕</button>' : ''}</div>
    ${slide('Rotate', 'L.rot', -180, 180)}<button class="btn sm" data-act="fillcanvas">Fill canvas</button>`));
  out.push(group('Blend and pattern', `${slide('Opacity', 'L.opacity', 0, 100, 1, 100)}${choice('L.blend', [['normal', 'Normal'], ['multiply', 'Multiply'], ['darken', 'Darken'], ['screen', 'Screen'], ['lighten', 'Lighten']])}
    ${check('Repeat as a pattern', 'L.fx.tile.on')}${f.tile.on ? slide('Gap', 'L.fx.tile.gap', 0, 200) + check('Brick layout', 'L.fx.tile.brick') : ''}`, l.opacity < 100 || l.blend !== 'normal' || f.tile.on));
  return `<div class="layer-head"><b>${esc(l.name)}</b><button class="icon-btn sm" data-act="duplicate" title="Duplicate" aria-label="Duplicate">${icon('duplicate', 16)}</button>
    <button class="icon-btn sm danger" data-act="delete" title="Delete" aria-label="Delete">${icon('trash', 16)}</button><button class="icon-btn sm" data-menu="style" title="More" aria-label="More options">${icon('more', 16)}</button></div>${out.join('')}`;
}
let styleClip = null;

/* ---------------------------------------------------------- background */
function backgroundPanel() {
  const { bg } = ed.doc;
  const parts = {
    color: () => `<div class="swatches">${swatch('data-bg=\'{"type":"transparent"}\'', '', 'Transparent', bg.type === 'transparent')}
      ${COLORS.map((c) => swatch(`data-bg='{"type":"color","color":"${c}"}'`, `background:${c}`, c, bg.type === 'color' && bg.color === c)).join('')}</div>
      ${bg.type === 'color' ? color('Custom colour', 'D.bg.color') : ''}`,
    gradient: () => `<div class="swatches">${GRADIENTS.map((g) => swatch(`data-bg='${JSON.stringify(g)}'`, `background:linear-gradient(${g.from},${g.to})`, `${g.from} to ${g.to}`, bg.type === 'gradient' && bg.from === g.from && bg.to === g.to)).join('')}</div>
      ${bg.type === 'gradient' ? `${color('From', 'D.bg.from')}${color('To', 'D.bg.to')}${bg.radial ? '' : slide('Angle', 'D.bg.angle', 0, 360, 1, 180)}${check('Radial', 'D.bg.radial')}` : ''}`,
    image: () => `<button class="btn block" data-act="bgimage">${icon('upload', 15)} Upload an image</button>
      <div class="thumbs">${brand.backgrounds.map((b) => `<button data-brandbg="${b.id}" title="${esc(b.name)}"><img data-blob="${b.blobId}" alt="${esc(b.name)}"></button>`).join('')}</div>`,
    scenes: () => `<div class="field"><textarea class="input" id="scenePrompt" rows="2" placeholder="Describe a background: “white marble”, “sunset”…" aria-label="Describe a background">${esc(ui.prompt)}</textarea></div>
      <button class="btn primary block" data-act="scenes">${icon('sparkles', 15)} Generate 4 backgrounds</button>
      <p class="hint">${getService() ? 'Uses your connected AI service.' : 'Drawn on this device from keywords, so results are simple. For photo-real scenes, connect a service in More, AI studio.'}</p>
      ${ui.scenes.length ? `<div class="ai-candidates">${ui.scenes.map((c, i) => `<button class="ai-candidate" data-scene="${i}"><img src="${c.dataUrl}" alt="Background ${i + 1}"></button>`).join('')}</div>` : ''}
      ${Object.entries(SCENE_PROMPTS).map(([n, list]) => `<div class="panel-title" style="margin-top:14px">${n}</div><div class="chips">${list.map((p) => `<button class="btn chip" data-prompt="${p}">${p}</button>`).join('')}</div>`).join('')}
      ${recents().length ? `<div class="panel-title" style="margin-top:14px">Recent</div><div class="recent-row">${recents().map((r, i) => `<button class="recent-item" data-recent="${i}"><img src="${r.dataUrl}" alt="${esc(r.prompt)}"></button>`).join('')}</div>` : ''}`,
  };
  return `<div class="seg" role="group">${[['color', 'Colour'], ['gradient', 'Gradient'], ['image', 'Image'], ['scenes', 'AI']].map(([id, n]) => `<button data-bgtab="${id}" class="${ui.bg === id ? 'active' : ''}">${n}</button>`).join('')}</div>
    <div style="margin-top:14px">${parts[ui.bg]()}</div>
    ${bg.type === 'image' ? `<div class="panel-title" style="margin-top:18px">Background image</div>${slide('Zoom', 'D.bg.zoom', 100, 300, 1, 100)}${slide('Left / right', 'D.bg.px', 0, 100, 1, 50)}${slide('Up / down', 'D.bg.py', 0, 100, 1, 50)}
      ${slide('Blur', 'D.bg.blur', 0, 100)}${slide('Brightness', 'D.bg.adjust.brightness', -100, 100)}${slide('Saturation', 'D.bg.adjust.saturation', -100, 100)}${slide('Warmth', 'D.bg.adjust.warmth', -100, 100)}
      <button class="btn sm" data-act="savebg">${icon('store', 14)} Save to brand library</button>` : ''}`;
}
const recents = () => loadRecentBackgrounds();

async function setBackgroundBlob(blob) {
  const c = await blobToCanvas(blob, 2400);
  ed.doc.bg = { type: 'image', blobId: await E.storePhoto(c), zoom: 100, px: 50, py: 50, blur: 0 };
  await E.refresh();
  E.commit();
}

export async function makeScenes(prompt) {
  ui.prompt = prompt || 'studio white';
  ui.bg = 'scenes';
  await E.editing('Creating backgrounds…', async () => {
    if (getService()) {
      const blobs = await generateImages(`Empty background scene for a product photo, no products, no text, no people: ${withVoice(ui.prompt)}. Leave clear space in the middle.`, ed.doc.w, ed.doc.h, 4);
      ui.scenes = await Promise.all(blobs.map(async (blob, i) => {
        const c = await blobToCanvas(blob, 256);
        return { id: uid('scene'), prompt: ui.prompt, seed: i, blob, dataUrl: c.toDataURL('image/jpeg', 0.7) };
      }));
    } else ui.scenes = await generateScenes(ui.prompt, 4);
    await useScene(ui.scenes[0]);
  });
  renderPanel();
}
async function useScene(s) {
  const c = await blobToCanvas(s.blob, 160);
  rememberBackground({ ...s, dataUrl: s.blob.size < 3e5 ? s.dataUrl : c.toDataURL('image/jpeg', 0.7) });
  await setBackgroundBlob(s.blob);
}

/* ------------------------------------------------------ insert and text */
const STICKERS = ['⭐', '🔥', '❤️', '✨', '🎁', '🛒', '✅', '⚡', '🌿', '👍', '🎉', '💧'];
const insertPanel = () => `<div class="tool-grid">${act('photo', 'Photo', 'image')}${isTouch ? act('camera', 'Camera', 'camera') : ''}<button class="tool-btn" data-textstyle="-1">${icon('text', 18)}<span>Text</span></button></div>
  <div class="panel-title" style="margin-top:18px">Shapes</div><div class="tool-grid four">${SHAPES.map((s) => `<button class="tool-btn" data-shape="${s}"><canvas width="44" height="44" data-shapeicon="${s}"></canvas><span>${cap(s)}</span></button>`).join('')}</div>
  <div class="panel-title" style="margin-top:18px">Stickers</div><div class="stickers">${STICKERS.map((s) => `<button data-sticker="${s}">${s}</button>`).join('')}</div>
  <div class="panel-title" style="margin-top:18px">Text styles</div><div class="style-grid">${TEXT_STYLES.map((s, i) => `<button data-textstyle="${i}" aria-label="${s.name}"><canvas width="260" height="120" data-stylepreview="${i}"></canvas></button>`).join('')}</div>
  ${brand.logos.length ? `<div class="panel-title" style="margin-top:18px">Logos and cut-outs</div>${logoThumbs()}` : ''}
  ${brand.texts.length ? `<div class="panel-title" style="margin-top:18px">Your texts</div>${brand.texts.map((t) => `<button class="btn block" style="margin-bottom:6px" data-brandtext="${t.id}">${esc(t.layer.text.slice(0, 40))}</button>`).join('')}` : ''}`;
const logoThumbs = () => `<div class="thumbs">${brand.logos.map((b) => `<button data-logo="${b.id}" title="${esc(b.name)}"><img data-blob="${b.blobId}" alt="${esc(b.name)}"></button>`).join('')}</div>`;

const morePanel = () => `${MORE.map(([id, n, desc, ic]) => `<button class="more-row" data-goto="${id}">${icon(ic, 20)}<span><b>${n}</b><small>${desc}</small></span>${icon('chevronDown', 16)}</button>`).join('')}`;

function preview(canvas, layer, doc) {
  const s = canvas.width / doc.w;
  drawDoc(canvas.getContext('2d'), { ...doc, layers: [layer] }, s);
  dropCaches(ed.doc.layers.map((l) => l.id));
}

/* ----------------------------------------------------------- templates */
let ownTemplates = [];
export async function loadTemplates() {
  ownTemplates = await sdb.all('templates').catch(() => []);
}
const allTemplates = () => [...ownTemplates, ...TEMPLATES];
const templatesPanel = () => `<button class="btn block" data-act="savetemplate">${icon('plus', 15)} Save this design as a template</button>
  <p class="hint">Templates keep your product and replace everything else.</p>
  ${['Mine', 'Listing', 'Promo', 'Social', 'Ads'].map((c) => {
    const list = allTemplates().filter((t) => t.cat === c);
    return list.length ? `<div class="panel-title" style="margin-top:16px">${c}</div><div class="tpl-grid">${list.map((t) => `<div class="tpl"><button data-tpl="${t.id}"><canvas data-tplpreview="${t.id}"></canvas><span>${esc(t.name)}</span></button>${c === 'Mine' ? `<button class="icon-btn sm tpl-del" data-tpldel="${t.id}" aria-label="Delete template">${icon('trash', 14)}</button>` : ''}</div>`).join('')}</div>` : '';
  }).join('')}`;

let previewRun = 0;
/** Shows every template with the user's own product. */
async function drawTemplatePreviews() {
  const run = ++previewRun;
  for (const cv of panel.querySelectorAll('[data-tplpreview]')) {
    const tpl = allTemplates().find((t) => t.id === cv.dataset.tplpreview);
    const w = 240;
    const h = clamp((w * ed.doc.h) / ed.doc.w, 120, 420);
    const doc = { ...deepClone(ed.doc), w: 1000, h: (1000 * h) / w };
    const subject = mainSubject(doc);
    doc.layers = subject ? [{ ...subject, id: uid('pre') }] : [];
    applyTemplate(doc, tpl);
    const c = await renderDoc(doc, { scale: w / 1000, quality: 160 });
    if (run !== previewRun || !cv.isConnected) return;
    cv.width = c.width;
    cv.height = c.height;
    cv.getContext('2d').drawImage(c, 0, 0);
    dropCaches(ed.doc.layers.map((l) => l.id));
    await new Promise((r) => setTimeout(r));
  }
  E.refresh();
}

/* -------------------------------------------------------------- resize */
function resizePanel() {
  const { w, h } = ed.doc;
  const expand = E.canExpand();
  const modes = [['fit', 'Fit'], ['fill', 'Fill'], ...(expand ? [['expand', 'Expand']] : [])];
  if (!expand && ui.resizeMode === 'expand') ui.resizeMode = 'fit';
  return `<div class="field-label"><span>Current size</span><span class="val">${w} × ${h} px</span></div>
    <div class="input-row"><input class="input" id="sizeW" type="number" min="16" max="4096" value="${w}" aria-label="Width"><span>×</span><input class="input" id="sizeH" type="number" min="16" max="4096" value="${h}" aria-label="Height"><button class="btn" data-act="customsize">Apply</button></div>
    <div class="chips" style="margin:10px 0"><button class="btn chip" data-factor="0.5">Half size</button><button class="btn chip" data-factor="2">Double size</button></div>
    <div class="seg" role="group">${modes.map(([id, n]) => `<button data-mode="${id}" class="${ui.resizeMode === id ? 'active' : ''}">${n}</button>`).join('')}</div>
    <p class="hint">${{ fit: 'Everything stays visible.', fill: 'Zooms in until the new size is covered.', expand: 'Continues the picture into the new space, copying its own textures.' }[ui.resizeMode]}</p>
    ${expand ? `<button class="btn block" data-act="expandall">${icon('expand', 15)} Expand on all sides</button>` : ''}
    <input class="input" id="sizeSearch" type="search" placeholder="Search sizes" value="${esc(ui.sizeQuery)}" aria-label="Search sizes" style="margin:14px 0 6px">
    <div id="sizeList">${sizeList(ui.sizeQuery, w, h)}</div>`;
}

async function applySize(w, h, zoomOut) {
  w = clamp(Math.round(w), 16, 4096);
  h = clamp(Math.round(h), 16, 4096);
  await E.resizeTo(w, h, zoomOut ? 'expand' : ui.resizeMode, zoomOut);
  renderPanel();
}

/* -------------------------------------------------- layers, brand, AI */
const layersPanel = () => (ed.doc.layers.length
  ? `<div class="layer-list">${[...ed.doc.layers].reverse().map((l) => `<div class="layer-item ${l.id === ed.sel ? 'active' : ''}" data-layer="${l.id}" draggable="true">
      <span class="licon">${icon({ photo: 'image', text: 'text', shape: 'shapes' }[l.type], 14)}</span><button class="lname" data-pick="${l.id}">${esc(l.type === 'text' ? l.text.split('\n')[0] || 'Text' : l.name)}</button>
      <button class="icon-btn sm" data-lact="up" aria-label="Move up">${icon('arrowUp', 14)}</button><button class="icon-btn sm" data-lact="down" aria-label="Move down">${icon('arrowDown', 14)}</button>
      <button class="icon-btn sm" data-lact="lock" aria-label="${l.locked ? 'Unlock' : 'Lock'}">${icon(l.locked ? 'lock' : 'unlock', 14)}</button><button class="icon-btn sm" data-lact="hide" aria-label="${l.hidden ? 'Show' : 'Hide'}">${icon(l.hidden ? 'eyeOff' : 'eye', 14)}</button></div>`).join('')}</div>`
  : '<p class="hint">No layers yet.</p>') + '<p class="hint">The top row is in front. The background sits behind all layers.</p>';

const brandPanel = () => `<div class="panel-title">Colours</div>${brand.palettes.map((p) => `<div class="palette"><b>${esc(p.name)}</b><button class="icon-btn sm" data-bdel="palettes:${p.id}" aria-label="Delete palette">${icon('trash', 13)}</button><div>${p.colors.map((c) => `<button class="dot" style="background:${c}" data-usecolor="${c}" aria-label="Use ${c}"></button>`).join('')}</div></div>`).join('')}
  <div class="chips"><button class="btn chip" data-act="palette-design">Extract from design</button><button class="btn chip" data-act="palette-custom">Own colours…</button>${PALETTES.map(([n], i) => `<button class="btn chip" data-popular="${i}">+ ${n}</button>`).join('')}</div>
  <div class="panel-title" style="margin-top:18px">Logos and cut-outs</div>${logoThumbs()}<button class="btn sm" data-act="addlogo">${icon('plus', 14)} Add logo</button>
  <div class="panel-title" style="margin-top:18px">Fonts</div>${brand.fonts.map((f) => `<div class="palette"><b style="font-family:'${esc(f.name)}'">${esc(f.name)}</b><button class="icon-btn sm" data-bdel="fonts:${f.id}" aria-label="Delete font">${icon('trash', 13)}</button></div>`).join('')}<button class="btn sm" data-act="addfont">${icon('plus', 14)} Add font file</button>
  <div class="panel-title" style="margin-top:18px">Backgrounds</div><div class="thumbs">${brand.backgrounds.map((b) => `<button data-brandbg="${b.id}"><img data-blob="${b.blobId}" alt="${esc(b.name)}"></button>`).join('')}</div>
  <div class="panel-title" style="margin-top:18px">Look</div><textarea class="input" id="brandVoice" rows="3" placeholder="Describe your brand’s mood and colours. Added to AI prompts." aria-label="Brand look">${esc(brand.voice)}</textarea>
  ${brand.logos.length || brand.backgrounds.length || brand.texts.length ? '<button class="btn sm danger" style="margin-top:14px" data-act="clearbrand">Clear logos, backgrounds and texts</button>' : ''}`;

const withVoice = (p) => (brand.voice ? `${p}. Brand style: ${brand.voice}` : p);

function aiPanel() {
  const s = getService();
  if (!s) {
    return `<div class="insp-empty"><div class="big-icon">${icon('sparkles', 24)}</div><h3>Connect an AI service</h3>
      <p>Studio shots, virtual models, ghost mannequin, new angles and written edits need a large AI model, which cannot run on this page.</p>
      <p>You can use your own key for OpenAI or any compatible service. Your provider charges you for each image.</p><button class="btn primary" data-act="connect">Connect</button></div>`;
  }
  const t = AI_TOOLS.find((x) => x.id === ui.aiTool);
  return `<div class="tool-grid">${AI_TOOLS.map((x) => `<button class="tool-btn ${x.id === ui.aiTool ? 'hot' : ''}" data-aitool="${x.id}">${icon(x.icon, 18)}<span>${x.name}</span></button>`).join('')}</div>
    <div class="field" style="margin-top:14px"><label for="aiPrompt">${t.id === 'edit' ? 'What should change?' : 'Extra wishes (optional)'}</label><textarea class="input" id="aiPrompt" rows="3">${esc(ui.aiPrompt)}</textarea></div>
    <button class="btn primary block" data-act="aigenerate">${icon('sparkles', 15)} Generate</button>
    <button class="btn block" style="margin-top:8px" data-act="aiimage">Create a new image from the text</button>
    <p class="hint">Sends ${t.id === 'edit' ? 'the whole design' : 'the main photo'} and your text to ${esc(new URL(s.url).host)}. AI can change product details, so check the result.</p>
    ${waiting || ui.aiResults.length ? `<div class="ai-candidates">${waiting ? '<button class="ai-candidate" id="aiWait" disabled></button>' : ''}${ui.aiResults.map((r) => `<button class="ai-candidate" data-airesult="${r.id}">${resultInside(r)}</button>`).join('')}</div>` : ''}
    <button class="btn sm ghost" style="margin-top:12px" data-act="connect">Service settings</button>`;
}

export function connectDialog() {
  const s = getService() || DEFAULTS;
  const el = openModal('AI service', `<p class="hint" style="margin:0 0 12px">Works with OpenAI and services that use the same image API.</p>
    <div class="field"><label for="svUrl">Address</label><input class="input" id="svUrl" value="${esc(s.url)}" inputmode="url" autocomplete="off"></div>
    <div class="field"><label for="svModel">Model</label><input class="input" id="svModel" value="${esc(s.model)}" autocomplete="off"></div>
    <div class="field"><label for="svKey">API key</label><input class="input" id="svKey" type="password" value="${esc(s.key)}" autocomplete="off"></div>
    <label class="check"><input type="checkbox" id="svKeep"><span>Remember on this device</span></label>
    <div class="warn-box">The key is stored in this browser and sent only to the address above. Other pages on the same web address could read it, so use a key with a spending limit. Without “Remember”, it is forgotten when you close the tab.</div>
    <p class="hint" id="svError" role="alert"></p>`, { foot: `${getService() ? '<button class="btn danger" id="svOff">Disconnect</button>' : ''}<button class="btn primary" id="svOk">Connect</button>` });
  el.querySelector('#svOk').onclick = () => {
    const get = (id) => el.querySelector(id).value.trim();
    try {
      if (!get('#svKey')) throw new Error('Enter your API key');
      setService({ url: checkUrl(get('#svUrl')), model: get('#svModel') || DEFAULTS.model, key: get('#svKey') }, el.querySelector('#svKeep').checked);
      closeModal();
      renderPanel();
    } catch (e) {
      el.querySelector('#svError').textContent = e.message === 'Failed to construct \'URL\': Invalid URL' ? 'That address is not valid' : e.message;
    }
  };
  const off = el.querySelector('#svOff');
  if (off) off.onclick = () => {
    setService(null);
    closeModal();
    renderPanel();
  };
}

let waiting = false; // for the AI service
const resultInside = (r) => `<img src="${r.url}" alt="AI result"><span>Add to design</span>`;

async function runAi(create) {
  const tool = AI_TOOLS.find((x) => x.id === ui.aiTool);
  const text = ui.aiPrompt.trim();
  if ((create || tool.id === 'edit') && !text) {
    toast('Describe what you want first', 'info');
    return;
  }
  const { doc } = ed;
  const label = 'Waiting for the AI service…';
  let tile = null;
  const over = () => {
    waiting = true;
    renderPanel();
    tile = $('aiWait');
    tile.scrollIntoView({ block: 'nearest' });
    return handoff(tile, create ? null : $('view'), { label });
  };
  const done = await busy(label, async () => {
    let blobs;
    if (create) blobs = await generateImages(withVoice(text), doc.w, doc.h, 1);
    else {
      let c;
      const main = mainSubject(doc);
      if (tool.id === 'edit') c = await renderDoc(doc, { scale: Math.min(1, 1536 / Math.max(doc.w, doc.h)) });
      else {
        if (!main) throw new Error('Add a product photo first');
        await loadImage(main.srcId);
        const p = photoCanvas(main);
        const s = Math.min(1, 1536 / Math.max(p.width, p.height));
        c = copyCanvas(p, p.width * s, p.height * s);
      }
      blobs = await editImage(await canvasBlob(c), withVoice([tool.prompt, text].filter(Boolean).join(' ')), doc.w, doc.h);
    }
    const results = blobs.map((blob) => ({ id: uid('ai'), blob, url: URL.createObjectURL(blob) }));
    if (!results.length) return false;
    ui.aiResults = [...results, ...ui.aiResults].slice(0, 8);
    if (results.length > 1) return false; // the whole list is drawn again
    // The waiting tile becomes the result.
    tile.insertAdjacentHTML('afterbegin', resultInside(results[0]));
    await tile.querySelector('img').decode().catch(() => {});
    tile.removeAttribute('id');
    tile.dataset.airesult = results[0].id;
    tile.disabled = false;
    while (tile.parentElement.children.length > 8) tile.parentElement.lastElementChild.remove();
    return true;
  }, { over });
  waiting = false;
  if (!done) renderPanel();
}

/* ------------------------------------------------------------- animate */
const animatePanel = () => (videoType()
  ? `<div class="tool-grid">${MOTIONS.map(([id, n]) => `<button class="tool-btn ${ui.motion === id ? 'hot' : ''}" data-motion="${id}">${n}</button>`).join('')}</div>
    <div class="slider-row" style="margin-top:14px"><label class="field-label" for="secs"><span>Length</span><output class="val">${ui.seconds} s</output></label><input type="range" id="secs" min="2" max="12" value="${ui.seconds}"></div>
    <button class="btn block" data-act="preview">${icon('play', 15)} Preview</button>
    <button class="btn primary block" style="margin-top:8px" data-act="record">${icon('download', 15)} Save video</button>
    <p class="hint">Moves your product, texts and small shapes. Recording takes as long as the clip; keep this page open. Saves as ${videoType().startsWith('video/mp4') ? 'MP4' : 'WebM'}, without sound.</p>`
  : '<p class="hint">This browser cannot record video.</p>');

let stopPlay = null;
export function playMotion() {
  stopPlay?.();
  const cv = $('view');
  const { doc } = ed;
  const start = performance.now();
  let live = true;
  ed.playing = true;
  $('selBox').classList.add('hidden');
  stopPlay = () => {
    live = false;
    ed.playing = false;
    stopPlay = null;
    if (ed.doc) E.draw();
  };
  const step = () => {
    if (!live) return;
    const t = (performance.now() - start) / 1000 / ui.seconds;
    if (t >= 1 || ed.doc !== doc) return stopPlay?.();
    drawFrame(cv.getContext('2d'), doc, cv.width / doc.w, ui.motion, t);
    requestAnimationFrame(step);
  };
  step();
}

/* -------------------------------------------------------------- render */
const PANELS = { edit: editPanel, background: backgroundPanel, insert: insertPanel, more: morePanel, templates: templatesPanel, resize: resizePanel, layers: layersPanel, brand: brandPanel, ai: aiPanel, animate: animatePanel };

export function renderPanel() {
  if (!ed.doc) return;
  const sub = MORE.find(([id]) => id === ui.tab);
  const current = sub ? 'more' : ui.tab;
  rail.innerHTML = TABS.map(([id, n, ic]) => `<button data-tab="${id}" class="${current === id ? 'active' : ''}" aria-pressed="${current === id}">${icon(ic, 20)}<span>${n}</span></button>`).join('');
  const same = panel.dataset.tab === ui.tab;
  const { scrollTop } = panel;
  panel.innerHTML = (sub ? `<div class="panel-back"><button class="icon-btn" data-goto="more" title="Back to More" aria-label="Back to More">${icon('chevronDown', 18)}</button><h2>${sub[1]}</h2></div>` : '') + PANELS[ui.tab]();
  panel.dataset.tab = ui.tab;
  panel.scrollTop = same ? scrollTop : 0;
  panel.querySelectorAll('img[data-blob]').forEach((img) => thumbUrl(img.dataset.blob).then((u) => (img.src = u)).catch(() => img.parentElement.remove()));
  panel.querySelectorAll('[data-shapeicon]').forEach((c) => preview(c, shapeLayer({ w: 44, h: 44 }, c.dataset.shapeicon, { w: 36, h: { line: 4, arrow: 18, rect: 28, bubble: 32 }[c.dataset.shapeicon] || 34, fill: '#3a3f4b' }), { w: 44, h: 44, bg: { type: 'transparent' } }));
  panel.querySelectorAll('[data-stylepreview]').forEach((c) => {
    const st = TEXT_STYLES[c.dataset.stylepreview];
    const d = { w: 260, h: 120, bg: { type: 'color', color: st.name === 'Neon' ? '#241a3a' : '#f1f2f5' } };
    const l = makeStyled(d, st, 34);
    if (l.w > 220) scaleLayer(l, 220 / l.w);
    preview(c, l, d);
  });
  if (ui.tab === 'templates') drawTemplatePreviews();
}

function makeStyled(doc, st, size) {
  const l = textLayer(doc, { ...deepClone(st.props), ...(size ? { size } : {}) });
  if (st.outline) l.fx.outline = { ...st.outline };
  return l;
}

export function setTab(tab) {
  stopPlay?.();
  ui.tab = tab;
  renderPanel();
}

/* -------------------------------------------------------------- events */
const saveToBrand = async (kind, entry) => {
  brand[kind].push({ id: uid('br'), ...entry });
  await saveBrand();
  renderPanel();
  toast('Saved to your brand library', 'success');
};

const fail = (err) => {
  console.warn(err);
  toast(err?.message || 'Something went wrong', 'danger');
};
async function runAction(id) {
  await ACTIONS[id](E.selected());
  // Undo buttons and labels depend on the result.
  if (ui.tab === 'edit') renderPanel();
}
const menuItem = (id, label, ic) => ({ label, icon: ic, action: () => runAction(id).catch(fail) });

/** Not an action: those draw the panel again, and the menu needs its button to shrink back into. */
const styleMenu = (button) => openMenu(button, [
  menuItem('copystyle', 'Copy style', 'copy'), ...(styleClip ? [menuItem('pastestyle', 'Paste style', 'paste')] : []), menuItem('tobrand', 'Save to brand library', 'store'),
]);

const ACTIONS = {
  removebg: (l) => E.removeBackground(l),
  onwhite: (l) => E.cutOutOnWhite(l),
  restorebg: (l) => E.restoreBackground(l),
  cutout: (l) => E.openCutout(l),
  retouch: (l) => E.openRetouch(l),
  aienhance: (l) => E.openEnhance(l),
  crop: (l) => E.openCrop(l),
  async replace(l) {
    const [f] = await pickFiles();
    if (f) await E.replacePhoto(l, f);
  },
  relight: (l) => E.relight(l),
  duplicate: () => E.duplicate(),
  delete: () => E.removeSelected(),
  copystyle(l) {
    styleClip = { type: l.type, fx: deepClone(l.fx), opacity: l.opacity, blend: l.blend, text: l.type === 'text' ? Object.fromEntries(['font', 'color', 'bold', 'italic', 'align', 'spacing', 'lineHeight', 'box'].map((k) => [k, deepClone(l[k])])) : null };
    toast('Style copied', 'success', 1800);
    renderPanel();
  },
  pastestyle(l) {
    Object.assign(l, { fx: deepClone(styleClip.fx), opacity: styleClip.opacity, blend: styleClip.blend });
    if (l.type === 'text' && styleClip.text) fitText(Object.assign(l, deepClone(styleClip.text)));
    E.commit();
  },
  async tobrand(l) {
    if (l.type === 'text') return saveToBrand('texts', { layer: { ...deepClone(l), rel: l.size / Math.min(ed.doc.w, ed.doc.h) } });
    const c = l.type === 'photo' ? copyCanvas(photoCanvas(l)) : copyCanvas(layerBitmap(l, 1).canvas);
    return saveToBrand('logos', { name: l.name, blobId: await storeImage(c) });
  },
  resetadjust(l) {
    l.fx.adjust = { ...defaultFx().adjust, light: l.fx.adjust.light }; // that switch is not in this group
    E.commit();
  },
  autowidth(l) {
    l.wrapW = 0;
    fitText(l);
    E.commit();
  },
  fliph(l) {
    l.flipH = !l.flipH;
    E.commit();
  },
  flipv(l) {
    l.flipV = !l.flipV;
    E.commit();
  },
  fillcanvas(l) {
    l.rot = 0;
    if (l.type === 'shape') Object.assign(l, { w: ed.doc.w, h: ed.doc.h });
    else scaleLayer(l, l.type === 'text' ? ed.doc.w / l.w : Math.max(ed.doc.w / l.w, ed.doc.h / l.h));
    Object.assign(l, { x: ed.doc.w / 2, y: ed.doc.h / 2 });
    E.commit();
  },
  async photo() {
    const files = await pickFiles({ multiple: true });
    if (files.length) await E.insertPhotos(files);
  },
  async camera() {
    const files = await pickFiles({ camera: true });
    if (files.length) await E.insertPhotos(files);
  },
  async bgimage() {
    const [f] = await pickFiles();
    if (f) await busy('Loading…', () => setBackgroundBlob(f));
    renderPanel();
  },
  scenes: () => makeScenes($('scenePrompt').value.trim()),
  savebg: () => saveToBrand('backgrounds', { name: ui.prompt || 'Background', blobId: ed.doc.bg.blobId }),
  async savetemplate() {
    const name = await askText('Save as template', 'Template name', ed.doc.name);
    if (!name) return;
    const tpl = toTemplate(ed.doc, name);
    await sdb.put('templates', tpl);
    ownTemplates.unshift(tpl);
    renderPanel();
    toast('Template saved', 'success');
  },
  customsize: () => applySize(+$('sizeW').value || ed.doc.w, +$('sizeH').value || ed.doc.h),
  expandall: () => applySize(ed.doc.w, ed.doc.h, 0.75),
  async 'palette-design'() {
    const c = await renderDoc(ed.doc, { scale: Math.min(1, 300 / Math.max(ed.doc.w, ed.doc.h)) });
    const colors = extractPalette(c, 6);
    E.draw();
    if (colors.length) await saveToBrand('palettes', { name: ed.doc.name, colors });
  },
  async 'palette-custom'() {
    const v = await askText('New palette', 'Colour codes, separated by spaces', '#12141a #ffe14d #ffffff', 'Add');
    if (!v) return;
    const colors = [...v.matchAll(/#?([0-9a-f]{6}|[0-9a-f]{3})\b/gi)].map((m) => `#${m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1]}`.toLowerCase());
    if (colors.length) await saveToBrand('palettes', { name: 'My colours', colors: colors.slice(0, 12) });
    else toast('No colour codes found. Use codes like #ff4b3e.', 'warning');
  },
  async addlogo() {
    const [f] = await pickFiles();
    if (!f) return;
    await busy('Saving…', async () => {
      const img = await E.importImage(f);
      let { id } = img;
      // A logo on a plain background is more useful without it.
      const cut = await computeCutout(await sdb.getBlob(id), { ai: 'never' });
      if (cut.ok && cut.coverage > 0.1) id = await storeImage(await blobToCanvas(cut.blob));
      await saveToBrand('logos', { name: img.name, blobId: id });
    });
  },
  async addfont() {
    const [f] = await pickFiles({ accept: '.ttf,.otf,.woff,.woff2' });
    if (!f) return;
    await busy('Adding font…', async () => {
      const name = f.name.replace(/\.[^.]+$/, '').replace(/[^\w -]/g, '') || 'My font';
      const blobId = uid('font');
      await sdb.putBlob(blobId, f);
      await useFont({ name, blobId }).catch(() => {
        throw new Error('That file is not a font this browser can use');
      });
      await saveToBrand('fonts', { name, blobId });
    });
  },
  async clearbrand() {
    if (!(await askConfirm('Clear brand library?', 'Removes saved logos, backgrounds and texts. Designs that use them keep them.', 'Clear'))) return;
    Object.assign(brand, { logos: [], backgrounds: [], texts: [] });
    await saveBrand();
    renderPanel();
  },
  connect: connectDialog,
  aigenerate: () => runAi(false),
  aiimage: () => runAi(true),
  preview: playMotion,
  async record() {
    stopPlay?.();
    const { doc } = ed;
    await busy('Recording…', async (say) => {
      ed.playing = true;
      try {
        const blob = await recordVideo(deepClone(doc), ui.motion, ui.seconds, (t) => say(`Recording… ${Math.round(t * 100)}%`));
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        toast(`Video saved to ${await saveFiles([{ blob, name: `${doc.name.replace(/[\\/:*?"<>|]/g, '-') || 'design'}.${ext}` }], 'Videos')}`, 'success');
      } finally {
        ed.playing = false;
        E.refresh();
      }
    });
  },
};

function applyColor(path, value) {
  write(path, value);
  E.commit();
  renderPanel();
}

const useColor = (c) => {
  const l = E.selected();
  if (l?.type === 'text') l.color = c;
  else if (l?.type === 'shape') l.fill = c;
  else ed.doc.bg = { type: 'color', color: c };
  E.commit();
};

async function onClick(e) {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const d = b.dataset;
  const l = E.selected();
  if (d.menu) styleMenu(b);
  else if (d.act) {
    await runAction(d.act);
  } else if (d.goto) setTab(d.goto);
  else if (d.set) {
    write(d.set, JSON.parse(d.v));
    if (d.set === 'L.fx.shadow.type') l.fx.shadow.hardness = { soft: 15, hard: 85, floating: 20 }[l.fx.shadow.type] ?? l.fx.shadow.hardness;
    if (d.set === 'L.fx.blur.type' && !l.fx.blur.amount) l.fx.blur.amount = 30;
    E.commit();
    renderPanel();
  } else if (d.setcolor) applyColor(d.for, d.setcolor);
  else if (d.eyedrop) {
    const r = await new window.EyeDropper().open().catch(() => null);
    if (r) applyColor(d.eyedrop, r.sRGBHex);
  } else if (d.align) E.alignTo(l, d.align);
  else if (d.order) E.reorder(l, d.order);
  else if (d.bgtab) {
    ui.bg = d.bgtab;
    renderPanel();
  } else if (d.bg) {
    ed.doc.bg = JSON.parse(d.bg);
    E.commit();
    renderPanel();
  } else if (d.prompt) await makeScenes(d.prompt);
  else if (d.scene) {
    await useScene(ui.scenes[d.scene]);
    renderPanel();
  } else if (d.recent) {
    await setBackgroundBlob(dataUrlToBlob(recents()[d.recent].dataUrl));
    renderPanel();
  } else if (d.brandbg) {
    ed.doc.bg = { type: 'image', blobId: brand.backgrounds.find((x) => x.id === d.brandbg).blobId, zoom: 100, px: 50, py: 50, blur: 0 };
    await E.refresh();
    E.commit();
    renderPanel();
  } else if (d.shape) {
    E.addLayer(shapeLayer(ed.doc, d.shape));
    setTab('edit');
  } else if (d.sticker) E.addLayer(textLayer(ed.doc, { text: d.sticker, size: Math.min(ed.doc.w, ed.doc.h) * 0.16, name: 'Sticker' }));
  else if (d.logo) {
    const g = brand.logos.find((x) => x.id === d.logo);
    const c = await loadImage(g.blobId);
    E.addLayer({ ...photoLayer(ed.doc, g.blobId, c.width, c.height, g.name, 0.3), sticker: true });
  } else if (d.textstyle) {
    const st = TEXT_STYLES[d.textstyle];
    const t = st ? makeStyled(ed.doc, st) : textLayer(ed.doc);
    if (t.w > ed.doc.w * 0.9) scaleLayer(t, (ed.doc.w * 0.9) / t.w);
    E.addLayer(t);
    setTab('edit');
    focusText();
  } else if (d.brandtext) {
    const { rel, ...t } = deepClone(brand.texts.find((x) => x.id === d.brandtext).layer);
    E.addLayer(fitText({ ...t, id: uid('lyr'), size: rel * Math.min(ed.doc.w, ed.doc.h), x: ed.doc.w / 2, y: ed.doc.h / 2 }));
  } else if (d.tpl) await E.setTemplate(allTemplates().find((t) => t.id === d.tpl));
  else if (d.tpldel) {
    if (!(await askConfirm('Delete template?', 'Designs made with it are not affected.'))) return;
    await sdb.remove('templates', d.tpldel);
    ownTemplates = ownTemplates.filter((t) => t.id !== d.tpldel);
    renderPanel();
  } else if (d.mode) {
    ui.resizeMode = d.mode;
    renderPanel();
  } else if (d.size) await applySize(...d.size.split('x').map(Number));
  else if (d.factor) {
    const k = Math.min(+d.factor, 4096 / Math.max(ed.doc.w, ed.doc.h));
    const { w, h } = ed.doc;
    await E.resizeTo(Math.max(16, Math.round(w * k)), Math.max(16, Math.round(h * k)), 'fit');
    renderPanel();
  } else if (d.pick) E.select(d.pick);
  else if (d.lact) {
    const t = E.layerById(b.closest('[data-layer]').dataset.layer);
    if (d.lact === 'hide') t.hidden = !t.hidden;
    if (d.lact === 'lock') t.locked = !t.locked;
    if (d.lact === 'up' || d.lact === 'down') E.reorder(t, d.lact);
    else E.commit();
    renderPanel();
  } else if (d.usecolor) useColor(d.usecolor);
  else if (d.popular) await saveToBrand('palettes', { name: PALETTES[d.popular][0], colors: PALETTES[d.popular][1] });
  else if (d.bdel) {
    const [kind, id] = d.bdel.split(':');
    brand[kind] = brand[kind].filter((x) => x.id !== id);
    await saveBrand();
    renderPanel();
  } else if (d.aitool) {
    ui.aiTool = d.aitool;
    renderPanel();
  } else if (d.airesult) {
    const { blob } = ui.aiResults.find((r) => r.id === d.airesult);
    await E.insertPhotos([new File([blob], 'AI image.png', { type: blob.type })]);
    ACTIONS.fillcanvas(E.selected());
  } else if (d.motion) {
    ui.motion = d.motion;
    renderPanel();
    playMotion();
  }
}

export function focusText() {
  ui.open.add('Text');
  setTab('edit');
  const f = $('textField');
  f?.focus();
  f?.select();
}

export function bindPanels() {
  rail.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) setTab(b.dataset.tab);
  });
  panel.addEventListener('click', (e) => onClick(e).catch(fail));
  panel.addEventListener('toggle', (e) => {
    const g = e.target.dataset?.group;
    if (g) ui.open[e.target.open ? 'add' : 'delete'](g);
  }, true);
  panel.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'sizeSearch') {
      ui.sizeQuery = t.value;
      $('sizeList').innerHTML = sizeList(t.value, ed.doc.w, ed.doc.h);
    } else if (t.id === 'scenePrompt') ui.prompt = t.value;
    else if (t.id === 'aiPrompt') ui.aiPrompt = t.value;
    else if (t.id === 'secs') {
      ui.seconds = +t.value;
      t.parentElement.querySelector('output').textContent = `${t.value} s`;
    } else if (t.dataset.p && t.type !== 'checkbox' && t.tagName !== 'SELECT') {
      write(t.dataset.p, t.type === 'range' ? +t.value : t.value);
      if (t.type === 'range') t.closest('.slider-row').querySelector('output').textContent = round(+t.value);
      E.draw();
    }
  });
  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'brandVoice') {
      brand.voice = t.value.trim();
      saveBrand();
    } else if (t.dataset.p) {
      if (t.type === 'checkbox') write(t.dataset.p, t.checked);
      else if (t.tagName === 'SELECT') write(t.dataset.p, t.value);
      E.commit();
      if (t.type === 'checkbox') renderPanel();
    }
  });
  // Double-click a slider to reset it.
  panel.addEventListener('dblclick', (e) => {
    const t = e.target;
    if (t.type === 'range' && t.dataset.reset !== undefined) {
      t.value = t.dataset.reset;
      t.dispatchEvent(new Event('input', { bubbles: true }));
      t.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  let dragged = null;
  panel.addEventListener('dragstart', (e) => (dragged = e.target.closest?.('[data-layer]')?.dataset.layer));
  panel.addEventListener('dragover', (e) => dragged && e.target.closest('[data-layer]') && e.preventDefault());
  panel.addEventListener('drop', (e) => {
    const over = e.target.closest('[data-layer]')?.dataset.layer;
    if (!dragged || !over || over === dragged) return;
    e.preventDefault();
    const a = ed.doc.layers;
    const to = a.findIndex((l) => l.id === over);
    const [l] = a.splice(a.findIndex((x) => x.id === dragged), 1);
    a.splice(to, 0, l);
    dragged = null;
    E.commit();
    renderPanel();
  });
  E.on('select', () => {
    if (ui.tab === 'edit' || ui.tab === 'layers') renderPanel();
  });
  E.on('pick', () => ui.tab !== 'edit' && ui.tab !== 'layers' && setTab('edit'));
  E.on('edittext', focusText);
}

/** Redraws the panel after undo, unless the user is typing in it. */
export const syncPanel = () => {
  if (!panel.contains(document.activeElement) || !/^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName)) renderPanel();
};
