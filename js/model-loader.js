/** For the model workers: downloads and keeps model files, and starts ONNX Runtime with them. */
import * as cpu from '../models/ort.wasm.bundle.min.js';
import { CACHE, RUNTIME } from './matte-models.js';

export { cpu as ort };

/** Threads need the headers that sw.js adds: not on the very first page, and not in the apps. */
const THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(8, Math.floor(navigator.hardwareConcurrency / 2))) : 1;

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

/** Resolves to a session. onProgress gets whole percentages of the download. */
export async function openModel(parts, onProgress, { ort = cpu, runtime = RUNTIME, provider = 'wasm' } = {}) {
  const total = [...runtime, ...parts].reduce((n, p) => n + p.size, 0);
  let done = 0;
  let shown = -1;
  const onBytes = (n) => {
    done += n;
    const pct = Math.floor((done / total) * 100);
    if (pct !== shown) onProgress((shown = pct));
  };
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = THREADS;
  ort.env.wasm.wasmBinary = (await load(runtime, onBytes)).buffer;
  const model = await load(parts, onBytes);
  return ort.InferenceSession.create(model, {
    executionProviders: [provider],
    enableCpuMemArena: false,
    enableMemPattern: false,
    graphOptimizationLevel: 'basic', // the higher levels need more memory and are no faster here
  });
}
