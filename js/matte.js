/**
 * Finds the subject of a photo with an on-device model: asks once before the
 * large download, runs one photo at a time, and falls back to a small model on
 * devices that cannot hold the large one.
 */
import { bend } from './glass.js';
import { MODELS, RUNTIME } from './matte-models.js';
import { isNative } from './platform.js';
import { leave } from './util.js';

const CHOICE = 're-photoroom.cutoutModel';
const RUNNING = 're-photoroom.cutoutRunning';
const IDLE_MS = 20000;
const megabytes = (name) => Math.round([...RUNTIME, ...MODELS[name].parts].reduce((n, p) => n + p.size, 0) / 1e6);

/** The error of a photo that needs a model while the user does not want one yet. */
export const NEEDS_MODEL = 'The cut-out needs a model. Try again when you are ready to download one.';

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k, v) => {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    /* private mode: ask again next time */
  }
};

/*
 * Phones close a page that uses too much memory without telling it. A mark that
 * is still there at the next start means the large model did not fit.
 */
let ranOut = read(RUNNING) === 'best';
if (ranOut) write(CHOICE, 'small');
write(RUNNING, null);
let working = null;
const mark = () => write(RUNNING, document.visibilityState === 'visible' ? working : null);
document.addEventListener('visibilitychange', mark);
window.addEventListener('pagehide', () => write(RUNNING, null));

let choice = MODELS[read(CHOICE)] ? read(CHOICE) : isNative ? 'best' : null;
let asking = null;
/** Download sizes to mention before the first cut-out; null once a model is chosen or in the apps, which include them. */
export const firstDownload = () => (choice ? null : [megabytes('small'), megabytes('best')]);

function ask() {
  asking ||= new Promise((done) => {
    const el = document.createElement('dialog');
    el.className = 'modal matte-ask';
    let picked = false;
    el.innerHTML = `<div class="modal-head"><h2>Choose a cut-out quality</h2></div>
      <div class="modal-body">
        <p>${ranOut ? 'Last time, this device ran out of memory with the best model, so the small one is in use.' : 'This photo needs a model that finds the subject.'} It downloads once, then runs on this device. Your photos are not uploaded.</p>
        <button class="btn primary block" data-m="best">Best: ${megabytes('best')} MB download</button>
        <button class="btn block" data-m="small">Basic: ${megabytes('small')} MB, rougher results</button>
        <p class="hint">On mobile data, you may want to wait for Wi-Fi before choosing Best.</p>
        <button class="btn ghost block" data-m="">Not now</button>
      </div>`;
    document.body.append(el);
    el.addEventListener('click', (e) => {
      const m = e.target.closest('[data-m]')?.dataset.m;
      if (m === undefined) return;
      if (!m) return el.close();
      picked = true;
      choice = m;
      write(CHOICE, m);
      ranOut = false;
      el.close();
    });
    el.addEventListener('close', () => {
      leave(el);
      asking = null;
      done(picked);
    });
    el.showModal();
    bend(el);
  });
  return asking;
}

/** Lets the user pick again when the small model is in use. Resolves to false if they back out. */
export const reviewChoice = async () => choice === 'best' || ask();

/* ---------------------------------------------------------------- progress */
let pill = null;
function showProgress(pct) {
  if (pct === null) {
    pill?.remove();
    pill = null;
    return;
  }
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'matte-progress';
    pill.setAttribute('role', 'status');
    pill.innerHTML = '<span></span><div class="progress-track"><div class="progress-fill"></div></div>';
    document.body.append(pill);
  }
  pill.firstChild.textContent = pct < 100 ? `Preparing the cut-out model: ${pct}%` : 'Starting the cut-out model';
  pill.querySelector('.progress-fill').style.scale = `${pct}% 1`;
}

/* ------------------------------------------------------------------ worker */
let worker = null;
let loaded = null;
let idle = 0;

function stop() {
  worker?.terminate();
  worker = loaded = null;
}

/** Gives the model's memory back now, unless it is in use. */
export const releaseModel = () => working || stop();

const request = (message, transfer = []) =>
  new Promise((ok, fail) => {
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) showProgress(data.progress);
      else if (data.error) fail(new Error(data.error));
      else ok(data);
    };
    worker.onerror = (e) => fail(new Error(e.message || 'WORKER'));
    worker.postMessage(message, transfer);
  });

async function detect(draw, asked) {
  if (!choice && !asked.declined) asked.declined = !(await ask());
  if (!choice) throw Object.assign(new Error(NEEDS_MODEL), { declined: true }); // ui.js shows it as a hint, not as a failure
  clearTimeout(idle);
  const name = choice;
  const { side } = MODELS[name];
  working = name;
  mark();
  try {
    if (loaded !== name) {
      stop();
      worker = new Worker(new URL('./matte-worker.js', import.meta.url), { type: 'module' });
      await request({ start: name });
      loaded = name;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    draw(ctx, side);
    const { data } = ctx.getImageData(0, 0, side, side);
    canvas.width = 0;
    const { alpha } = await request({ rgba: data }, [data.buffer]);
    return { alpha, side, model: name };
  } catch (e) {
    stop();
    if (e.message === 'DOWNLOAD') throw new Error('The cut-out model could not be downloaded. Check your connection, then try again.');
    if (name === 'small') throw new Error('The cut-out model could not run in this browser.');
    console.info('Large cut-out model failed, using the small one:', e.message);
    choice = 'small'; // for this visit only
    return detect(draw, asked);
  } finally {
    working = null;
    mark();
    showProgress(null);
    clearTimeout(idle);
    idle = setTimeout(stop, IDLE_MS);
  }
}

let queue = Promise.resolve();
function inTurn(work) {
  const job = queue.then(work);
  queue = job.catch(() => {});
  return job;
}

/**
 * draw(ctx, side) paints the photo stretched to a square. Resolves to { alpha, side, model }.
 * asked: { declined } is shared by photos for which the user should be asked for a model only once.
 */
export const findSubject = (draw, asked = {}) => inTurn(() => detect(draw, asked));

/** Runs other heavy work while no cut-out model is in memory: phones cannot hold both. */
export const withoutModel = (work) => inTurn(() => (stop(), work()));
