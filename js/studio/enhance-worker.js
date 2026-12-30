/** Runs the enhancer on one tile at a time, off the main thread. */
import { openModel, ort as cpu } from '../model-loader.js';
import { ENHANCER, GPU_RUNTIME } from '../matte-models.js';

let ort = cpu;
let session = null;
let lost = false; // the graphics card stopped, as phones do to pages in the background

/** Box blur in place that keeps edges at full weight. */
function blur(v, w, h, r) {
  const line = new Float32Array(Math.max(w, h));
  const pass = (start, step, n) => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i++) line[i] = v[start + i * step];
    for (let i = 0; i < Math.min(r, n); i++, count++) sum += line[i];
    for (let i = 0; i < n; i++) {
      if (i + r < n) (sum += line[i + r]), count++;
      if (i - r - 1 >= 0) (sum -= line[i - r - 1]), count--;
      v[start + i * step] = sum / count;
    }
  };
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  for (let x = 0; x < w; x++) pass(x, w, h);
}

/**
 * The model shifts tones a little, differently in each tile. This takes the soft
 * part of the picture from the photo and only the detail from the model.
 */
function matchTone(v, input, w, h) {
  const n = w * h;
  const W = w * 4;
  const drift = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    const out = v.subarray(c * n * 16, (c + 1) * n * 16);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sum += out[(y * 4 + j) * W + x * 4 + i];
        drift[y * w + x] = input[c * n + y * w + x] - sum / 16;
      }
    }
    blur(drift, w, h, 3);
    blur(drift, w, h, 3);
    for (let y = 0; y < h * 4; y++) {
      const fy = Math.min(h - 1, Math.max(0, (y - 1.5) / 4));
      const y0 = Math.floor(fy);
      const y1 = Math.min(h - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < W; x++) {
        const fx = Math.min(w - 1, Math.max(0, (x - 1.5) / 4));
        const x0 = Math.floor(fx);
        const x1 = Math.min(w - 1, x0 + 1);
        const tx = fx - x0;
        const top = drift[y0 * w + x0] * (1 - tx) + drift[y0 * w + x1] * tx;
        const low = drift[y1 * w + x0] * (1 - tx) + drift[y1 * w + x1] * tx;
        out[y * W + x] += top * (1 - ty) + low * ty;
      }
    }
  }
}

async function infer(input, w, h) {
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
  return result[session.outputNames[0]].data;
}

/** Some graphics drivers calculate wrongly without an error. A soft gradient must come back as it was. */
async function checkGpu() {
  const side = 192; // like most tiles, so that the first one starts quickly
  const at = (c, x, y) => 0.2 + (0.6 * [x, y, side - x][c]) / side;
  const input = new Float32Array(side * side * 3);
  for (let i = 0, c = 0; c < 3; c++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) input[i++] = at(c, x, y);
  const v = await infer(input, side, side);
  let off = 0;
  for (let i = 0, c = 0; c < 3; c++) for (let y = 0; y < side * 4; y++) for (let x = 0; x < side * 4; x++) off += Math.abs(v[i++] - at(c, x / 4, y / 4));
  if (!(off / v.length < 0.05)) throw new Error('GPU'); // also when it is not a number
}

/** Resolves to { gpu, ms }: whether the graphics card does the work, and its time for one tile. tryGpu: false after it has failed. */
async function start(tryGpu) {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
  const found = adapter && !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter); // that one is only software
  if (found) ort = await import('../../models/ort.webgpu.bundle.min.js');
  const open = async (provider) => {
    session = await openModel(ENHANCER.parts, (progress) => self.postMessage({ progress }), { provider, ...(found && { ort, runtime: GPU_RUNTIME }) });
  };
  if (found && tryGpu) {
    try {
      await open('webgpu');
      await checkGpu();
      (await ort.env.webgpu.device).lost.then(() => {
        lost = true;
        self.postMessage({ error: 'GPU' });
      });
      const began = performance.now();
      await run({ rgba: new Uint8ClampedArray(192 * 192 * 4), w: 192, h: 192 });
      return { gpu: true, ms: performance.now() - began };
    } catch (e) {
      if (e.message === 'DOWNLOAD') throw e;
      console.info('Enhance cannot use the graphics card:', e.message);
    }
  }
  await open('wasm');
  return { gpu: false };
}

/** RGBA pixels in, RGBA pixels four times as wide and high out. */
async function run({ rgba, w, h }) {
  const n = w * h;
  const input = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) for (let p = 0; p < n; p++) input[c * n + p] = rgba[p * 4 + c] / 255;
  const v = await infer(input, w, h);
  matchTone(v, input, w, h);
  const N = n * 16;
  const out = new Uint8ClampedArray(N * 4).fill(255); // clamps and rounds by itself
  for (let c = 0; c < 3; c++) for (let p = 0; p < N; p++) out[p * 4 + c] = v[c * N + p] * 255;
  return out;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      self.postMessage(await start(data.gpu));
    } else {
      if (lost) throw new Error('GPU');
      const rgba = await run(data);
      self.postMessage({ rgba }, [rgba.buffer]);
    }
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
