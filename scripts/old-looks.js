/**
 * Batches and designs as they were saved before both editors shared their look settings (December 2026).
 * Each is drawn into one cell of a sheet, which the tests compare with scripts/looks/*.png.
 * Do not update the settings below: they stand for work people have saved.
 */
export const CELL = 160;

const canvas = (w, h, draw) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'));
  return c;
};
const blob = (c) => new Promise((done) => c.toBlob(done, 'image/png'));

/** A lopsided product, so that turned, flipped or shifted ones differ. */
function product(x) {
  const g = x.createLinearGradient(150, 0, 460, 0);
  g.addColorStop(0, '#8a3a24');
  g.addColorStop(0.5, '#d9714e');
  g.addColorStop(1, '#6b2a18');
  x.fillStyle = g;
  x.fillRect(160, 220, 290, 480);
  x.fillStyle = '#2b3a55';
  x.fillRect(210, 130, 110, 92);
  x.beginPath();
  x.arc(455, 420, 85, 0, 7);
  x.fill();
  x.fillStyle = '#f2ead8';
  x.fillRect(195, 380, 180, 130);
}
const photo = () => canvas(620, 800, (x) => {
  const g = x.createLinearGradient(0, 0, 0, 800);
  g.addColorStop(0, '#b9c2b4');
  g.addColorStop(1, '#8f9a8b');
  x.fillStyle = g;
  x.fillRect(0, 0, 620, 800);
  product(x);
});
const cutout = () => canvas(620, 800, product);
const scene = () => canvas(500, 400, (x) => {
  for (let i = 0; i < 20; i++) {
    x.fillStyle = `hsl(${i * 40},45%,${45 + (i % 4) * 9}%)`;
    x.fillRect((i % 5) * 100, Math.floor(i / 5) * 100, 100, 100);
  }
});

async function sheet(cases, draw) {
  const cols = 6;
  const c = canvas(CELL * cols, CELL * Math.ceil(cases.length / cols), () => {});
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  for (const [i, [, look]] of cases.entries()) {
    const one = await draw(look);
    const s = CELL / Math.max(one.width, one.height);
    x.drawImage(one, (i % cols) * CELL, Math.floor(i / cols) * CELL, one.width * s, one.height * s);
  }
  return { names: cases.map(([name]) => name), cols, url: c.toDataURL('image/png') };
}

/* --------------------------------------------------------------- batch */
const start = () => ({
  background: { type: 'color', color: [255, 255, 255, 1], presetId: 'white' },
  placement: { type: 'center', insetPct: 4, mode: 'fit', rotation: 0, flipH: false },
  outputSize: { type: 'custom', width: 1512, height: 1512 },
  adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
  shadow: { type: 'soft', intensity: 35, blur: 18, dx: 0, dy: 12 },
  layers: [],
});
const grey = { type: 'color', color: [200, 210, 220, 1] };
const turned = { type: 'center', insetPct: 12, rotation: 35, flipH: true };
const BATCH = [
  ['new photo', {}],
  ['hard shadow, turned', { background: grey, shadow: { type: 'hard', intensity: 60, blur: 20, dx: 50, dy: 30 }, placement: turned }],
  ['floating shadow', { background: grey, shadow: { type: 'floating', intensity: 50, blur: 40, dx: 0, dy: 40 } }],
  ['no shadow, gradient', { background: { type: 'gradient', from: [255, 234, 219], to: [255, 199, 158] }, shadow: { type: 'none', intensity: 35, blur: 18, dx: 0, dy: 12 } }],
  ['transparent', { background: { type: 'color', color: [0, 0, 0, 0] } }],
  ['picture behind', { background: { type: 'image', blobId: 'scene' } }],
  ['original background', { background: { type: 'original' }, placement: turned }],
  ['original, brighter', { background: { type: 'original' }, adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0, light: true } }],
  ['improved lighting', { background: grey, adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0, light: true } }],
  ['product only', { background: grey, outputSize: { type: 'subjectBox' } }],
  ['own size', { background: grey, outputSize: { type: 'original' } }],
  ['framed, filled, turned', { background: grey, outputSize: { type: 'custom', width: 1200, height: 800 }, placement: { type: 'original', mode: 'fill', insetPct: 4, rotation: 15, flipH: true } }],
  ['filled', { background: grey, placement: { type: 'center', insetPct: 8, mode: 'fill', rotation: 0, flipH: false } }],
  ['whole photo', { background: grey, whole: true, placement: turned }],
  ['whole picture adjusted', { background: grey, adjust: { brightness: -25, contrast: 20, saturation: -40, blur: 0 } }],
  ['whole picture blurred', { background: { type: 'image', blobId: 'scene' }, adjust: { brightness: 10, contrast: 0, saturation: 30, blur: 9 } }],
  ['layers', {
    background: grey,
    layers: [
      { id: 'a', type: 'shape', shape: 'rectangle', fill: '#2563eb', w: 0.5, h: 0.12, radius: 0.3, x: 0.4, y: 0.12, rot: -8, opacity: 0.8 },
      { id: 'b', type: 'shape', shape: 'star', fill: '#ffe14d', w: 0.24, h: 0.24, points: 5, innerRatio: 0.45, x: 0.82, y: 0.2, rot: 10, opacity: 1 },
      { id: 'c', type: 'image', blobId: 'scene', w: 0.3, aspect: 1.25, x: 0.2, y: 0.85, rot: 5, opacity: 1 },
      { id: 'd', type: 'text', text: 'Sale\nnow', font: 'Georgia', size: 0.1, color: '#b42318', bold: true, align: 'center', letterSpacing: 0.05, lineHeight: 1.15, x: 0.75, y: 0.8, rot: 0, opacity: 1 },
    ],
  }],
  ['exported', { background: grey, full: true, placement: { type: 'center', insetPct: 10, rotation: -12, flipH: false } }],
];

