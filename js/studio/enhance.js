/**
 * AI enhance: sharpens, cleans up and enlarges a photo with an on-device model.
 * The model always works at 4x, so the photo is cut into tiles that overlap by
 * PAD pixels, and each result is reduced to the size wanted.
 */
import { releaseCanvas } from '../imageproc.js';
import { releaseModel } from '../matte.js';
import { openWorker } from './ai-worker.js';
import { copyCanvas, makeCanvas } from './fx.js';

const WORKER = new URL('./enhance-worker.js', import.meta.url);
const TILE = 192;
const PAD = 16;
const MAX_INPUT = 0.8e6; // pixels: more takes minutes on a phone
const GOAL = 2048;

/** Doubles small photos. Larger ones end at GOAL, or keep their size. */
export function enhancedSize(w, h) {
  const long = Math.max(w, h);
  const s = Math.max(1, Math.min(2, GOAL / long));
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

/** Gives transparent pixels the colour of the nearest edge, or the model would draw a dark rim. */
function fillTransparent(canvas) {
  const ctx = canvas.getContext('2d');
  const base = copyCanvas(canvas);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.imageSmoothingQuality = 'high';
  for (let f = 2; f <= 256; f *= 2) {
    const small = copyCanvas(base, canvas.width / f, canvas.height / f);
    for (let i = 0; i < 6; i++) ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
    releaseCanvas(small);
  }
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  releaseCanvas(base);
}

/**
 * Draws the result into `out` tile by tile. onProgress({ download }) or
 * onProgress({ done, total, left }), with left in seconds. Stops when `signal` aborts.
 */
export async function enhancePhoto(src, out, onProgress, signal) {
  releaseModel(); // phones cannot hold both models
  const s = Math.min(1, Math.sqrt(MAX_INPUT / (src.width * src.height)));
  const input = copyCanvas(src, src.width * s, src.height * s);
  const tile = makeCanvas(TILE * 4, TILE * 4);
  const workers = [];
  try {
    const { width: W, height: H } = input;
    const ictx = input.getContext('2d', { willReadFrequently: true });
    const px = ictx.getImageData(0, 0, W, H).data;
    let clear = false;
    for (let i = 3; i < px.length && !clear; i += 4) clear = px[i] < 255;
    if (clear) fillTransparent(input);

    const ctx = out.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const tctx = tile.getContext('2d');
    const inner = TILE - 2 * PAD;
    const cols = Math.ceil(W / inner);
    const total = cols * Math.ceil(H / inner);
    const kx = out.width / W;
    const ky = out.height / H;
    let next = 0;
    let done = 0;
    let began = 0;
    const work = async (worker) => {
      while (next < total) {
        const i = next++;
        const x = (i % cols) * inner;
        const y = Math.floor(i / cols) * inner;
        const x0 = Math.max(0, x - PAD);
        const y0 = Math.max(0, y - PAD);
        const w = Math.min(W, x + inner + PAD) - x0;
        const h = Math.min(H, y + inner + PAD) - y0;
        const { data } = ictx.getImageData(x0, y0, w, h);
        const { rgba } = await worker.request({ rgba: data, w, h }, [data.buffer]);
        tctx.putImageData(new ImageData(rgba, w * 4, h * 4), 0, 0);
        // Whole output pixels, so that no seam is left between tiles.
        const X = Math.round(x * kx);
        const Y = Math.round(y * ky);
        const X1 = Math.round(Math.min(W, x + inner) * kx);
        const Y1 = Math.round(Math.min(H, y + inner) * ky);
        ctx.drawImage(tile, (X / kx - x0) * 4, (Y / ky - y0) * 4, ((X1 - X) / kx) * 4, ((Y1 - Y) / ky) * 4, X, Y, X1 - X, Y1 - Y);
        done++;
        onProgress({ done, total, left: ((performance.now() - began) / 1000 / done) * (total - done) });
      }
    };
    // Threads need headers that GitHub Pages cannot send, so whole tiles run side by side instead.
    const count = Math.min(total, Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))));
    workers.push(openWorker(WORKER, signal, (download) => onProgress({ download })));
    await workers[0].request({ start: true }); // first alone: it downloads the files for all
    began = performance.now();
    const jobs = [work(workers[0])];
    for (let i = 1; i < count; i++) {
      const w = openWorker(WORKER, signal);
      workers.push(w);
      // One that cannot start is not needed.
      jobs.push(w.request({ start: true }).then(() => true, () => false).then((ok) => ok && work(w)));
    }
    await Promise.all(jobs);

    if (clear) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(src, 0, 0, out.width, out.height);
      ctx.globalCompositeOperation = 'source-over';
    }
  } catch (e) {
    if (e.message !== 'STOPPED') console.info('AI enhance failed:', e.message);
    throw new Error(e.message === 'DOWNLOAD' ? 'The enhance model could not be downloaded. Check your connection and try again.' : 'AI enhance could not run in this browser.');
  } finally {
    workers.forEach((w) => w.close());
    releaseCanvas(input);
    releaseCanvas(tile);
  }
}
