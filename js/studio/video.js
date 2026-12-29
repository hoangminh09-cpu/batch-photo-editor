/** Product animator: moves the layers of a design and records the canvas as a video. */
import { clamp } from '../util.js';
import { mainSubject } from './model.js';
import { drawBackground, drawLayer, preload } from './render.js';

export const MOTIONS = [
  ['push', 'Zoom in'], ['float', 'Float'], ['drop', 'Drop in'], ['slide', 'Slide in'], ['turn', 'Turn'], ['pulse', 'Pulse'], ['pan', 'Pan'],
];

const easeOut = (t) => 1 - (1 - clamp(t, 0, 1)) ** 3;
const bounce = (t) => {
  t = clamp(t, 0, 1);
  return 1 - Math.cos(t * Math.PI * 2.5) * Math.exp(-t * 5) * (1 - t);
};
const wave = (t) => Math.sin(t * Math.PI * 2);

/** t runs from 0 to 1 over the clip. */
export function drawFrame(ctx, doc, scale, motion, t) {
  const W = doc.w * scale;
  const H = doc.h * scale;
  const subject = mainSubject(doc);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, W, H);
  if (doc.bg.type === 'transparent') {
    ctx.fillStyle = '#ffffff'; // video has no transparency
    ctx.fillRect(0, 0, W, H);
  }
  const camera = (z, dx = 0) => ctx.setTransform(z, 0, 0, z, (W * (1 - z)) / 2 + dx, (H * (1 - z)) / 2);
  if (motion === 'push') camera(1 + 0.18 * t);
  if (motion === 'pan') camera(1.15, W * 0.07 * (1 - 2 * t));
  drawBackground(ctx, doc, scale);
  let order = 0;
  for (const l of doc.layers) {
    if (l.hidden) continue;
    ctx.save();
    const cx = l.x * scale;
    const cy = l.y * scale;
    const about = (sx, sy, rot = 0) => {
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.scale(sx, sy);
      ctx.translate(-cx, -cy);
    };
    if (l === subject) {
      if (motion === 'float') ctx.translate(0, wave(t * 2) * H * 0.018);
      if (motion === 'drop') ctx.translate(0, (bounce(t * 2.2) - 1) * H * 0.8);
      if (motion === 'slide') ctx.translate((easeOut(t * 2.5) - 1) * W, 0);
      // 2D photo: swing instead of a full turn, which would show it paper-thin.
      if (motion === 'turn') about(Math.cos(wave(t) * 0.9), 1);
      if (motion === 'pulse') about(1 + wave(t * 3) * 0.03, 1 + wave(t * 3) * 0.03);
    } else if (l.type === 'text' || (l.type === 'shape' && l.w < doc.w * 0.6)) {
      // Captions arrive one after another.
      const k = easeOut((t - 0.08 - order++ * 0.07) * 6);
      ctx.globalAlpha = k;
      ctx.translate(0, (1 - k) * H * 0.03);
    }
    drawLayer(ctx, l, scale, { docW: doc.w, docH: doc.h });
    ctx.restore();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

const videoTypes = () =>
  typeof MediaRecorder === 'undefined'
    ? []
    : ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].filter((m) => MediaRecorder.isTypeSupported(m));
export const videoType = () => videoTypes()[0] || null;

/** Records in real time. Resolves to a Blob. */
export async function recordVideo(doc, motion, seconds, onProgress) {
  if (!videoType()) throw new Error('This browser cannot record video');
  // A browser can claim a format and still record nothing when its encoder is unavailable.
  for (const type of videoTypes()) {
    const blob = await recordAs(type, doc, motion, seconds, onProgress).catch((e) => console.info('Recording failed:', type, e.message));
    if (blob?.size) return blob;
  }
  throw new Error('This device could not record the video. Close other apps and try again.');
}

async function recordAs(type, doc, motion, seconds, onProgress) {
  await preload(doc);
  const scale = Math.min(1, 1080 / Math.min(doc.w, doc.h), 1920 / Math.max(doc.w, doc.h));
  const canvas = document.createElement('canvas');
  // H.264 needs even sizes.
  canvas.width = Math.round((doc.w * scale) / 2) * 2;
  canvas.height = Math.round((doc.h * scale) / 2) * 2;
  const ctx = canvas.getContext('2d');
  drawFrame(ctx, doc, scale, motion, 0.5); // fills the caches, so the clip starts smoothly
  drawFrame(ctx, doc, scale, motion, 0);
  const stream = canvas.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((resolve, reject) => {
    rec.onstop = resolve;
    rec.onerror = (e) => reject(e.error || new Error('Recording failed'));
  });
  rec.start(250);
  const start = performance.now();
  await new Promise((resolve, reject) => {
    const step = () => {
      const t = (performance.now() - start) / 1000 / seconds;
      try {
        drawFrame(ctx, doc, scale, motion, Math.min(1, t));
      } catch (e) {
        reject(e);
        return;
      }
      onProgress?.(Math.min(1, t));
      if (t >= 1) resolve();
      else requestAnimationFrame(step);
    };
    step();
  });
  rec.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  return new Blob(chunks, { type: type.split(';')[0] });
}
