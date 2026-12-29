/**
 * Tap to select, off the main thread. The encoder looks at the photo once; the
 * decoder then answers each tap. They run in separate workers, so that the
 * encoder's memory can be given back.
 */
import { openModel, ort } from '../model-loader.js';
import { PICKER } from '../matte-models.js';

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
const SMALL = 256; // side of the decoder's masks

let session = null;
let photo = null;

/** The photo sits in the top left of the square; the transparent rest stays zero. */
async function encode(rgba) {
  const S = PICKER.side;
  const n = S * S;
  const input = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) for (let p = 0; p < n; p++) if (rgba[p * 4 + 3]) input[c * n + p] = (rgba[p * 4 + c] / 255 - MEAN[c]) / STD[c];
  const r = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, S, S]) });
  return { image: r.image_embeddings.data, positions: r.image_positional_embeddings.data, dims: r.image_embeddings.dims };
}

/**
 * Three candidate areas for a tap, each a mask (0 or 255) stretched over the whole photo.
 * The score is the model's own, marked down where small changes would move the border a lot.
 */
async function pick({ x, y, w, h }) {
  const r = await session.run({
    input_points: new ort.Tensor('float32', [x, y], [1, 1, 1, 2]),
    input_labels: new ort.Tensor('int64', [1n], [1, 1, 1]),
    image_embeddings: new ort.Tensor('float32', photo.image, photo.dims),
    image_positional_embeddings: new ort.Tensor('float32', photo.positions, photo.dims),
  });
  const v = r.pred_masks.data;
  const kx = (w * SMALL) / PICKER.side / SMALL;
  const ky = (h * SMALL) / PICKER.side / SMALL;
  const maxX = (w * SMALL) / PICKER.side - 1;
  const maxY = (h * SMALL) / PICKER.side - 1;
  return [...r.iou_scores.data].map((score, m) => {
    const alpha = new Uint8Array(SMALL * SMALL);
    let area = 0;
    let sure = 0;
    let maybe = 0;
    for (let j = 0, p = 0; j < SMALL; j++) {
      const fy = Math.min(maxY, Math.max(0, (j + 0.5) * ky - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(SMALL - 1, y0 + 1);
      for (let i = 0; i < SMALL; i++, p++) {
        const fx = Math.min(maxX, Math.max(0, (i + 0.5) * kx - 0.5));
        const x0 = Math.floor(fx);
        const x1 = Math.min(SMALL - 1, x0 + 1);
        const at = (yy, xx) => v[(m * SMALL + yy) * SMALL + xx];
        const top = at(y0, x0) * (1 - fx + x0) + at(y0, x1) * (fx - x0);
        const low = at(y1, x0) * (1 - fx + x0) + at(y1, x1) * (fx - x0);
        const inside = top * (1 - fy + y0) + low * (fy - y0);
        if (inside > 1) sure++;
        if (inside > -1) maybe++;
        if (inside <= 0) continue;
        alpha[p] = 255;
        area++;
      }
    }
    return { score: score * (sure / Math.max(1, maybe)), alpha, side: SMALL, area: area / alpha.length };
  });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      session = await openModel(PICKER[data.start], (progress) => self.postMessage({ progress }));
      self.postMessage({ ready: true });
    } else if (data.rgba) self.postMessage({ photo: await encode(data.rgba) });
    else if (data.photo) {
      photo = data.photo;
      self.postMessage({ ready: true });
    } else self.postMessage({ areas: await pick(data) });
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
