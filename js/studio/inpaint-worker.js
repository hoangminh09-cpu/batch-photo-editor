/**
 * Patch-based inpainting (after Wexler et al. and PatchMatch, Barnes et al.):
 * from coarse to fine, every patch touching the hole looks for its most similar
 * known patch, then the hole is rebuilt from those matches.
 * In:  { rgb: Float32Array(w*h*3), hole: Uint8Array (0 known, 1 fill, 2 ignore), w, h }
 * Out: { nnf: Int32Array | null (best known position per pixel, -1 = none), low: rgb }
 */
const R = 3;

let seed = 12345;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  return (seed >>> 0) / 4294967296;
};

function halve({ rgb, hole, w, h }) {
  const W = Math.max(1, w >> 1);
  const H = Math.max(1, h >> 1);
  const out = new Float32Array(W * H * 3);
  const oh = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let n = 0;
      let fill = 0;
      const p = y * W + x;
      for (let k = 0; k < 4; k++) {
        const q = Math.min(h - 1, y * 2 + (k >> 1)) * w + Math.min(w - 1, x * 2 + (k & 1));
        if (hole[q] === 1) fill = 1;
        if (hole[q]) continue;
        n++;
        for (let c = 0; c < 3; c++) out[p * 3 + c] += rgb[q * 3 + c];
      }
      if (n) for (let c = 0; c < 3; c++) out[p * 3 + c] /= n;
      oh[p] = fill ? 1 : n ? 0 : 2;
    }
  }
  return { rgb: out, hole: oh, w: W, h: H };
}

/** Fills holes from the outside in with the average of known neighbours. */
function diffuse({ rgb, hole, w, h }) {
  const known = Uint8Array.from(hole, (v) => (v ? 0 : 1));
  let front = [];
  for (let p = 0; p < w * h; p++) if (!known[p]) front.push(p);
  while (front.length) {
    const done = [];
    const rest = [];
    for (const p of front) {
      const x = p % w;
      const y = (p - x) / w;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const q = Y * w + X;
          if (!known[q]) continue;
          r += rgb[q * 3];
          g += rgb[q * 3 + 1];
          b += rgb[q * 3 + 2];
          n++;
        }
      }
      if (n) done.push([p, r / n, g / n, b / n]);
      else rest.push(p);
    }
    if (!done.length) return;
    for (const [p, r, g, b] of done) {
      rgb[p * 3] = r;
      rgb[p * 3 + 1] = g;
      rgb[p * 3 + 2] = b;
      known[p] = 1;
    }
    front = rest;
  }
}

