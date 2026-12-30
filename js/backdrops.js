/** AI backgrounds, for Batch and the photo editor: from the connected AI service, or drawn on this device. */
import { dataUrlToBlob, generateScenes, loadRecentBackgrounds, rememberBackground } from './ai.js';
import { generateImages, getService } from './studio/ai-service.js';
import { sdb } from './studio/db.js';
import { blobToCanvas } from './studio/render.js';
import { escapeHtml as esc, svgIcon as icon, uid } from './util.js';

const PROMPTS = {
  Studio: ['studio white', 'pink studio', 'blue studio', 'warm orange studio'],
  Surfaces: ['white marble', 'wooden table', 'concrete', 'kitchen tiles'],
  Outdoors: ['beach sand', 'ocean water', 'sunset', 'forest bokeh'],
  Mood: ['pastel shapes', 'dark luxury bokeh', 'garden leaves', 'night'],
};

/** Four backgrounds for a picture of this size: [{ id, prompt, blob, dataUrl }]. */
export async function makeBackdrops(prompt, w, h) {
  if (!getService()) return generateScenes(prompt, 4);
  const voice = (await sdb.get('brand', 'main').catch(() => null))?.voice;
  const style = voice ? `. Brand style: ${voice}` : '';
  const blobs = await generateImages(`Empty background scene for a product photo, no products, no text, no people: ${prompt}${style}. Leave clear space in the middle.`, w, h, 4);
  return Promise.all(blobs.map(async (blob, i) => {
    const c = await blobToCanvas(blob, 256);
    return { id: uid('scene'), prompt, seed: i, blob, dataUrl: c.toDataURL('image/jpeg', 0.7) };
  }));
}

/** Lists a background under Recent, small enough to be kept there. */
export async function rememberBackdrop(s) {
  const small = s.blob.size < 3e5 ? null : await blobToCanvas(s.blob, 160);
  rememberBackground({ ...s, dataUrl: small ? small.toDataURL('image/jpeg', 0.7) : s.dataUrl });
}

export function recentBackdrop(i) {
  const r = loadRecentBackgrounds()[i];
  return r && { ...r, blob: dataUrlToBlob(r.dataUrl) };
}

/** Buttons: data-act="scenes" with #scenePrompt, data-prompt, data-scene (index) and data-recent (index). */
export function backdropsPanel({ prompt, scenes, busy = false }) {
  const recent = loadRecentBackgrounds();
  const title = (t) => `<div class="panel-title" style="margin-top:14px">${t}</div>`;
  return `<div class="field"><textarea class="input" id="scenePrompt" rows="2" placeholder="Describe a background: “white marble”, “sunset”…" aria-label="Describe a background">${esc(prompt)}</textarea></div>
      <button class="btn primary block" data-act="scenes" ${busy ? 'disabled' : ''}>${busy ? '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Creating backgrounds…' : `${icon('sparkles', 15)} Generate 4 backgrounds`}</button>
      <p class="hint">${getService() ? 'Uses your connected AI service.' : 'Drawn on this device from keywords, so results are simple. For photo-real scenes, connect a service in the photo editor under More, AI studio.'}</p>
      ${scenes.length ? `<div class="ai-candidates">${scenes.map((c, i) => `<button class="ai-candidate" data-scene="${i}"><img src="${c.dataUrl}" alt="Background ${i + 1}"></button>`).join('')}</div>` : ''}
      ${Object.entries(PROMPTS).map(([n, list]) => `${title(n)}<div class="chips">${list.map((p) => `<button class="btn chip" data-prompt="${p}" ${busy ? 'disabled' : ''}>${p}</button>`).join('')}</div>`).join('')}
      ${recent.length ? `${title('Recent')}<div class="recent-row">${recent.map((r, i) => `<button class="recent-item" data-recent="${i}"><img src="${r.dataUrl}" alt="${esc(r.prompt || 'Recent background')}"></button>`).join('')}</div>` : ''}`;
}
