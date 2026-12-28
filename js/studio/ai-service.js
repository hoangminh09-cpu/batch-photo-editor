/**
 * Optional connection to an image service with an OpenAI-style API
 * (POST /images/generations and /images/edits). Off until the user adds a key.
 * Only the image and prompt of a request the user starts are sent.
 */
const KEY = 're-photoroom.aiService';
export const DEFAULTS = { url: 'https://api.openai.com/v1', model: 'gpt-image-2.6-flare', key: '' };

export function getService() {
  for (const storage of [sessionStorage, localStorage]) {
    try {
      const v = JSON.parse(storage.getItem(KEY));
      if (v?.key) return v;
    } catch {
      /* not configured */
    }
  }
  return null;
}

/** Without `remember`, the key is forgotten when the tab closes. */
export function setService(config, remember) {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
  if (config) (remember ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(config));
}

export function checkUrl(url) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('The address must start with https://');
  return u.href.replace(/\/+$/, '');
}

const sizeFor = (w, h) => (w / h > 1.2 ? '1536x1024' : w / h < 0.83 ? '1024x1536' : '1024x1024');

async function request(path, body, json) {
  const s = getService();
  if (!s) throw new Error('Connect an AI service first');
  let res;
  try {
    res = await fetch(`${s.url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.key}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify({ ...body, model: s.model }) : body,
    });
  } catch {
    throw new Error('Could not reach the AI service. Check the address, your connection, and that it allows requests from websites.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`AI service: ${String(data?.error?.message || `error ${res.status}`).slice(0, 240)}`);
  const out = [];
  for (const item of data?.data || []) {
    if (item.b64_json) out.push(await (await fetch(`data:image/png;base64,${item.b64_json}`)).blob());
    else if (item.url) out.push(await (await fetch(item.url)).blob());
  }
  if (!out.length) throw new Error('The AI service returned no image');
  return out;
}

export const generateImages = (prompt, w, h, n = 1) => request('/images/generations', { prompt, n, size: sizeFor(w, h) }, true);

export function editImage(blob, prompt, w, h) {
  const form = new FormData();
  form.append('model', getService()?.model || '');
  form.append('prompt', prompt);
  form.append('size', sizeFor(w, h));
  form.append('image', blob, 'image.png');
  return request('/images/edits', form, false);
}
