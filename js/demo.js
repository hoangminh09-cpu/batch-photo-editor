/**
 * Generates a handful of studio-style product photos on plain backgrounds so the
 * batch flow (import -> cutout -> edit -> apply to all -> export) can be tested
 * without picking files from disk.
 */

const DEMO_PRODUCTS = [
  { brand: 'AURA', name: 'Aura Serum', kind: 'bottle', color: '#e8b04a', cap: '#1f2937', ink: '#1f2937' },
  { brand: 'NIMBUS', name: 'Nimbus Mug', kind: 'mug', color: '#3b82f6', cap: '#1e3a8a', ink: '#ffffff' },
  { brand: 'KITE', name: 'Kite Box', kind: 'box', color: '#ef4444', cap: '#7f1d1d', ink: '#ffffff' },
  { brand: 'LUMEN', name: 'Lumen Jar', kind: 'jar', color: '#10b981', cap: '#065f46', ink: '#ffffff' },
  { brand: 'VERA', name: 'Vera Tube', kind: 'tube', color: '#8b5cf6', cap: '#4c1d95', ink: '#ffffff' },
  { brand: 'PICO', name: 'Pico Perfume', kind: 'perfume', color: '#ec4899', cap: '#831843', ink: '#ffffff' },
  { brand: 'ORBIT', name: 'Orbit Bottle', kind: 'bottle', color: '#0ea5e9', cap: '#0c4a6e', ink: '#ffffff' },
  { brand: 'TERRA', name: 'Terra Box', kind: 'box', color: '#f97316', cap: '#7c2d12', ink: '#ffffff' },
  { brand: 'SAGE', name: 'Sage Jar', kind: 'jar', color: '#84cc16', cap: '#3f6212', ink: '#1a2e05' },
  { brand: 'MONO', name: 'Mono Tube', kind: 'tube', color: '#334155', cap: '#0f172a', ink: '#ffffff' },
  { brand: 'ROSE', name: 'Rose Perfume', kind: 'perfume', color: '#fb7185', cap: '#881337', ink: '#ffffff' },
  { brand: 'COCO', name: 'Coco Mug', kind: 'mug', color: '#d97706', cap: '#78350f', ink: '#ffffff' },
];

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function shade(hex, amount) {
  const n = parseInt(hex.replace('#', ''), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v + amount))));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawLabel(ctx, x, y, w, h, brand, p, radius = 10) {
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  roundRect(ctx, x, y, w, h, radius);
  ctx.fill();
  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.round(h * 0.34)}px Inter, Arial, sans-serif`;
  ctx.fillText(brand, x + w / 2, y + h * 0.38);
  ctx.font = `500 ${Math.round(h * 0.17)}px Inter, Arial, sans-serif`;
  ctx.fillStyle = '#4b5563';
  ctx.fillText('NATURAL · 250 ML', x + w / 2, y + h * 0.7);
  ctx.restore();
}

function drawProduct(ctx, p, cx, cy, W, H) {
  const grad = ctx.createLinearGradient(cx - 200, 0, cx + 200, 0);
  grad.addColorStop(0, shade(p.color, -24));
  grad.addColorStop(0.38, shade(p.color, 22));
  grad.addColorStop(0.7, p.color);
  grad.addColorStop(1, shade(p.color, -34));

  // contact shadow
  ctx.save();
  const sh = ctx.createRadialGradient(cx, cy + H * 0.3, 10, cx, cy + H * 0.3, W * 0.28);
  sh.addColorStop(0, 'rgba(0,0,0,0.22)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh;
  ctx.beginPath();
  ctx.ellipse(cx, cy + H * 0.3, W * 0.28, H * 0.05, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = grad;
  ctx.strokeStyle = 'rgba(0,0,0,0.08)';
  ctx.lineWidth = 2;

  if (p.kind === 'bottle') {
    const bw = W * 0.34;
    const bh = H * 0.46;
    const x = cx - bw / 2;
    const y = cy - bh / 2 + 50;
    roundRect(ctx, x, y, bw, bh, 34);
    ctx.fill();
    ctx.stroke();
    // shoulder + neck
    ctx.fillStyle = p.color;
    roundRect(ctx, cx - bw * 0.2, y - 54, bw * 0.4, 70, 12);
    ctx.fill();
    ctx.fillStyle = p.cap;
    roundRect(ctx, cx - bw * 0.26, y - 118, bw * 0.52, 72, 16);
    ctx.fill();
    drawLabel(ctx, x + 18, y + bh * 0.28, bw - 36, bh * 0.44, p.brand, p, 14);
  } else if (p.kind === 'jar') {
    const bw = W * 0.44;
    const bh = H * 0.36;
    const x = cx - bw / 2;
    const y = cy - bh / 2 + 60;
    roundRect(ctx, x, y, bw, bh, 48);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = p.cap;
    roundRect(ctx, x - 12, y - 46, bw + 24, 66, 22);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    roundRect(ctx, x + 14, y + 40, 26, bh - 90, 13);
    ctx.fill();
    drawLabel(ctx, x + 34, y + bh * 0.24, bw - 68, bh * 0.5, p.brand, p, 16);
  } else if (p.kind === 'box') {
    const bw = W * 0.4;
    const bh = H * 0.5;
    const x = cx - bw / 2;
    const y = cy - bh / 2 + 40;
    ctx.fillStyle = shade(p.color, -22);
    ctx.beginPath();
    ctx.moveTo(x, y + 46);
    ctx.lineTo(x + 44, y);
    ctx.lineTo(x + bw + 44, y);
    ctx.lineTo(x + bw, y + 46);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade(p.color, -36);
    ctx.beginPath();
    ctx.moveTo(x + bw, y + 46);
    ctx.lineTo(x + bw + 44, y);
    ctx.lineTo(x + bw + 44, y + bh - 46);
    ctx.lineTo(x + bw, y + bh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = grad;
    roundRect(ctx, x, y + 46, bw, bh - 46, 8);
    ctx.fill();
    drawLabel(ctx, x + 22, y + bh * 0.36, bw - 44, bh * 0.36, p.brand, p, 10);
  } else if (p.kind === 'tube') {
    const bw = W * 0.24;
    const bh = H * 0.48;
    const x = cx - bw / 2;
    const y = cy - bh / 2 + 44;
    ctx.beginPath();
    ctx.moveTo(x + 10, y);
    ctx.lineTo(x + bw - 10, y);
    ctx.lineTo(x + bw, y + bh);
    ctx.lineTo(x, y + bh);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.fillRect(x + 4, y, bw - 8, 20);
    ctx.fillStyle = p.cap;
    roundRect(ctx, cx - bw * 0.38, y + bh - 8, bw * 0.76, 56, 14);
    ctx.fill();
    ctx.save();
    ctx.translate(cx, y + bh * 0.46);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = p.ink;
    ctx.font = '800 34px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.brand, 0, 0);
    ctx.restore();
  } else if (p.kind === 'mug') {
    const bw = W * 0.36;
    const bh = H * 0.36;
    const x = cx - bw / 2 - 26;
    const y = cy - bh / 2 + 70;
    ctx.lineWidth = 30;
    ctx.strokeStyle = shade(p.color, -20);
    ctx.beginPath();
    ctx.arc(x + bw - 4, y + bh * 0.5, bh * 0.28, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.fillStyle = grad;
    roundRect(ctx, x, y, bw, bh, 34);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.ellipse(x + bw / 2, y + 6, bw / 2 - 8, 16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = p.ink;
    ctx.font = '800 44px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.brand, x + bw / 2, y + bh * 0.55);
  } else {
    // perfume
    const bw = W * 0.36;
    const bh = H * 0.34;
    const x = cx - bw / 2;
    const y = cy - bh / 2 + 90;
    roundRect(ctx, x, y, bw, bh, 22);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = p.color;
    roundRect(ctx, cx - bw * 0.16, y - 42, bw * 0.32, 52, 8);
    ctx.fill();
    ctx.fillStyle = p.cap;
    roundRect(ctx, cx - bw * 0.3, y - 116, bw * 0.6, 82, 12);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.93)';
    roundRect(ctx, cx - bw * 0.34, y + bh * 0.26, bw * 0.68, bh * 0.48, 8);
    ctx.fill();
    ctx.fillStyle = '#111827';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(bh * 0.2)}px Inter, Arial, sans-serif`;
    ctx.fillText(p.brand, cx, y + bh * 0.5);
  }
  ctx.restore();
}

function drawDemoPhoto(p, seed) {
  const W = 900;
  const H = 900;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const backdrops = ['#f3f3f1', '#eceef1', '#f5efe8', '#eef2ee', '#f2eef5', '#f4f0ea'];
  const base = backdrops[seed % backdrops.length];
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, H * 0.42, 60, W / 2, H * 0.42, W * 0.62);
  g.addColorStop(0, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // a soft horizon band (very low contrast so the cutout flood fill stays clean)
  ctx.fillStyle = 'rgba(0,0,0,0.025)';
  ctx.fillRect(0, H * 0.72, W, H * 0.28);
  drawProduct(ctx, p, W / 2, H * 0.46, W, H);
  // subtle vignette grain on product only? keep background plain.
  return canvas;
}

export async function makeDemoFiles(count = 12) {
  const out = [];
  const n = Math.max(1, Math.min(count, DEMO_PRODUCTS.length));
  for (let i = 0; i < n; i++) {
    const p = DEMO_PRODUCTS[i];
    const canvas = drawDemoPhoto(p, i);
    const blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
    out.push(new File([blob], `${p.name}.png`, { type: 'image/png' }));
  }
  return out;
}