function solve(level, start, iterations) {
  const { rgb, hole, w, h } = level;
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
  // Sources: patches that are fully inside the image and fully known.
  const bad = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      bad[(y + 1) * (w + 1) + x + 1] = bad[y * (w + 1) + x + 1] + bad[(y + 1) * (w + 1) + x] - bad[y * (w + 1) + x] + (hole[y * w + x] ? 1 : 0);
    }
  }
  const valid = new Uint8Array(w * h);
  const sources = [];
  for (let y = R; y < h - R; y++) {
    for (let x = R; x < w - R; x++) {
      const [a, b, c, d] = [y - R, y + R + 1, x - R, x + R + 1];
      if (bad[b * (w + 1) + d] - bad[a * (w + 1) + d] - bad[b * (w + 1) + c] + bad[a * (w + 1) + c]) continue;
      valid[y * w + x] = 1;
      sources.push(y * w + x);
    }
  }
  if (sources.length < 12) return null;

  // Targets: every patch that overlaps the hole.
  const targets = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = false;
      for (let dy = -R; dy <= R && !hit; dy++) {
        for (let dx = -R; dx <= R; dx++) if (inside(x + dx, y + dy) && hole[(y + dy) * w + x + dx] === 1) { hit = true; break; }
      }
      if (hit) targets.push(y * w + x);
    }
  }

  const nnf = new Int32Array(w * h).fill(-1);
  const cost = new Float32Array(w * h).fill(Infinity);
  const distance = (p, q, limit) => {
    const px = p % w;
    const py = (p - px) / w;
    let sum = 0;
    let n = 0;
    for (let dy = -R; dy <= R; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -R; dx <= R; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w || hole[y * w + x] === 2) continue;
        const i = (y * w + x) * 3;
        const j = (q + dy * w + dx) * 3;
        const r = rgb[i] - rgb[j];
        const g = rgb[i + 1] - rgb[j + 1];
        const b = rgb[i + 2] - rgb[j + 2];
        // Real pixels count more than guessed ones, so structure grows inwards.
        const wt = hole[y * w + x] ? 1 : 3;
        sum += (r * r + g * g + b * b) * wt;
        n += wt;
      }
      if (sum > limit * 200) return Infinity;
    }
    return n ? sum / n : Infinity;
  };
  const attempt = (p, q) => {
    if (q < 0 || !valid[q]) return;
    const c = distance(p, q, cost[p]);
    if (c < cost[p]) {
      cost[p] = c;
      nnf[p] = q;
    }
  };

  for (let it = 0; it < iterations; it++) {
    for (const p of targets) {
      const q = it === 0 && start ? start[p] : nnf[p];
      cost[p] = Infinity;
      nnf[p] = -1;
      attempt(p, q);
      if (nnf[p] < 0) attempt(p, sources[(rand() * sources.length) | 0]);
    }
    for (let pass = 0; pass < 3; pass++) {
      const back = pass % 2 === 1;
      const step = back ? 1 : -1;
      for (let k = 0; k < targets.length; k++) {
        const p = targets[back ? targets.length - 1 - k : k];
        const x = p % w;
        if (x + step >= 0 && x + step < w && nnf[p + step] >= 0) attempt(p, nnf[p + step] - step);
        const v = p + step * w;
        if (v >= 0 && v < w * h && nnf[v] >= 0) attempt(p, nnf[v] - step * w);
        for (let r = Math.max(w, h); r >= 1; r /= 2) {
          const q = nnf[p] < 0 ? sources[0] : nnf[p];
          const qx = Math.round((q % w) + (rand() * 2 - 1) * r);
          const qy = Math.round(Math.floor(q / w) + (rand() * 2 - 1) * r);
          if (inside(qx, qy)) attempt(p, qy * w + qx);
        }
        if (pass === 0) attempt(p, sources[(rand() * sources.length) | 0]);
      }
    }
    // Vote: each hole pixel becomes the weighted mean of what its patches suggest.
    const next = new Float32Array(rgb);
    for (const p of targets) {
      if (hole[p] !== 1) continue;
      const x = p % w;
      const y = (p - x) / w;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (!inside(x + dx, y + dy)) continue;
          const t = p + dy * w + dx;
          if (nnf[t] < 0) continue;
          const j = (nnf[t] - dy * w - dx) * 3;
          const wt = 1 / (6 + cost[t]) ** 1.5;
          r += rgb[j] * wt;
          g += rgb[j + 1] * wt;
          b += rgb[j + 2] * wt;
          n += wt;
        }
      }
      if (!n) continue;
      next[p * 3] = r / n;
      next[p * 3 + 1] = g / n;
      next[p * 3 + 2] = b / n;
    }
    rgb.set(next);
  }
  return nnf;
}

self.onmessage = ({ data }) => {
  const levels = [data];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) > 40 && levels.length < 6) levels.push(halve(levels.at(-1)));
  let above = null;
  let nnf = null;
  for (let i = levels.length - 1; i >= 0; i--) {
    const lv = levels[i];
    let start = null;
    if (!above) diffuse(lv);
    else {
      if (!nnf) diffuse(lv);
      else {
        start = new Int32Array(lv.w * lv.h).fill(-1);
        for (let p = 0; p < lv.w * lv.h; p++) {
          const x = p % lv.w;
          const y = (p - x) / lv.w;
          const ax = Math.min(above.w - 1, x >> 1);
          const ay = Math.min(above.h - 1, y >> 1);
          const a = ay * above.w + ax;
          if (lv.hole[p] === 1) for (let c = 0; c < 3; c++) lv.rgb[p * 3 + c] = above.rgb[a * 3 + c];
          if (nnf[a] >= 0) {
            const qx = (nnf[a] % above.w) * 2 + (x & 1);
            const qy = Math.floor(nnf[a] / above.w) * 2 + (y & 1);
            if (qx < lv.w && qy < lv.h) start[p] = qy * lv.w + qx;
          }
        }
      }
    }
    nnf = solve(lv, start, i === 0 ? 2 : i === 1 ? 3 : 5);
    above = lv;
  }
  self.postMessage({ nnf, low: levels[0].rgb });
};
