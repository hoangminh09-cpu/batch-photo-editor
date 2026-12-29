/**
 * Runs a subject-detection model off the main thread. Everything is served from
 * this site and the photo never leaves the device. Closing the worker is the only
 * way to give the model's memory back, so matte.js does that when it is idle.
 */
import { openModel, ort } from './model-loader.js';
import { MODELS } from './matte-models.js';

let session = null;
let spec = null;

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** RGBA pixels at the model's size in, one alpha byte per pixel out. */
async function run(rgba) {
  const S = spec.side;
  const n = S * S;
  const input = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    for (let p = 0; p < n; p++) input[c * n + p] = (rgba[p * 4 + c] / 255 - MEAN[c]) / STD[c];
  }
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) }, [session.outputNames[0]]);
  const v = result[session.outputNames[0]].data;
  const alpha = new Uint8Array(n);
  for (let p = 0; p < n; p++) alpha[p] = Math.round(255 * (spec.logits ? 1 / (1 + Math.exp(-v[p])) : Math.min(1, Math.max(0, v[p]))));
  return alpha;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      spec = MODELS[data.start];
      session = await openModel(spec.parts, (progress) => self.postMessage({ progress }));
      self.postMessage({ ready: true });
    } else {
      const alpha = await run(data.rgba);
      self.postMessage({ alpha }, [alpha.buffer]);
    }
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
