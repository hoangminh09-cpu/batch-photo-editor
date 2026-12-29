/** Runs the enhancer on one tile at a time, off the main thread. */
import { openModel, ort } from '../model-loader.js';
import { ENHANCER } from '../matte-models.js';

let session = null;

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

/** RGBA pixels in, RGBA pixels four times as wide and high out. */
async function run({ rgba, w, h }) {
  const n = w * h;
  const input = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) for (let p = 0; p < n; p++) input[c * n + p] = rgba[p * 4 + c] / 255;
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
  const v = result[session.outputNames[0]].data;
  matchTone(v, input, w, h);
  const N = n * 16;
  const out = new Uint8ClampedArray(N * 4).fill(255); // clamps and rounds by itself
  for (let c = 0; c < 3; c++) for (let p = 0; p < N; p++) out[p * 4 + c] = v[c * N + p] * 255;
  return out;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      session = await openModel(ENHANCER.parts, (progress) => self.postMessage({ progress }));
      self.postMessage({ ready: true });
    } else {
      const rgba = await run(data);
      self.postMessage({ rgba }, [rgba.buffer]);
    }
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
