/** Draws the pictures of the row of tiles on the home screen, using installed Chrome: four products, and a messy table for each. */
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
const files = await page.evaluate(async (source) => {
  const { DEMO_PRODUCTS, drawProduct, roundRect } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const W = 540, H = 360, UNIT = H / 900; // drawProduct works in a square of 900
  // foot: how far below its middle drawProduct ends the product
  const SCENES = [
    { product: 'Aura Serum', foot: 257, wall: '#b9c4bd', table: '#a9794f', things: ['#6f8f6a', '#d9cbb2', '#8c4a35', '#e9e4d8', '#54697a'] },
    { product: 'Nimbus Mug', foot: 232, wall: '#d8c3a5', table: '#7b5a43', things: ['#c2683f', '#efe6d6', '#46584a', '#d7a94b', '#8b6f8f'] },
    { product: 'Terra Box', foot: 265, wall: '#9fb2c0', table: '#c7a27a', things: ['#35506b', '#f0ece2', '#7f9b6c', '#a8483f', '#d8b36a'] },
    { product: 'Sage Jar', foot: 222, wall: '#c9aca0', table: '#8d6c52', things: ['#5d7f8d', '#e8d9c4', '#b5523b', '#3f4a44', '#d9a066'] },
  ];
  const sheet = () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H * SCENES.length });
    return [canvas, canvas.getContext('2d')];
  };
  const cell = (ctx, i, draw) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, i * H, W, H);
    ctx.clip();
    ctx.translate(W / 2, i * H);
    ctx.scale(UNIT, UNIT);
    draw(); // x is 0 in the middle, y goes from 0 to 900
    ctx.restore();
  };

  const drawMess = (ctx, { wall, table, things }, seed) => {
    let s = seed * 7919 + 17;
    const rnd = (from, to) => { s = (s * 16807) % 2147483647; return from + (s / 2147483647) * (to - from); };
    const blur = (px) => { ctx.filter = `blur(${px}px)`; };
    ctx.fillStyle = wall;
    ctx.fillRect(-700, 0, 1400, 900);
    blur(14);
    ctx.fillStyle = 'rgba(255,255,255,0.4)'; // light from a window
    for (const x of [-560, -330]) ctx.fillRect(x + seed * 190, -20, 190, 330);
    blur(3);
    ctx.fillStyle = table;
    ctx.fillRect(-740, 520, 1480, 420);
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = `rgba(40,20,5,${rnd(0.04, 0.16)})`;
      ctx.fillRect(rnd(-800, 400), rnd(530, 890), rnd(200, 800), rnd(3, 10));
    }
    // things at the back, from the left to the right edge
    blur(5);
    for (let x = -690, i = seed; x < 640; i++) {
      const w = rnd(95, 180), h = rnd(190, 430), y = rnd(560, 640);
      ctx.fillStyle = 'rgba(30,15,5,0.3)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + 24, y, w * 0.72, 24, 0, 0, 7);
      ctx.fill();
      ctx.fillStyle = things[i % 5];
      if (i % 3 === 0) { // a plant
        for (let k = 0; k < 11; k++) {
          ctx.beginPath();
          ctx.ellipse(x + w / 2 + (k - 5) * 17, y - h * 0.62, 17, h * 0.42, (k - 5) * 0.2, 0, 7);
          ctx.fillStyle = k % 2 ? '#54744f' : '#3f5c40';
          ctx.fill();
        }
        ctx.fillStyle = things[(i + 2) % 5];
        roundRect(ctx, x + 10, y - h * 0.38, w - 20, h * 0.38, 18);
        ctx.fill();
      } else if (i % 3 === 1) { // books
        for (let bx = x, k = 0; bx < x + w; k++) {
          const bw = rnd(26, 48), bh = h * rnd(0.72, 1);
          ctx.fillStyle = things[(i + k) % 5];
          ctx.fillRect(bx, y - bh, bw, bh);
          ctx.fillStyle = 'rgba(255,255,255,0.45)';
          ctx.fillRect(bx + 5, y - bh * 0.8, bw - 10, 16);
          bx += bw + 2;
        }
      } else { // a jar with a lid
        roundRect(ctx, x, y - h * 0.7, w, h * 0.7, 28);
        ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        roundRect(ctx, x + 8, y - h * 0.7 - 34, w - 16, 48, 12);
        ctx.fill();
      }
      x += w + rnd(6, 34);
    }
    // papers, a cable and small things in front
    blur(2);
    for (let i = 0; i < 6; i++) {
      ctx.save();
      ctx.translate((i % 2 ? 1 : -1) * rnd(230, 620), rnd(720, 880));
      ctx.rotate(rnd(-0.7, 0.7));
      ctx.shadowColor = 'rgba(30,15,5,0.45)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 5;
      ctx.fillStyle = i < 3 ? '#f1ece1' : things[(i + seed) % 5];
      if (i < 4) ctx.fillRect(-120, -50, 240, 100);
      else { ctx.beginPath(); ctx.ellipse(0, 0, 46, 34, 0, 0, 7); ctx.fill(); }
      ctx.restore();
    }
    ctx.strokeStyle = '#2b2b2b';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(-700, 800);
    ctx.bezierCurveTo(-360, 640, -420, 960, -120, 850);
    ctx.bezierCurveTo(160, 750, 260, 960, 700, 770);
    ctx.stroke();
    ctx.filter = 'none';
  };

  const [mess, m] = sheet();
  const [products, p] = sheet();
  SCENES.forEach((scene, i) => {
    cell(m, i, () => drawMess(m, scene, i));
    cell(p, i, () => {
      p.translate(0, 750);
      p.scale(1.25, 1.25);
      for (const [blur, width, height, alpha] of [[16, 230, 26, 0.22], [5, 165, 9, 0.35]]) {
        p.filter = `blur(${blur * UNIT * 1.25}px)`;
        p.fillStyle = `rgba(0,0,0,${alpha})`;
        p.beginPath();
        p.ellipse(0, 0, width, height, 0, 0, 7);
        p.fill();
      }
      p.filter = 'none';
      drawProduct(p, DEMO_PRODUCTS.find((d) => d.name === scene.product), 0, -scene.foot, 900, 900, false);
    });
  });
  return { 'icons/tiles-before.webp': mess.toDataURL('image/webp', 0.8), 'icons/tiles-products.webp': products.toDataURL('image/webp', 0.88) };
}, await readFile('scripts/test-photos.js', 'utf8'));
await browser.close();
for (const [path, url] of Object.entries(files)) {
  const bytes = Buffer.from(url.split(',')[1], 'base64');
  await writeFile(path, bytes);
  console.log(path, `${Math.round(bytes.length / 1024)} KB`);
}
