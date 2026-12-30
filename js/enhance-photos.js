/** AI enhance for Batch photos: one by hand, or many in the background. Loaded on first use. */
import { acquireImage, canvasToBlob, moveCutout, releaseCanvas } from './imageproc.js';
import { isTouch } from './platform.js';
import { enhancedSize, openEnhancer } from './studio/enhance.js';
import { copyCanvas, isOpaque, makeCanvas } from './studio/fx.js';
import { aiEnhance } from './studio/tools.js';
import { busy } from './studio/ui.js';

export { isLarge, tileCount } from './studio/enhance.js';

const MAX_SIDE = isTouch ? 3000 : 4096;
const STRENGTH = 0.7; // where the slider starts when it is done by hand

/** A photo as { width, height, src, release }, with a size that a canvas can hold on this device. */
async function open(blob) {
  const img = await acquireImage(blob);
  const s = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  return { ...img, width: Math.round(img.width * s), height: Math.round(img.height * s) };
}

/** What the store needs of the enhanced photo. cutout: the blob of the photo's cut-out, if it has one. */
async function pack(canvas, cutout) {
  const dims = { width: canvas.width, height: canvas.height };
  const blob = await canvasToBlob(canvas, isOpaque(canvas) ? 'image/jpeg' : 'image/png');
  releaseCanvas(canvas);
  return { blob, dims, cut: cutout ? await moveCutout(blob, cutout) : null };
}

/** For many photos in a row. run() resolves to { blob, dims, cut }; its errors are those of openEnhancer(). */
export function openBatchEnhancer() {
  const enhancer = openEnhancer(isTouch ? 2 : 4); // it runs for long, beside the rest of the batch
  return {
    close: () => enhancer.close(),
    async run(source, cutout, onProgress, signal) {
      const img = await open(source);
      const { w, h } = enhancedSize(img.width, img.height);
      const out = makeCanvas(w, h);
      try {
        await enhancer.run(img.src, out, onProgress, signal);
        const ctx = out.getContext('2d');
        ctx.globalAlpha = 1 - STRENGTH;
        ctx.drawImage(img.src, 0, 0, w, h);
        return await pack(out, cutout);
      } finally {
        img.release();
        releaseCanvas(out);
      }
    },
  };
}

/** Opens the photo editor's Enhance tool, with its before / after view. Resolves to null when nothing changed. `over`: see busy(). */
export async function enhanceByHand(source, cutout, over) {
  const photo = await busy('Opening…', async () => {
    const img = await open(source);
    const c = copyCanvas(img.src, img.width, img.height);
    img.release();
    return c;
  });
  if (!photo) return null;
  const out = await aiEnhance(photo);
  releaseCanvas(photo);
  if (!out) return null;
  return (await busy('Applying…', () => pack(out, cutout), { over })) || null;
}
