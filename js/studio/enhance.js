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
const MIN_LIMIT = 0.8e6; // pixels: without a graphics card, more takes minutes on a phone
const GPU_MS = 20000; // a graphics card gets as many pixels as it can do in about this time
const INNER = TILE - 2 * PAD;
const GOAL = 2048;
let gpu = true; // use the graphics card, until it turns out that this device cannot
let limit = MIN_LIMIT; // larger photos are reduced to this many pixels first, which can garble small text

/** Already so large that it keeps its size. Enhance then adds little. */
export const isLarge = (w, h) => Math.max(w, h) >= GOAL;

const shrink = (w, h) => Math.min(1, Math.sqrt(limit / (w * h)));
/** How much work a photo of this size is. */
export const tileCount = (w, h) => {
  const s = shrink(w, h);
  return Math.ceil(Math.round(w * s) / INNER) * Math.ceil(Math.round(h * s) / INNER);
};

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

/** Keeps up to `most` workers ready, so that several photos load the model only once. Close it when done. */
export function openEnhancer(most = 4) {
  const workers = [];
  return {
    /**
     * Draws the result into `out` tile by tile. onProgress({ download }) or
     * onProgress({ done, total, left }), with left in seconds. Stops when `signal` aborts.
     */
    async run(src, out, onProgress, signal) {
      try {
        const go = () => enhance(workers, most, src, out, onProgress, signal);
        await go().catch((e) => {
          if (!gpu || ['STOPPED', 'DOWNLOAD'].includes(e.message)) throw e;
          console.info('Enhance goes on without the graphics card:', e.message);
          gpu = false;
          this.close();
          return go();
        });
      } catch (e) {
        this.close(); // a stopped or broken worker cannot go on
        if (e.message !== 'STOPPED') console.info('AI enhance failed:', e.message);
        const offline = e.message === 'DOWNLOAD';
        throw Object.assign(new Error(offline ? 'The enhance model could not be downloaded. Check your connection and try again.' : 'Enhance could not run in this browser.'), { offline });
      }
    },
    close() {
      for (const w of workers.splice(0)) w.close();
    },
  };
}

/** One photo, see run() above. */
export async function enhancePhoto(src, out, onProgress, signal) {
  const enhancer = openEnhancer();
  try {
    await enhancer.run(src, out, onProgress, signal);
  } finally {
    enhancer.close();
  }
}

async function enhance(workers, most, src, out, onProgress, signal) {
  releaseModel(); // phones cannot hold both models
  if (!workers.length) {
    const first = openWorker(WORKER, signal, (download) => onProgress({ download }));
    workers.push(first);
    const ready = await first.request({ start: true, gpu }); // alone: it downloads the files for all
    gpu = ready.gpu;
    limit = gpu ? Math.max(MIN_LIMIT, (GPU_MS / ready.ms) * INNER ** 2) : MIN_LIMIT;
  }
  const s = shrink(src.width, src.height);
  const input = copyCanvas(src, src.width * s, src.height * s);
  const tile = makeCanvas(TILE * 4, TILE * 4);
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
    const cols = Math.ceil(W / INNER);
    const total = cols * Math.ceil(H / INNER);
    const kx = out.width / W;
    const ky = out.height / H;
    let next = 0;
    let done = 0;
    let began = 0;
    const work = async (worker) => {
      while (next < total) {
        const i = next++;
        const x = (i % cols) * INNER;
        const y = Math.floor(i / cols) * INNER;
        const x0 = Math.max(0, x - PAD);
        const y0 = Math.max(0, y - PAD);
        const w = Math.min(W, x + INNER + PAD) - x0;
        const h = Math.min(H, y + INNER + PAD) - y0;
        const { data } = ictx.getImageData(x0, y0, w, h);
        const { rgba } = await worker.request({ rgba: data, w, h }, [data.buffer], signal);
        tctx.putImageData(new ImageData(rgba, w * 4, h * 4), 0, 0);
        // Whole output pixels, so that no seam is left between tiles.
        const X = Math.round(x * kx);
        const Y = Math.round(y * ky);
        const X1 = Math.round(Math.min(W, x + INNER) * kx);
        const Y1 = Math.round(Math.min(H, y + INNER) * ky);
        ctx.drawImage(tile, (X / kx - x0) * 4, (Y / ky - y0) * 4, ((X1 - X) / kx) * 4, ((Y1 - Y) / ky) * 4, X, Y, X1 - X, Y1 - Y);
        done++;
        onProgress({ done, total, left: ((performance.now() - began) / 1000 / done) * (total - done) });
      }
    };
    // One worker is enough for the graphics card or with threads (see model-loader.js). Otherwise whole tiles run side by side.
    // Do not mix the two: with the headers for threads, Safari blocks workers that start at the same time.
    const count = gpu || self.crossOriginIsolated ? 1 : Math.min(total, Math.max(1, Math.min(most, Math.floor((navigator.hardwareConcurrency || 2) / 2))));
    began = performance.now();
    const jobs = workers.map(work);
    for (let i = workers.length; i < count; i++) {
      const w = openWorker(WORKER, signal);
      workers.push(w);
      // One that cannot start is not needed.
      jobs.push(w.request({ start: true }).then(() => true, () => false).then((ok) => {
        if (ok) return work(w);
        w.close();
        const at = workers.indexOf(w);
        if (at > 0) workers.splice(at, 1);
      }));
    }
    await Promise.all(jobs);

    if (clear) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(src, 0, 0, out.width, out.height);
      ctx.globalCompositeOperation = 'source-over';
    }
  } finally {
    releaseCanvas(input);
    releaseCanvas(tile);
  }
}
