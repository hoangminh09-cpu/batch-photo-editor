/** The export window, for a batch and for one design. Each page brings its own dialogs and draws the pictures. */
import { canShare, haptic, isIOS, isTouch, keepAwake, native, saveFiles, shareFiles } from './platform.js';
import { clamp, escapeHtml, svgIcon } from './util.js';

const phone = !!native || isTouch;
/**
 * On iPhone, a download inside a Home Screen app opens a page with no way back.
 * The share sheet already offers Save Images and Save to Files.
 */
const onlyShare = isIOS && !native;
const options = (list, chosen) => list.map(([v, label]) => `<option value="${v}" ${v === chosen ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');

/**
 * dialogs: { open(title, body, { foot, onClose, firm, mayClose }), close() }, see openModal() in studio/ui.js.
 * make({ name, format, scale, quality, pack, target }, onProgress(percent, text), cancelled) resolves to { files, name, failed, size }.
 * many: several photos. They go into one ZIP file, or on phones also out as separate photos.
 * targets, target: which photos can be chosen, as [value, label]. note(target): what to know about them; watch(update) reports changes and returns a function that stops it.
 * auto: the format that Auto stands for, if it is known. copy(scale): resolves to a PNG for the clipboard.
 */
export function openExport({ dialogs, toast, make, name, many = false, sizes, targets, target, note, watch, auto, copy }) {
  const share = phone && canShare([{ blob: new Blob(['x'], { type: 'image/png' }), name: 'a.png' }]);
  const formats = [
    ['auto', `Auto (${auto ? auto.toUpperCase() : 'PNG or JPG'})`],
    ['png', 'PNG (keeps transparency)'],
    ['jpg', 'JPG (transparent areas turn white)'],
    ['webp', 'WebP (smallest file)'],
  ];
  const clip = !!copy && !!navigator.clipboard?.write && !!window.ClipboardItem;
  const foot = many
    ? `<button class="btn ghost" data-close id="exCancel">Cancel</button><button class="btn primary" data-ex="${phone ? 'ready' : 'save'}" id="exStart">${svgIcon('download', 15)} ${phone ? 'Export' : 'Export ZIP'}</button>`
    : `${clip ? '<button class="btn" data-ex="copy">Copy</button>' : ''}${share ? `<button class="btn ${onlyShare ? 'primary' : ''}" data-ex="share">${onlyShare ? 'Share or save' : 'Share'}</button>` : ''}${share && onlyShare ? '' : '<button class="btn primary" data-ex="save" id="exStart">Save</button>'}`;
  let running = false;
  let cancelled = false;
  let gone = false; // closed by something else, such as the batch being deleted in another tab
  let unwatch = null;
  const close = () => gone || dialogs.close();
  const el = dialogs.open('Export', `
    <div class="field"><label for="exName">${many && !phone ? 'ZIP name' : 'Name'}</label><input class="input" id="exName" type="text" maxlength="80" value="${escapeHtml(name)}" autocomplete="off" spellcheck="false"></div>
    ${many && phone ? `<div class="field"><label for="exPack">Export as</label><select class="input" id="exPack">${options([['images', 'Separate photos'], ['zip', 'One ZIP file']], 'images')}</select></div>` : ''}
    <div class="grid-2">
      <div class="field"><label for="exFormat">Format</label><select class="input" id="exFormat">${options(formats, 'auto')}</select></div>
      <div class="field"><label for="exUpscale">Size</label><select class="input" id="exUpscale">${options(sizes, 1)}</select></div>
    </div>
    <div class="field" id="exQualityRow"><label for="exQuality">Quality <span id="exQv">92</span></label><input type="range" id="exQuality" min="40" max="100" value="92"></div>
    ${many ? `<div class="field"><label for="exTarget">Photos</label><select class="input" id="exTarget">${options(targets, target)}</select></div>
    <p class="hint" style="margin-top:2px">Larger sizes go up to 4096 px and add no detail. Keep the app open while it works.</p>
    <p class="hint export-note" id="exNote" role="status"></p>` : ''}
    <div class="progress-wrap hidden" id="exProgress">
      ${many ? '<div class="progress-track"><div class="progress-fill" id="exFill"></div></div>' : ''}
      <div class="progress-text"><span class="${many ? 'pt-name' : ''}" id="exStep" role="status"></span>${many ? '<span id="exPct">0%</span>' : ''}</div>
    </div>`, {
    foot,
    onClose: () => {
      gone = true;
      cancelled = running;
      unwatch?.();
    },
    firm: () => running,
    mayClose: () => {
      if (!running) return true;
      cancelled = true;
      buttons().forEach((b) => (b.disabled = true));
      say('Cancelling…');
      return false;
    },
  });
  const q = (id) => el.querySelector(`#${id}`);
  const buttons = () => el.querySelectorAll('.modal-head button, .modal-foot button');
  const say = (text, percent) => {
    q('exProgress').classList.remove('hidden');
    q('exStep').textContent = text;
    if (!many || percent === undefined) return;
    const p = clamp(percent, 0, 100);
    q('exFill').style.scale = `${p.toFixed(1)}% 1`;
    q('exPct').textContent = `${Math.round(p)}%`;
  };

  const sync = () => {
    const format = q('exFormat').value;
    q('exQualityRow').classList.toggle('hidden', (format === 'auto' ? auto : format) === 'png');
    q('exQv').textContent = q('exQuality').value;
    if (!many) return;
    const text = note(q('exTarget').value);
    if (q('exNote').textContent !== text) q('exNote').textContent = text;
  };
  el.querySelector('.modal-body').addEventListener('input', sync);
  unwatch = watch?.(sync);
  sync();

  const setRunning = (on) => {
    running = on;
    el.querySelectorAll('[data-ex], input, select').forEach((x) => (x.disabled = on));
    if (many) q('exCancel').textContent = on ? 'Cancel export' : 'Cancel';
  };

  async function run(how) {
    if (running) return;
    cancelled = false;
    const opts = { name: q('exName').value.trim(), format: q('exFormat').value, scale: +q('exUpscale').value, quality: +q('exQuality').value, pack: q('exPack')?.value || 'zip', target: q('exTarget')?.value };
    setRunning(true);
    say(many ? 'Starting…' : 'Rendering…', 0);
    const allowSleep = await keepAwake();
    try {
      if (how === 'copy') {
        // Safari needs the promise inside the item, created during the tap.
        await copying;
        setRunning(false);
        close();
        toast('Copied to the clipboard', 'success');
        haptic();
        return;
      }
      const res = await make(opts, say, () => cancelled);
      if (cancelled) throw Object.assign(new Error('Export cancelled'), { name: 'CancelError' });
      if (how === 'share') {
        let shared;
        try {
          shared = await shareFiles(res.files, res.name);
        } catch (e) {
          if (e?.name !== 'NotAllowedError') throw e;
          how = 'ready'; // the tap was too long ago
        }
        if (shared === false) {
          setRunning(false);
          say('Not shared');
          return;
        }
      }
      const where = how === 'save' && (await saveFiles(res.files, res.name));
      setRunning(false);
      close();
      if (how === 'ready') openReady(dialogs, res);
      else if (how === 'save') toast(many ? `Exported ${res.count} photo${res.count === 1 ? '' : 's'} → ${res.files[0].name}` : `Saved ${res.size.join(' × ')} px to ${where}`, 'success', 5000);
      haptic();
      if (res.failed > 0) toast(`${res.failed} photo${res.failed === 1 ? '' : 's'} could not be rendered and were skipped.`, 'warning', 5200);
    } catch (e) {
      setRunning(false);
      if (e?.name === 'CancelError') {
        close();
        toast('Export cancelled', 'info', 2200);
        return;
      }
      console.warn('Export failed', e);
      buttons().forEach((b) => (b.disabled = false));
      say(`Export failed: ${e?.message || e}`, 0);
      if (many) toast(`Export failed: ${e?.message || e}`, 'danger', 5000);
    } finally {
      allowSleep();
    }
  }
  let copying = null;
  el.addEventListener('click', (e) => {
    const how = e.target.closest('[data-ex]')?.dataset.ex;
    if (!how || running) return;
    if (how === 'copy') {
      copying = navigator.clipboard.write([new ClipboardItem({ 'image/png': copy(+q('exUpscale').value) })]);
      copying.catch(() => {}); // run() reports it
    }
    run(how);
  });
}