export async function batchSheet(renderItem) {
  const blobs = { photo: await blob(photo()), cut: await blob(cutout()), scene: await blob(scene()) };
  return sheet(BATCH, ({ whole, full, ...look }) => {
    const item = {
      id: 'i', name: 'Old', status: 'ready', sourceBlobId: 'photo', sourceDims: { width: 620, height: 800 }, doc: { ...start(), ...look },
      ...(whole ? { cutoutBlobId: null, cutoutBox: null } : { cutoutBlobId: 'cut', cutoutBox: { x: 160, y: 130, w: 380, h: 570 } }),
    };
    return renderItem(item, (id) => blobs[id], full ? {} : { maxDim: 360 });
  });
}

/* ------------------------------------------------------------- designs */
const fx = (over = {}) => ({
  adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, hue: 0, highlights: 0, shadows: 0, sharpen: 0, ...over.adjust },
  filter: { name: 'none', amount: 100, ...over.filter },
  blur: { type: 'gaussian', amount: 0, angle: 0, ...over.blur },
  outline: { on: false, width: 30, color: '#ffffff', blur: 0, ...over.outline },
  shadow: { type: 'none', intensity: 45, spread: 35, hardness: 20, dir: 'right', flat: false, dx: 6, dy: 10, blur: 20, color: '#000000', ...over.shadow },
  reflection: { on: false, opacity: 40, length: 45, gap: 0, blur: 0, ...over.reflection },
  persp: { h: 0, v: 0, ...over.persp },
  tile: { on: false, gap: 20, brick: false, ...over.tile },
  gain: over.gain || null,
});
const flat = { type: 'color', color: '#c8d2dc' };
const DESIGNS = [
  ['plain', {}],
  ...['left', 'right', 'front', 'back'].map((dir) => [`soft shadow, ${dir}`, { fx: { shadow: { type: 'soft', dir, hardness: 15 } } }]),
  ['hard shadow', { fx: { shadow: { type: 'hard', dir: 'left', hardness: 85, spread: 60 } } }],
  ['lying flat', { fx: { shadow: { type: 'soft', flat: true, spread: 70, intensity: 70, hardness: 15 } } }],
  ['floating', { fx: { shadow: { type: 'floating', intensity: 60, color: '#402010' } } }],
  ['2D shadow', { rot: 20, fx: { shadow: { type: 'drop', blur: 12 } } }],
  ['2D shadow, wide', { fx: { shadow: { type: 'drop', blur: 60, intensity: 80, dx: 15, dy: 15, color: '#3050a0' } } }],
  ['2D shadow from Batch', { rot: 20, fx: { shadow: { type: 'drop', exact: true, blur: 30, intensity: 60 } } }],
  ['adjusted', { fx: { adjust: { brightness: 15, contrast: 20, saturation: 25, warmth: 30, hue: 20, highlights: -30, shadows: 40, sharpen: 50 } } }],
  ...['noir', 'fade', 'mono', 'process', 'tonal', 'chrome', 'sepia'].map((name) => [name, { fx: { filter: { name, amount: 80 } } }]),
  ...['gaussian', 'bokeh', 'disc', 'box', 'motion', 'pixelate'].map((type) => [`${type} blur`, { fx: { blur: { type, amount: 45, angle: 30 } } }]),
  ['outline', { fx: { outline: { on: true, width: 60, color: '#ffffff', blur: 20 } } }],
  ['reflection', { y: 380, fx: { reflection: { on: true, opacity: 60, length: 60, gap: 5, blur: 20 } } }],
  ['perspective', { fx: { persp: { h: 60, v: -40 } } }],
  ['pattern', { scale: 0.35, fx: { tile: { on: true, gap: 25, brick: true } } }],
  ['multiplied, half visible', { opacity: 55, blend: 'multiply', bg: { type: 'gradient', from: '#ffe08a', to: '#e4486f', angle: 45 } }],
  ['turned, cropped, matched', { rot: -25, flipH: true, crop: { x: 0.25, y: 0.1, w: 0.6, h: 0.7 }, bg: { type: 'gradient', from: '#3a3f4b', to: '#08090c', radial: true }, fx: { gain: [1.15, 0.95, 0.8], shadow: { type: 'soft' }, outline: { on: true, width: 20, color: '#ffe14d' } } }],
  ['picture behind', { bg: { type: 'image', blobId: 'scene', zoom: 140, px: 20, py: 70, blur: 25, adjust: { brightness: 10, saturation: -30, warmth: 20 } } }],
  ['small photo', { quality: 420, scale: 0.6, fx: { shadow: { type: 'floating' }, reflection: { on: true } } }],
];

