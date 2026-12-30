/**
 * The controls for effects and backgrounds, for Batch and the photo editor. Each carries a path
 * (data-p, data-set): L. for the selected layer or photo, D. for the design or picture. The page
 * supplies read(path), write(path, value) and, for bindControls(), what happens around a change.
 */
import { FILTERS } from './studio/fx.js';
import { escapeHtml as esc, svgIcon as icon } from './util.js';

const round = (v) => Math.round(v * 100) / 100;
export const cap = (s) => s[0].toUpperCase() + s.slice(1);

/** colors(): the user's own colours, offered next to every colour. open: titles of the groups that are open. */
export function makeControls({ read, open, colors = () => [] }) {
  return {
    slide(label, path, min, max, step = 1, fallback = 0) {
      const v = read(path) ?? fallback;
      return `<div class="slider-row"><label class="field-label"><span>${label}</span><output class="val">${round(v)}</output></label>
    <input type="range" data-p="${path}" data-reset="${fallback}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${label}"></div>`;
    },
    color: (label, path) => `<div class="field color-field"><span class="field-label">${label}</span><div class="input-row"><input type="color" class="color-input" data-p="${path}" value="${read(path) || '#000000'}" aria-label="${label}">
    ${colors().map((c) => `<button class="dot" style="background:${c}" data-setcolor="${c}" data-for="${path}" aria-label="${c}"></button>`).join('')}
    ${window.EyeDropper ? `<button class="btn sm" data-eyedrop="${path}">Pick</button>` : ''}</div></div>`,
    choice(path, options, fallback) {
      const v = read(path) ?? fallback;
      return `<div class="seg wrap" role="group">${options.map(([id, label]) => `<button data-set="${path}" data-v="${esc(JSON.stringify(id))}" class="${v === id ? 'active' : ''}" aria-pressed="${v === id}">${label}</button>`).join('')}</div>`;
    },
    check: (label, path) => `<label class="check"><input type="checkbox" data-p="${path}" ${read(path) ? 'checked' : ''}><span>${label}</span></label>`,
    toggle: (label, hint, path, ic) => `<label class="switch-row">${icon(ic, 20)}<span><b>${label}</b><small>${hint}</small></span><input type="checkbox" role="switch" data-p="${path}" ${read(path) ? 'checked' : ''}></label>`,
    group: ([title, body, inUse]) =>
      `<details class="group" data-group="${title}" ${open.has(title) ? 'open' : ''}><summary>${title}${inUse ? '<i class="on" title="In use"></i>' : ''}${icon('chevronDown', 15)}</summary><div class="group-body">${body}</div></details>`,
  };
}

/** The effects of a layer or batch photo, each as [title, controls, in use]. */
export function lookGroups({ slide, color, choice, check }, { fx: f, opacity = 100, blend = 'normal' }) {
  const s = f.shadow;
  const a = 'L.fx.adjust.';
  return {
    shadow: ['Shadow', `${choice('L.fx.shadow.type', [['none', 'None'], ['soft', 'Soft'], ['hard', 'Hard'], ['floating', 'Floating'], ['drop', '2D']])}
    ${s.type === 'none' ? '' : slide('Intensity', 'L.fx.shadow.intensity', 0, 100)}
    ${s.type === 'soft' || s.type === 'hard' ? `${choice('L.fx.shadow.dir', [['left', 'Left'], ['right', 'Right'], ['front', 'Front'], ['back', 'Back']])}${choice('L.fx.shadow.flat', [[false, 'Upright'], [true, 'Lying flat']])}` : ''}
    ${s.type === 'drop' ? `${slide('Horizontal', 'L.fx.shadow.dx', -100, 100, 0.5)}${slide('Vertical', 'L.fx.shadow.dy', -100, 100, 0.5)}${slide('Blur', 'L.fx.shadow.blur', 0, 100, 0.5)}` : s.type === 'none' ? '' : `${slide(s.type === 'floating' ? 'Height' : 'Spread', 'L.fx.shadow.spread', 0, 100)}${slide('Hardness', 'L.fx.shadow.hardness', 0, 100)}`}
    ${s.type === 'none' ? '' : color('Colour', 'L.fx.shadow.color')}`, s.type !== 'none'],
    adjust: ['Adjust', `${[['Brightness', 'brightness'], ['Contrast', 'contrast'], ['Highlights', 'highlights'], ['Shadows', 'shadows'], ['Saturation', 'saturation'], ['Warmth', 'warmth'], ['Hue', 'hue']]
      .map(([n, k]) => slide(n, a + k, -100, 100)).join('')}${slide('Sharpen', `${a}sharpen`, 0, 100)}<button class="btn sm" data-resetlook="adjust">Reset</button>`, Object.entries(f.adjust).some(([k, v]) => v && k !== 'light')],
    filter: ['Filter', `${choice('L.fx.filter.name', FILTERS.map((n) => [n, cap(n)]))}${f.filter.name === 'none' ? '' : slide('Strength', 'L.fx.filter.amount', 0, 100, 1, 100)}`, f.filter.name !== 'none'],
    blur: ['Blur', `${choice('L.fx.blur.type', [['gaussian', 'Gaussian'], ['bokeh', 'Bokeh'], ['disc', 'Disc'], ['box', 'Box'], ['motion', 'Motion'], ['pixelate', 'Pixelate']])}${slide('Amount', 'L.fx.blur.amount', 0, 100)}${f.blur.type === 'motion' ? slide('Angle', 'L.fx.blur.angle', -90, 90) : ''}`, f.blur.amount > 0],
    outline: ['Outline', `${check('Show outline', 'L.fx.outline.on')}${f.outline.on ? slide('Width', 'L.fx.outline.width', 1, 100) + slide('Blur', 'L.fx.outline.blur', 0, 100) + color('Colour', 'L.fx.outline.color') : ''}`, f.outline.on],
    reflection: ['Reflection', `${check('Show reflection', 'L.fx.reflection.on')}${f.reflection.on ? slide('Opacity', 'L.fx.reflection.opacity', 0, 100) + slide('Falloff', 'L.fx.reflection.length', 5, 100) + slide('Distance', 'L.fx.reflection.gap', -30, 100) + slide('Blur', 'L.fx.reflection.blur', 0, 100) : ''}`, f.reflection.on],
    persp: ['Perspective', slide('Horizontal', 'L.fx.persp.h', -100, 100) + slide('Vertical', 'L.fx.persp.v', -100, 100), !!(f.persp.h || f.persp.v)],
    blend: ['Blend and pattern', `${slide('Opacity', 'L.opacity', 0, 100, 1, 100)}${choice('L.blend', [['normal', 'Normal'], ['multiply', 'Multiply'], ['darken', 'Darken'], ['screen', 'Screen'], ['lighten', 'Lighten']], 'normal')}
    ${check('Repeat as a pattern', 'L.fx.tile.on')}${f.tile.on ? slide('Gap', 'L.fx.tile.gap', 0, 200) + check('Brick layout', 'L.fx.tile.brick') : ''}`, opacity < 100 || blend !== 'normal' || f.tile.on],
  };
}