/**
 * Phones have no "downloads bar", so the finished files are offered explicitly.
 * Browsers also only allow sharing right after a tap, not after a long render.
 */
function openReady(dialogs, res) {
  const what = res.files.length === 1 ? res.files[0].name : `${res.files.length} photos`;
  const share = canShare(res.files);
  const save = !share || !onlyShare;
  const el = dialogs.open(`Ready: ${what}`, `
    ${share ? `<button class="btn primary block" id="rdShare">${svgIcon('upload', 18)} Share${isIOS ? ' or save' : ''}</button>` : ''}
    ${save ? `<button class="btn block" id="rdSave" style="margin-top:10px">${svgIcon('download', 18)} Save to ${native ? 'device' : 'downloads'}</button>` : ''}
    <p class="hint" id="rdStatus" role="status"></p>`, { foot: '<button class="btn ghost" id="rdDone">Done</button>', firm: () => true });
  const q = (id) => el.querySelector(`#${id}`);
  const run = (job) => async () => {
    const buttons = el.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    q('rdStatus').textContent = 'Preparing files…';
    try {
      q('rdStatus').textContent = (await job()) || '';
    } catch (e) {
      console.warn('Saving the export failed', e);
      q('rdStatus').textContent = `That did not work: ${e?.message || e}`;
    }
    buttons.forEach((b) => (b.disabled = false));
  };
  if (share) q('rdShare').onclick = run(async () => ((await shareFiles(res.files, res.name)) ? 'Shared.' : ''));
  if (save) q('rdSave').onclick = run(async () => `Saved to ${await saveFiles(res.files, res.name)}`);
  q('rdDone').onclick = () => dialogs.close();
}
