/** Opens Studio's cut-out editor on a Batch photo. */
import { acquireImage, computeCutout, cutoutFromMask, releaseCanvas } from './imageproc.js';
import { isTouch } from './platform.js';
import { copyCanvas, makeCanvas } from './studio/fx.js';
import { editCutout } from './studio/tools.js';
import { busy } from './studio/ui.js';

export { cancelTool, toolOpen } from './studio/tools.js';

async function toCanvas(blob) {
  const side = isTouch ? 2048 : 3000;
  const img = await acquireImage(blob, side);
  const s = Math.min(1, side / Math.max(img.width, img.height));
  const c = makeCanvas(img.width * s, img.height * s);
  c.getContext('2d').drawImage(img.src, 0, 0, c.width, c.height);
  img.release();
  return c;
}

/**
 * cutout is null when the whole photo is in use. Resolves to null when nothing changed,
 * { whole: true } to use the whole photo, or a result like computeCutout's. `over` shows the
 * last step on the photo, see busy().
 */
export async function fixCutout(source, cutout, over) {
  const opened = await busy('Opening…', async () => [await toCanvas(source), cutout && (await toCanvas(cutout))]);
  if (!opened) return null;
  const [photo, mask] = opened;
  const out = await editCutout(photo, mask, async () => {
    const r = await computeCutout(source);
    if (!r.ok) throw new Error('No clear subject found. Tap what should go, or paint over it.');
    return copyCanvas(await toCanvas(r.blob));
  });
  releaseCanvas(photo);
  if (mask) releaseCanvas(mask);
  if (!out) return null;
  if (out === 'none') return { whole: true };
  const res = await busy('Applying…', async () => {
    const r = await cutoutFromMask(source, out);
    if (r.coverage > 0.9995) throw new Error('Nothing of the photo was left, so the cut-out was not changed.');
    return r;
  }, { over });
  releaseCanvas(out);
  return res || null;
}