export async function designSheet({ storeImage, preload, drawDoc, dropCaches }) {
  const srcId = await storeImage(photo());
  const maskId = await storeImage(cutout());
  const sceneId = await storeImage(scene());
  return sheet(DESIGNS, async ({ fx: over, scale = 1, quality = 900, bg = flat, ...props }) => {
    const layer = {
      id: 'old', type: 'photo', name: 'Photo', x: 400, y: 400, rot: 0, opacity: 100, blend: 'normal', hidden: false, locked: false, srcId, maskId, crop: null,
      iw: 620, ih: 800, flipH: false, flipV: false, w: 434 * scale, h: 560 * scale, ...props, fx: fx(over),
    };
    const doc = { id: 'd', name: 'Old', w: 800, h: 800, bg: bg.type === 'image' ? { ...bg, blobId: sceneId } : bg, layers: [layer] };
    await preload(doc);
    const c = canvas(800, 800, () => {});
    drawDoc(c.getContext('2d'), doc, 1, { quality });
    dropCaches();
    return c;
  });
}

/** Per cell, how much of it differs visibly from the same cell of an earlier sheet, in percent. */
export async function compareSheets(now, then) {
  const read = async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return canvas(img.width, img.height, (x) => x.drawImage(img, 0, 0)).getContext('2d');
  };
  const [a, b] = await Promise.all([read(now.url), read(then)]);
  return now.names.map((name, i) => {
    const at = [(i % now.cols) * CELL, Math.floor(i / now.cols) * CELL, CELL, CELL];
    const p = a.getImageData(...at).data;
    const q = b.getImageData(...at).data;
    let n = 0;
    let most = 0;
    for (let k = 0; k < p.length; k += 4) {
      const d = Math.max(...[0, 1, 2, 3].map((j) => Math.abs(p[k + j] - q[k + j])));
      if (d > 6) n++;
      most = Math.max(most, d);
    }
    return { name, differ: (100 * n) / (CELL * CELL), most };
  });
}
