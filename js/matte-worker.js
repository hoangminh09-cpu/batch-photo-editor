/**
 * Runs a subject-detection model off the main thread. Everything is served from
 * this site and the photo never leaves the device. Closing the worker is the only
 * way to give the model's memory back, so matte.js does that when it is idle.
 */
import * as ort from '../models/ort.wasm.bundle.min.js';
import { CACHE, MODELS, RUNTIME } from './matte-models.js';

let session = null;
let spec = null;

/** Downloads the parts into one buffer. Finished parts are kept, so a dropped connection resumes. */
async function load(parts, onBytes) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.size, 0));
  const cache = await self.caches?.open(CACHE).catch(() => null);
  let at = 0;
  for (const { file, size } of parts) {
    const url = new URL(`../models/${file}`, import.meta.url).href;
    const saved = await cache?.match(url).catch(() => null);
    const res = saved || (await fetch(url).catch(() => null));
    if (!res?.ok) throw new Error('DOWNLOAD');
    let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ failed: true }));
      if (done) break;
      if (!value || got + value.length > size) {
        got = -1;
        break;
      }
      out.set(value, at + got);
      got += value.length;
      onBytes(value.length);
    }
    if (got !== size) {
      await cache?.delete(url).catch(() => {});
      throw new Error('DOWNLOAD');
    }
    if (!saved) await cache?.put(url, new Response(out.slice(at, at + size))).catch(() => {});
    at += size;
  }
  return out;
}

async function start(name) {
  spec = MODELS[name];
  const total = [...RUNTIME, ...spec.parts].reduce((n, p) => n + p.size, 0);
  let done = 0;
  let shown = -1;
  const onBytes = (n) => {
    done += n;
    const pct = Math.floor((done / total) * 100);
    if (pct !== shown) self.postMessage({ progress: (shown = pct) });
  };
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = 1; // more threads need special headers that GitHub Pages cannot send
  ort.env.wasm.wasmBinary = (await load(RUNTIME, onBytes)).buffer;
  const model = await load(spec.parts, onBytes);
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    enableCpuMemArena: false,
    enableMemPattern: false,
    graphOptimizationLevel: 'basic', // the higher levels need more memory and are no faster here
  });
}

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
      await start(data.start);
      self.postMessage({ ready: true });
    } else {
      const alpha = await run(data.rgba);
      self.postMessage({ alpha }, [alpha.buffer]);
    }
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
