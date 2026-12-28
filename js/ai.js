const RECENT_KEY = 're-photoroom.recentAIBackgrounds';

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const SCENES = [
  { keys: ['marble'], style: 'marble', palette: ['#f4f1ec', '#d9d4cc', '#8d8a86'] },
  { keys: ['wood', 'wooden', 'oak', 'table'], style: 'wood', palette: ['#b98a5c', '#8a5a33', '#5d3a1f'] },
  { keys: ['beach', 'sand', 'desert'], style: 'beach', palette: ['#f3e2c3', '#d8c29a', '#8ec5e8'] },
  { keys: ['ocean', 'sea', 'water', 'lake', 'pool'], style: 'waves', palette: ['#bfe3f5', '#4f9fd0', '#1d5f8a'] },
  { keys: ['kitchen', 'tile', 'bathroom'], style: 'tiles', palette: ['#f7f4ef', '#e6e0d6', '#cfc6b8'] },
  { keys: ['sunset', 'sunrise', 'sun', 'golden'], style: 'sunset', palette: ['#ffd9a0', '#ff9a6b', '#8a4a7a'] },
  { keys: ['forest', 'nature', 'green', 'plant', 'leaf', 'garden'], style: 'bokeh', palette: ['#dff0d8', '#7fb069', '#33582f'] },
  { keys: ['pastel'], style: 'pastel', palette: ['#ffe3ec', '#e3f0ff', '#fff6d8'] },
  { keys: ['studio', 'product'], style: 'studio', palette: ['#ffffff', '#ececec', '#cfcfcf'] },
  { keys: ['pink', 'rose'], style: 'studio', palette: ['#ffe4ee', '#ffc2d9', '#e891b5'] },
  { keys: ['blue', 'tech'], style: 'studio', palette: ['#e6f1ff', '#b7d4ff', '#5c8de0'] },
  { keys: ['orange', 'warm'], style: 'studio', palette: ['#fff0df', '#ffd0a1', '#e59355'] },
  { keys: ['black', 'dark', 'night', 'luxury'], style: 'bokeh', palette: ['#2b2b30', '#141418', '#3a3a44'] },
  { keys: ['concrete', 'grey', 'gray', 'stone'], style: 'marble', palette: ['#e9e9e9', '#c4c4c4', '#8a8a8a'] },
];

function pickScene(prompt) {
  const p = prompt.toLowerCase();
  for (const sc of SCENES) if (sc.keys.some((k) => p.includes(k))) return sc;
  return null;
}