/** What can be changed about a gradient or a picture behind the photo; bg as the photo editor writes it. */
export function backgroundControls({ slide, color, check }, bg) {
  if (bg.type === 'gradient') return `${color('From', 'D.bg.from')}${color('To', 'D.bg.to')}${bg.radial ? '' : slide('Angle', 'D.bg.angle', 0, 360, 1, 180)}${check('Radial', 'D.bg.radial')}`;
  if (bg.type !== 'image') return '';
  return `${slide('Zoom', 'D.bg.zoom', 100, 300, 1, 100)}${slide('Left / right', 'D.bg.px', 0, 100, 1, 50)}${slide('Up / down', 'D.bg.py', 0, 100, 1, 50)}
      ${slide('Blur', 'D.bg.blur', 0, 100)}${slide('Brightness', 'D.bg.adjust.brightness', -100, 100)}${slide('Saturation', 'D.bg.adjust.saturation', -100, 100)}${slide('Warmth', 'D.bg.adjust.warmth', -100, 100)}`;
}

/** Some choices come with settings that suit them. */
function choose({ read, write }, path, value) {
  const before = read(path);
  write(path, value);
  if (path === 'L.fx.shadow.type') {
    const hardness = { soft: 15, hard: 85, floating: 20 }[value];
    if (hardness) write('L.fx.shadow.hardness', hardness);
    if (before === 'none') write('L.fx.shadow.exact', true); // see draw.js
  }
  if (path === 'L.fx.blur.type' && !read('L.fx.blur.amount')) write('L.fx.blur.amount', 30);
}

/**
 * Makes the controls in a panel work. page: { read, write, open } and
 * live(): shows a change that is still going on; commit(): it is finished;
 * refresh(): draws the panel again; reset(effect): puts one group of effects back.
 */
export function bindControls(panel, page) {
  const { read, write, live, commit, refresh, reset, open } = page;
  const done = () => {
    commit();
    refresh();
  };
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.set) choose(page, d.set, JSON.parse(d.v));
    else if (d.setcolor) write(d.for, d.setcolor);
    else if (d.resetlook) reset(d.resetlook);
    else if (d.eyedrop) {
      const picked = await new window.EyeDropper().open().catch(() => null);
      if (!picked || read(d.eyedrop) === undefined) return;
      write(d.eyedrop, picked.sRGBHex);
    } else return;
    done();
  });
  panel.addEventListener('toggle', (e) => {
    const g = e.target.dataset?.group;
    if (g) open[e.target.open ? 'add' : 'delete'](g);
  }, true);
  panel.addEventListener('input', ({ target: t }) => {
    if (!t.dataset.p || t.type === 'checkbox' || t.tagName === 'SELECT') return;
    write(t.dataset.p, t.type === 'range' ? +t.value : t.value);
    if (t.type === 'range') t.closest('.slider-row').querySelector('output').textContent = round(+t.value);
    live();
  });
  panel.addEventListener('change', ({ target: t }) => {
    if (!t.dataset.p) return;
    if (t.type === 'checkbox') write(t.dataset.p, t.checked);
    else if (t.tagName === 'SELECT') write(t.dataset.p, t.value);
    if (t.type === 'checkbox') done();
    else commit();
  });
  // Double-click a slider to reset it.
  panel.addEventListener('dblclick', ({ target: t }) => {
    if (t.type !== 'range' || t.dataset.reset === undefined) return;
    t.value = t.dataset.reset;
    t.dispatchEvent(new Event('input', { bubbles: true }));
    t.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
