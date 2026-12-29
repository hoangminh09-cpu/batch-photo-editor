/**
 * "Improve lighting": brightens a photo until its lightest parts are nearly white and lifts
 * dark tones a little. The boost is limited, so black products stay black.
 */
import { clamp } from './util.js';

const TARGET = 250; // where the lightest parts of the product should end up
const KNEE = 0.88; // above this, tones are eased towards white instead of clipped

/** How much a picture can be brightened: 1 means it is bright enough. Ignores transparent pixels. */
export function measureLight(source, w, h) {
  const s = Math.min(1, 160 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  c.width = c.height = 0;
  const luma = [];
  const peak = [];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    luma.push(0.213 * d[i] + 0.715 * d[i + 1] + 0.072 * d[i + 2]);
    peak.push(Math.max(d[i], d[i + 1], d[i + 2]));
  }
  if (!luma.length) return 1;
  const top = (list) => list.sort((a, b) => a - b)[Math.floor(list.length * 0.98)];
  // A strong colour looks dark but has little room left, so its highest channel counts too.
  const light = Math.max(1, top(luma), top(peak) * 0.9);
  // With nothing light in it, the product is probably dark itself.
  const limit = 1.1 + 0.15 * clamp((light - 50) / 60, 0, 1);
  return clamp(TARGET / light, 1, limit);
}

/** Brightens a canvas in place, in strips, so that large exports need little extra memory. */
export function applyLight(canvas, gain) {
  if (gain < 1.01) return;
  const lift = 1 - 0.32 * (gain - 1);
  const ease = (gain - KNEE) / (1 - KNEE); // meets the straight part without a bend, and keeps white white
  const tone = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const v = (i / 255) * gain;
    tone[i] = 255 * (v <= KNEE ? v : KNEE + (1 - KNEE) * (1 - (1 - (v - KNEE) / (gain - KNEE)) ** ease)) ** lift;
  }
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < canvas.height; y += 512) {
    const img = ctx.getImageData(0, y, canvas.width, Math.min(512, canvas.height - y));
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      d[i] = tone[d[i]];
      d[i + 1] = tone[d[i + 1]];
      d[i + 2] = tone[d[i + 2]];
    }
    ctx.putImageData(img, 0, y);
  }
}
