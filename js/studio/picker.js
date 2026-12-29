/** Finds the object or surface under a tap with an on-device model. */
import { CACHE, PICKER } from '../matte-models.js';
import { releaseModel } from '../matte.js';
import { releaseCanvas } from '../imageproc.js';
import { openWorker } from './ai-worker.js';
import { makeCanvas } from './fx.js';

const WORKER = new URL('./picker-worker.js', import.meta.url);

/** Is the model on this device already? If not, it is only downloaded once the user taps. */
export async function pickerSaved() {
  try {
    const cache = await caches.open(CACHE);
    const urls = [...PICKER.encoder, ...PICKER.decoder].map(({ file }) => new URL(`../../models/${file}`, import.meta.url).href);
    return (await Promise.all(urls.map((u) => cache.match(u)))).every(Boolean);
  } catch {
    return false;
  }
}

/** onStatus gets short texts while the model gets ready, then ''. */
export function openPicker(source, onStatus) {
  const k = PICKER.side / Math.max(source.width, source.height);
  const w = Math.round(source.width * k);
  const h = Math.round(source.height * k);
  let stopper = new AbortController();
  let photo = null;
  let decoder = null;
  let starting = null;

  async function prepare(signal) {
    releaseModel(); // phones cannot hold both models
    const loading = (pct) => onStatus(pct < 100 ? `Loading the model: ${pct}%` : 'Starting…');
    if (!photo) {
      const encoder = openWorker(WORKER, signal, loading);
      try {
        await encoder.request({ start: 'encoder' });
        onStatus('Looking at the photo…');
        const c = makeCanvas(PICKER.side, PICKER.side);
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        releaseCanvas(c);
        photo = (await encoder.request({ rgba: data }, [data.buffer])).photo;
      } finally {
        encoder.close(); // gives its memory back
      }
    }
    const next = openWorker(WORKER, signal, loading);
    try {
      await next.request({ start: 'decoder' });
      await next.request({ photo });
    } catch (e) {
      next.close();
      throw e;
    }
    decoder = next;
    onStatus('');
  }

  const start = () => {
    if (!starting) {
      const mine = prepare(stopper.signal);
      starting = mine;
      mine.catch(() => starting === mine && (starting = null));
    }
    return starting;
  };

  return {
    start,
    ready: () => !!decoder,
    /** Areas that contain the point, from small to large, and which of them is the best guess. */
    async pick(x, y) {
      await start();
      const { areas } = await decoder.request({ x: x * k, y: y * k, w, h });
      const top = Math.max(...areas.map((a) => a.score));
      const list = areas
        .filter((a) => a.area > 0)
        .sort((a, b) => a.area - b.area)
        .filter((a, i, all) => i === all.length - 1 || all[i + 1].area > a.area * 1.1); // nearly the same: keep the larger
      const best = list.findLastIndex((a) => a.score >= top - 0.06);
      return { list, best: best < 0 ? list.length - 1 : best };
    },
    /** Frees memory for another model. The next pick starts again, without looking at the photo twice. */
    rest() {
      stopper.abort();
      stopper = new AbortController();
      decoder?.close();
      decoder = starting = null;
    },
  };
}