function drawScene(ctx, W, H, prompt, seed) {
  const rand = mulberry32((seed ^ hashString(prompt || 'scene')) >>> 0);
  const sc = pickScene(prompt || '');
  const base = sc?.palette || [
    ['#f2f2f2', '#dcdcdc', '#bdbdbd'],
    ['#ffe9d6', '#f7c9a3', '#e39b6b'],
    ['#e5efff', '#bfd4f2', '#8fa8d6'],
    ['#eaf6ea', '#c5e3c4', '#93bf92'],
    ['#fdeaf2', '#f5c6da', '#dd9ab6'],
  ][Math.floor(rand() * 5)];
  const style = sc?.style || ['studio', 'pastel', 'bokeh'][Math.floor(rand() * 3)];

  const ang = rand() * Math.PI * 0.25 - 0.12;
  const g = ctx.createLinearGradient(0, 0, Math.sin(ang) * W * 0.4, H);
  g.addColorStop(0, base[0]);
  g.addColorStop(0.58 + rand() * 0.12, base[1]);
  g.addColorStop(1, base[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  const horizon = H * (0.58 + rand() * 0.14);

  if (style === 'marble') {
    ctx.lineCap = 'round';
    for (let i = 0; i < 16; i++) {
      ctx.beginPath();
      let x = rand() * W;
      let y = rand() * H;
      ctx.moveTo(x, y);
      const steps = 4 + Math.floor(rand() * 4);
      for (let s = 0; s < steps; s++) {
        x += (rand() - 0.5) * W * 0.35;
        y += (rand() - 0.35) * H * 0.3;
        ctx.quadraticCurveTo(x + (rand() - 0.5) * 60, y + (rand() - 0.5) * 60, x, y);
      }
      ctx.strokeStyle = base[2] + '55';
      ctx.lineWidth = 1 + rand() * 3.5;
      ctx.stroke();
    }
  } else if (style === 'wood') {
    for (let i = 0; i < 7; i++) {
      const y = (i / 7) * H;
      ctx.fillStyle = i % 2 ? base[1] : base[0];
      ctx.globalAlpha = 0.55;
      ctx.fillRect(0, y, W, H / 7 + 1);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = base[2] + '66';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    for (let i = 0; i < 30; i++) {
      ctx.strokeStyle = base[2] + '22';
      ctx.lineWidth = 1;
      const y = rand() * H;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(W * 0.3, y + (rand() - 0.5) * 16, W * 0.7, y + (rand() - 0.5) * 16, W, y);
      ctx.stroke();
    }
  } else if (style === 'beach') {
    ctx.fillStyle = '#8ec5e8';
    ctx.fillRect(0, 0, W, horizon);
    const sg = ctx.createLinearGradient(0, horizon, 0, H);
    sg.addColorStop(0, '#f6e7c8');
    sg.addColorStop(1, '#d9bd8d');
    ctx.fillStyle = sg;
    ctx.fillRect(0, horizon, W, H - horizon);
    ctx.fillStyle = '#ffffff88';
    ctx.beginPath();
    ctx.arc(W * (0.2 + rand() * 0.6), horizon * 0.35, H * 0.08, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'waves') {
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      const y = H * (0.55 + i * 0.07);
      ctx.moveTo(0, y);
      for (let x = 0; x <= W; x += 32) ctx.lineTo(x, y + Math.sin(x / (60 + i * 10) + rand() * 6) * 14);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? base[1] + '66' : '#ffffff33';
      ctx.fill();
    }
  } else if (style === 'tiles') {
    const n = 6;
    const tw = W / n;
    const th = H / n;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        ctx.fillStyle = (i + j) % 2 ? base[0] : base[1];
        ctx.fillRect(i * tw + 3, j * th + 3, tw - 6, th - 6);
      }
    }
  } else if (style === 'sunset') {
    const sg = ctx.createLinearGradient(0, 0, 0, H);
    sg.addColorStop(0, '#8a4a7a');
    sg.addColorStop(0.45, '#ff9a6b');
    sg.addColorStop(1, '#ffd9a0');
    ctx.fillStyle = sg;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff3d0cc';
    ctx.beginPath();
    ctx.arc(W * (0.25 + rand() * 0.5), H * 0.42, H * 0.13, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'bokeh') {
    for (let i = 0; i < 22; i++) {
      const r = H * (0.04 + rand() * 0.12);
      ctx.beginPath();
      ctx.arc(rand() * W, rand() * H, r, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 ? base[2] + '33' : '#ffffff2e';
      ctx.fill();
    }
  } else if (style === 'pastel') {
    for (let i = 0; i < 5; i++) {
      const cx = rand() * W;
      const cy = rand() * H;
      const r = H * (0.25 + rand() * 0.35);
      const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      rg.addColorStop(0, base[i % 3] + 'cc');
      rg.addColorStop(1, base[i % 3] + '00');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    }
  }

  if (style === 'studio' || style === 'pastel' || sc == null) {
    const fg = ctx.createLinearGradient(0, horizon - 20, 0, H);
    fg.addColorStop(0, base[1]);
    fg.addColorStop(1, base[2]);
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.7;
    ctx.fillRect(0, horizon, W, H - horizon);
    ctx.globalAlpha = 1;
  }

  // soft top light + vignette
  const light = ctx.createRadialGradient(W * 0.35, H * 0.15, 10, W * 0.35, H * 0.15, W * 0.9);
  light.addColorStop(0, 'rgba(255,255,255,0.35)');
  light.addColorStop(0.5, 'rgba(255,255,255,0)');
  light.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
}

export function loadRecentBackgrounds() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveRecentBackgrounds(list) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* storage full: keep the in-memory list only */
  }
}

export function rememberBackground(entry) {
  const list = loadRecentBackgrounds().filter((e) => e.id !== entry.id);
  list.unshift({ id: entry.id, prompt: entry.prompt, seed: entry.seed, dataUrl: entry.dataUrl, createdAt: Date.now() });
  saveRecentBackgrounds(list);
  return list.slice(0, 12);
}

export function dataUrlToBlob(dataUrl) {
  const [head, body] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(head)?.[1] || 'image/png';
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** Generates seeded procedural background candidates (offline stand-in for an AI background service). */
export async function generateScenes(prompt, count = 2) {
  const W = 896;
  const H = 896;
  const out = [];
  for (let i = 0; i < count; i++) {
    const seed = Math.floor(Math.random() * 2 ** 31);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    drawScene(ctx, W, H, prompt, seed);
    const blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86));
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    out.push({ id: 'scene_' + seed.toString(36), prompt, seed, blob, dataUrl });
  }
  return out;
}
