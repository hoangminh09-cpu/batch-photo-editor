/**
 * Drives the home screen and photo editor in installed Chrome. Usage: npm run test:studio [scenario...]
 * SHOTS_DIR=folder saves screenshots.
 */
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';
import { topEdge } from './top-edge.js';

const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let aiCalls = [];
let offline = false;
const server = createServer(async (req, res) => {
  if (offline) return req.socket.destroy();
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname.startsWith('/v1/')) {
    // Stand-in for an AI service: records the request and answers with an app icon.
    const chunks = [];
    for await (const c of req) chunks.push(c);
    aiCalls.push({ path: pathname, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('latin1') });
    const b64 = (await readFile('icons/icon-192.png')).toString('base64');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: b64 }] }));
    return;
  }
  try {
    const file = join(resolve('.'), pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome' });
/** In the page: whether the menu is open and has stopped moving. */
const menuStill = () => document.querySelector('.menu')?.getAnimations().length === 0;
const check = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

async function open(options = { viewport: { width: 1366, height: 820 } }) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.addInitScript(() => localStorage['re-photoroom.cutoutModel'] ??= 'small');
  page.setDefaultTimeout(20000);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/willReadFrequently/.test(m.text()) && page.errors.push(m.text()));
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready]');
  page.shot = async (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });
  page.idle = async () => {
    await page.waitForFunction(() => document.querySelector('#busy').classList.contains('hidden'));
    await page.waitForTimeout(120);
  };
  page.fits = async (where) => check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${where}: wider than the screen`);
  /** Starts a tool with a generated photo: demo product n, or a drawn test picture. */
  page.begin = async (tool, n = 0) => {
    await page.evaluate(async ([t, i]) => {
      const { makeDemoFiles } = await import('/scripts/test-photos.js');
      window.done = window.__studio.start(t, [(await makeDemoFiles(12))[i]]);
      if (t !== 'retouch') await window.done;
    }, [tool, n]);
    await page.idle();
  };
  page.layer = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__studio.E.selected())));
  page.doc = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__studio.ed.doc)));
  /** Mean difference between the canvas before and after an action. */
  page.changes = async (name, action, min = 0.05) => {
    const grab = () => page.evaluate(async () => {
      await window.__studio.E.refresh();
      const c = document.querySelector('#view');
      const s = document.createElement('canvas');
      s.width = s.height = 200;
      s.getContext('2d').drawImage(c, 0, 0, 200, 200);
      return [...s.getContext('2d').getImageData(0, 0, 200, 200).data];
    });
    const a = await grab();
    await action();
    await page.idle();
    const b = await grab();
    let d = 0;
    for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
    d /= a.length;
    check(d >= min, `${name} did not change the picture (${d.toFixed(3)})`);
    return d;
  };
  page.slide = (path, v) => page.locator(`[data-p="${path}"]`).evaluate((el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);
  /** Opens a panel, through More if it is there. */
  page.tab = async (id) => {
    if (await page.locator(`#rail [data-tab="${id}"]`).count()) return page.click(`#rail [data-tab="${id}"]`);
    await page.click('#rail [data-tab="more"]');
    return page.click(`[data-goto="${id}"]`);
  };
  page.openGroup = async (g) => {
    const d = page.locator(`[data-group="${g}"]`);
    if (!(await d.evaluate((x) => x.open))) await d.locator('summary').click();
  };
  return page;
}

/** For the rubber band scenarios: sends touches, and pulls things past their end. */
async function pulling(page) {
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => { for (const t of ['touchstart', 'touchmove', 'touchend']) document.addEventListener(t, () => { window.touches = (window.touches || 0) + 1; }, { capture: true, passive: true }); });
  /** Sends a touch and waits until the page has had it, as a finger is never faster than the screen. */
  const touch = async (type, ...points) => {
    const had = await page.evaluate(() => window.touches || 0);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await page.waitForFunction((n) => (window.touches || 0) > n, had, { timeout: 1500 }).catch(() => {});
  };
  const band = (p) => {
    const over = Math.max(0, Math.abs(p) - 12);
    return (Math.sign(p) * 64 * over) / (over + 150);
  };
  /** Where the content of a list, or a picture, is now. */
  const at = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top]; }, sel);
  /** Every position on the way back, until it is still. */
  const settle = (sel) => page.evaluate((s) => new Promise((done) => {
    const el = document.querySelector(s);
    const all = [];
    let same = 0;
    requestAnimationFrame(function step() {
      const r = el.getBoundingClientRect();
      const last = all.at(-1);
      all.push([r.left, r.top]);
      same = last && last[0] === r.left && last[1] === r.top ? same + 1 : 0;
      if (same > 12) done(all);
      else requestAnimationFrame(step);
    });
  }), sel);
  /** Pulls something past its end and lets go: it must follow the formula, then return without a jump or overshoot. */
  const pull = async (name, sel, [x, y], [dx, dy], { slop = 0, fingers = 1 } = {}) => {
    const axis = dx ? 0 : 1;
    const points = (p) => Array.from({ length: fingers }, (_, i) => [x + dx * p + i * 60, y + dy * p]);
    const home = (await at(sel))[axis];
    await touch('touchStart', ...points(0));
    const steps = 20;
    let low = 0;
    let high = 0;
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', ...points(i / steps));
      const moved = (await at(sel))[axis] - home;
      // Up to `slop` steps go to telling a pull from a tap and finding its direction.
      [low, high] = [i, i - slop].map((n) => band((n / steps) * (dx || dy)));
      check(Math.min(Math.abs(moved - low), Math.abs(moved - high)) < 1.5 || (Math.abs(moved) <= Math.abs(low) + 1 && Math.abs(moved) >= Math.abs(high) - 1), `${name}: moved ${moved.toFixed(1)} px at step ${i}, not ${low.toFixed(1)}`);
    }
    const far = (await at(sel))[axis] - home;
    check(Math.abs(far) > 25 && Math.abs(far) < 64, `${name}: pulled only ${far} px`);
    const [path] = await Promise.all([settle(sel), touch('touchEnd')]);
    const back = path.map((p) => (p[axis] - home) * Math.sign(far));
    check(Math.abs(back.at(-1)) < 0.01, `${name}: stayed ${back.at(-1)} px off`);
    check(back.every((v, i) => v > -0.01 && (!i || v <= back[i - 1] + 0.01)), `${name}: did not go straight back: ${back.map((v) => v.toFixed(1))}`);
    return far;
  };
  const scroll = (sel, where) => page.evaluate(([s, w]) => { const e = document.querySelector(s); e.scrollTo(w, w); }, [sel, where]);
  return { cdp, touch, band, at, settle, pull, scroll };
}

/** For the press scenarios: holds down every button on screen, and checks that each shrinks to 97%, or swells to 105% on glass. */
function pressing(page) {
  const seen = new Set();
  const all = async (where, want = 0.97) => {
    const [names, wrong] = await page.evaluate(async (size) => {
      // Only one thing can really be held at a time, so the class .held stands in for :active.
      const add = (rules) => {
        for (const r of rules) {
          if (r.selectorText?.includes(':active') && !r.selectorText.includes('.held')) r.selectorText += `, ${r.selectorText.replaceAll(':active', '.held')}`;
          if (r.cssRules) add(r.cssRules);
        }
      };
      for (const sheet of document.styleSheets) add(sheet.cssRules);
      const shown = [...document.querySelectorAll('button:not(:disabled), .btn:not(:disabled), summary')].filter((b) => b.checkVisibility({ visibilityProperty: true }) && !b.matches('.card-open'));
      const hold = async (on) => {
        shown.forEach((b) => b.classList.toggle('held', on));
        shown.forEach((el) => getComputedStyle(el).scale); // reading a style starts its transition
        await Promise.allSettled(shown.flatMap((el) => el.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)));
      };
      await hold(true);
      const name = (b) => b.className.replace(/\b(active|hot|held)\b/g, '').trim() || b.id || `${b.parentElement.className} ${b.localName}`;
      const bad = shown.filter((b, i) => {
        const st = getComputedStyle(shown[i]);
        const onGlass = b.matches(':is(.glass-bar, .glass-rail, .bar-glass, .insp-tabs, .selection-bar, .stage-tools) *, .bar-glass');
        return Math.abs((+st.scale || 1) - (size < 1 && onGlass ? 1.05 : size)) > 0.001 || (size < 1 && !/scale/.test(st.transitionProperty));
      });
      const res = [shown.map(name), bad.map(name)];
      await hold(false);
      return res;
    }, want);
    names.forEach((n) => seen.add(n));
    check(names.length && !wrong.length, `${where}: ${wrong.length} of ${names.length} buttons do not press: ${[...new Set(wrong)]}`);
  };
  return { all, seen };
}

/** The list of tools that grows out of the app's name on the home screen. */
async function toolsPanel(page, where) {
  const button = page.locator('#btnTools');
  const menu = page.locator('.menu');
  const still = () => page.waitForFunction(menuStill);
  const gone = () => page.waitForFunction(() => !document.querySelector('.menu'));
  await button.click();
  await still();
  await page.shot(`tools-panel-${where.replaceAll(' ', '-')}`);
  const [from, box] = [await button.boundingBox(), await menu.boundingBox()];
  const screen = page.viewportSize();
  check(box.x >= 0 && box.y >= 0 && box.x + box.width <= screen.width && box.y + box.height <= screen.height, `${where}: the tools panel leaves the screen: ${JSON.stringify(box)}`);
  check(box.width >= 180 && box.width <= 222 && (screen.width < 375 || screen.width > 480 || box.width < screen.width / 2), `${where}: the tools panel should be almost half a phone wide: ${box.width}`);
  check(await page.locator('.menu-item span').evaluateAll((els) => els.every((el) => el.getClientRects().length === 1 && el.offsetHeight < 30)), `${where}: a name takes two lines`);
  check(Math.abs(box.x - from.x) < 2, `${where}: the tools panel should sit at its button: ${box.x}, ${from.x}`);
  const items = page.locator('.menu-item');
  check(await items.count() === 13, `${where}: expected Batch edit and 12 tools`);
  const cut = await items.locator('span').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > el.closest('.menu').getBoundingClientRect().right - 4).map((el) => el.textContent));
  check(!cut.length, `${where}: names cut off: ${cut}`);
  await items.last().scrollIntoViewIfNeeded();
  check(await items.last().evaluate((el) => el.getBoundingClientRect().bottom <= el.closest('.menu').getBoundingClientRect().bottom), `${where}: the last tool cannot be reached`);
  check(await button.getAttribute('aria-expanded') === 'true', `${where}: the button should say that it is open`);
  await page.mouse.click(screen.width - 20, screen.height - 20);
  await gone();
  // The button closes it too, and so does Back.
  await button.click();
  await still();
  await button.click();
  await gone();
  await button.click();
  check(await page.evaluate(() => window.__studio.goBack()), `${where}: Back should close the tools panel`);
  await gone();
  // With the keyboard it starts at the first tool, and Escape returns to the button.
  await button.press('Enter');
  await still();
  check(await page.evaluate(() => document.activeElement.textContent) === 'Batch edit', `${where}: the keyboard should go to the first item`);
  await page.keyboard.press('Escape');
  await gone();
  check(await page.evaluate(() => document.activeElement.id) === 'btnTools', `${where}: the keyboard should return to the button`);
  await button.click();
  await still();
  await Promise.all([page.waitForEvent('filechooser'), items.filter({ hasText: 'Cut-out' }).click()]);
  await gone();
}

/** For the scenarios with the photo editor on top of Batch. */
async function batchOf(page, count, looks = []) {
  await page.goto(`${base}/batch.html`);
  await page.waitForFunction(() => window.__rePhotoroom?.store.project);
  await page.evaluate(async ([count, looks]) => {
    const { store } = window.__rePhotoroom;
    const files = await (await import('/scripts/test-photos.js')).makeDemoFiles(Math.min(12, count));
    await store.addFiles(Array.from({ length: count }, (_, i) => files[i % 12]));
    while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
    looks.forEach((look, i) => Object.assign(store.allItemsInOrder()[i].doc, look));
    await store.flush();
  }, [count, looks]);
  const frame = () => page.frames().find((f) => f.parentFrame());
  /** Opens a photo in place; resolves to the frame of the editor. */
  page.openIn = async (n = 0) => {
    await page.locator('.tile-menu-btn').nth(n).click();
    await page.click('.menu-item:has-text("Edit in photo editor")');
    await page.waitForSelector('.editor-frame.ready');
    await page.waitForFunction(() => document.querySelector('#busy').classList.contains('hidden'));
    return frame();
  };
  page.closeIn = async () => {
    await frame().evaluate(() => { window.__studio.backToBatch(); });
    await page.waitForFunction(() => !document.querySelector('.editor-frame') && !document.querySelector('#app').inert);
  };
  page.stepIn = async (id) => {
    await frame().click(id);
    await frame().waitForFunction(() => document.querySelector('#busy').classList.contains('hidden'));
    await page.waitForTimeout(150);
  };
  /** How many percent of the pixels differ between photo n in Batch and the design in the editor, saved first. */
  page.differ = (n = 0) => page.evaluate(async (n) => {
    const { store } = window.__rePhotoroom;
    const { renderItem } = await import('./js/render-item.js');
    const inner = document.querySelector('.editor-frame').contentWindow;
    await inner.__studio.E.flush();
    const a = await renderItem(store.allItemsInOrder()[n], store.getBlob);
    const b = await inner.eval(`import('./js/studio/render.js').then((r) => r.renderDoc(window.__studio.ed.doc))`);
    const [w, h] = [240, Math.round((240 * a.height) / a.width)];
    const [p, q] = [a, b].map((c) => {
      const s = document.createElement('canvas');
      Object.assign(s, { width: w, height: h });
      const x = s.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      x.drawImage(c, 0, 0, w, h);
      return x.getImageData(0, 0, w, h).data;
    });
    let differ = 0;
    for (let i = 0; i < p.length; i += 4) if ([0, 1, 2, 3].some((k) => Math.abs(p[i + k] - q[i + k]) > 12)) differ++;
    return Math.abs(a.width / a.height - b.width / b.height) > 0.01 ? 100 : (100 * differ) / (w * h);
  }, n);
  page.item = (n = 0) => page.evaluate((i) => JSON.parse(JSON.stringify(window.__rePhotoroom.store.allItemsInOrder()[i])), n);
  return frame;
}

const scenarios = {
  /** Every kind of edit on a batch photo looks the same back in Batch, and the same again when it is opened next time. */
  async editsInBatch() {
    const page = await open();
    const grey = { type: 'color', color: [200, 210, 220, 1] };
    // Each case: how the photo looks in Batch before, and what is then done in the photo editor.
    const cases = {
      nothing: [{}, () => {}],
      moved: [{}, ({ l }) => Object.assign(l, { x: l.x + 200, y: l.y - 150, w: l.w * 0.6, h: l.h * 0.6, rot: 25 })],
      stretched: [{ background: grey }, ({ l }) => Object.assign(l, { w: l.w * 0.5, flipV: true, flipH: true })],
      'cropped, with shadow': [{ background: grey }, ({ l, E }) => {
        const c = l.crop;
        l.crop = { x: c.x, y: c.y, w: c.w / 2, h: c.h * 0.7 };
        Object.assign(l, { w: l.w / 2, h: l.h * 0.7, x: l.x - 100 });
      }],
      'effects and background': [{ fx: { match: true } }, ({ l, doc }) => {
        Object.assign(l.fx, { gain: [1.1, 1, 0.8] });
        Object.assign(l.fx.adjust, { warmth: 40, light: true });
        Object.assign(l.fx.outline, { on: true, width: 40 });
        l.opacity = 80;
        doc.bg = { type: 'gradient', from: '#ffcc88', to: '#445566', angle: 30 };
      }],
      template: [{}, async ({ E, model }) => E.setTemplate(model.TEMPLATES.find((t) => t.id === 'badge'))],
      'resized template': [{ background: grey }, async ({ E, model }) => {
        await E.setTemplate(model.TEMPLATES.find((t) => t.id === 'price'));
        await E.resizeTo(1080, 1920, 'fit');
      }],
      'batch layers, one changed': [{ background: grey, layers: [
        { id: 'lyr_a', type: 'text', text: 'Left', font: 'Georgia', size: 0.08, color: '#aa0000', bold: true, align: 'left', x: 0.1, y: 0.1, rot: 0, opacity: 1, lineHeight: 1.15 },
        { id: 'lyr_b', type: 'shape', shape: 'star', fill: '#ffcc00', x: 0.8, y: 0.8, w: 0.3, h: 0.3, rot: 10, opacity: 0.9, points: 5, innerRatio: 0.45 },
      ] }, ({ doc }) => { doc.layers.find((o) => o.id === 'lyr_b').fill = '#00aa66'; }],
      'photo twice': [{ background: grey }, ({ l, doc }) => {
        Object.assign(l, { w: l.w / 2, h: l.h / 2, x: doc.w * 0.3 });
        doc.layers.unshift({ ...structuredClone(l), id: 'lyr_twin', x: doc.w * 0.7, opacity: 40 });
      }],
      'background kept': [{ background: grey }, ({ l, E }) => E.restoreBackground(l)],
      'own background, cut out': [{ background: { type: 'original' } }, ({ l, E }) => E.cutOutOnWhite(l)],
      'own background, smaller': [{ background: { type: 'original' } }, ({ l, doc }) => {
        Object.assign(l, { w: l.w * 0.6, h: l.h * 0.6, rot: 10 });
        l.fx.shadow.type = 'drop';
        doc.bg = { type: 'color', color: '#336699' };
      }],
      'older look': [{ fx: undefined, shadow: { type: 'hard', intensity: 60, blur: 20, dx: 50, dy: 30 }, adjust: { brightness: -20, contrast: 10, saturation: -20 }, background: grey }, ({ l }) => { l.fx.adjust.warmth = 30; }],
      'product only': [{ outputSize: { type: 'subjectBox' }, background: grey }, ({ l }) => Object.assign(l, { w: l.w * 0.8, h: l.h * 0.8 })],
      'photo size': [{ outputSize: { type: 'original' }, background: grey }, ({ l }) => { l.x += 60; }],
      hidden: [{ background: grey }, ({ l }) => { l.hidden = true; }],
    };
    const names = Object.keys(cases);
    const frame = await batchOf(page, names.length, Object.values(cases).map(([look]) => look));
    const before = await page.evaluate(() => JSON.parse(JSON.stringify(window.__rePhotoroom.store.allItemsInOrder())));
    let f = await page.openIn(0);
    const off = [];
    for (const [n, name] of names.entries()) {
      if (n) await page.stepIn('#btnNext');
      const same = await page.differ(n);
      check(same < 1.5, `${name}: looks different when opened (${same.toFixed(1)}%)`);
      await f.evaluate(`(async () => {
        const { E, ed } = window.__studio;
        const model = await import('./js/studio/model.js');
        const l = ed.doc.layers.find((o) => o.id === 'photo');
        await (${cases[name][1]})({ E, l, doc: ed.doc, model });
        await E.refresh();
        E.commit();
      })()`);
      await f.evaluate(() => window.__studio.E.flush());
      const d = await page.differ(n);
      off.push([name, d]);
      await page.shot(`in-batch-${name.replace(/\W+/g, '-')}`);
    }
    console.log(`  after editing, Batch differs: ${off.map(([n, d]) => `${n} ${d.toFixed(1)}%`).join(', ')}`);
    check((await page.item(0)).doc && JSON.stringify((await page.item(0)).doc) === JSON.stringify(before[0].doc), 'a photo that was only looked at changed');
    // Opened again: the same design.
    const again = [];
    for (let n = names.length - 1; n >= 0; n--) {
      const d = await page.differ(n);
      again.push([names[n], d]);
      const doc = await f.evaluate(() => JSON.stringify(window.__studio.ed.doc.layers.map(({ iw, ih, ...l }) => l), (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
      const kept = await page.evaluate(async (n) => {
        const { store } = window.__rePhotoroom;
        const inner = document.querySelector('.editor-frame').contentWindow;
        const item = JSON.stringify(store.allItemsInOrder()[n].doc);
        const { doc } = inner.__studio.ed;
        doc.bg = { ...doc.bg, t: 1 }; // a change that is taken back
        inner.__studio.E.commit();
        await inner.__studio.E.flush();
        inner.__studio.E.undo();
        await inner.__studio.E.flush();
        return item === JSON.stringify(store.allItemsInOrder()[n].doc);
      }, n);
      check(doc && kept, `${names[n]}: taking a change back did not bring the settings back`);
      if (n) await page.stepIn('#btnPrev');
    }
    for (const [name, d] of [...off, ...again]) check(d < 1.5, `${name}: Batch and the photo editor differ by ${d.toFixed(1)}%`);
    await page.closeIn();
    // One undo step for each photo that was changed.
    const undone = await page.evaluate(() => {
      const { store } = window.__rePhotoroom;
      const steps = store.past.length;
      while (store.canUndo() && store.itemCount) {
        if (store.past.at(-1).items && !Object.keys(store.past.at(-1).items).length) break; // before the photos were added
        store.undo();
      }
      return { steps, items: JSON.parse(JSON.stringify(store.allItemsInOrder())) };
    });
    check(undone.steps === names.length, `${names.length - 1} photos were changed, but there are ${undone.steps - 1} undo steps`);
    for (const [i, item] of undone.items.entries()) check(JSON.stringify(item.doc) === JSON.stringify(before[i].doc) && item.sourceBlobId === before[i].sourceBlobId && item.cutoutBlobId === before[i].cutoutBlobId, `${names[i]}: undo did not bring it back`);
    return page;
  },

  /** The photo editor on top of Batch, used by hand: tools, next photo, back, Apply to all, undo. */
  async photoInBatch() {
    const page = await open();
    const frame = await batchOf(page, 4);
    const ids = await page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => i.id));
    // A photo larger than designs keep, so that lost quality shows; and one that is still being cut out meanwhile.
    await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const c = document.createElement('canvas');
      Object.assign(c, { width: 3800, height: 2600 });
      const x = c.getContext('2d');
      x.fillStyle = '#e9e9e9';
      x.fillRect(0, 0, 3800, 2600);
      x.fillStyle = '#1b6e5a';
      x.fillRect(900, 600, 2000, 1400);
      x.fillStyle = '#ffffff';
      for (let i = 0; i < 100; i++) x.fillRect(1000 + i * 18, 700, 9, 1200); // fine stripes
      x.fillStyle = '#d02020';
      x.fillRect(300, 300, 200, 200); // to be painted away
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.97));
      await store.addFiles([new File([blob], 'Large photo.jpg', { type: 'image/jpeg' })]);
      while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
    });
    await page.locator('.tile').nth(1).click();
    await page.waitForSelector('[data-insp="photo-editor"]');
    await page.click('[data-insp="photo-editor"]');
    await page.waitForSelector('.editor-frame.ready');
    let f = frame();
    await f.waitForFunction(() => document.querySelector('#busy').classList.contains('hidden'));
    check(await page.evaluate(() => document.activeElement.matches('.editor-frame')), 'the photo editor should have the keyboard');
    check((await f.innerText('#photoCount')) === '2 / 5' && await f.locator('#btnHome[aria-label="Back to batch"]').count(), 'the photo editor should show which photo of the batch it is');
    await page.waitForTimeout(300);
    await page.shot('in-batch-open');

    // Drag, by mouse.
    const inner = await page.locator('.editor-frame').boundingBox();
    const box = await f.locator('#view').boundingBox();
    const drag = async (from, to) => {
      await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * (from[0] + to[0]) / 2, box.y + box.height * (from[1] + to[1]) / 2, { steps: 4 });
      await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 4 });
      await page.mouse.up();
    };
    check(inner.width === 1366 && inner.height === 820, 'the photo editor should fill the screen');
    await drag([0.5, 0.5], [0.63, 0.41]);
    await f.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
    let item = await page.item(1);
    check(item.doc.photo?.s && Math.abs(item.doc.photo.x - 0.63) < 0.03 && Math.abs(item.doc.photo.y - 0.41) < 0.03, `dragging was not saved: ${JSON.stringify(item.doc.photo)}`);
    check(await page.differ(1) < 1.5, 'the dragged photo looks different in Batch');
    await f.fill('#docName', 'Dragged');
    await f.click('#btnNext'); // while the name is still being typed
    await f.waitForFunction(() => document.querySelector('#photoCount').textContent === '3 / 5' && document.querySelector('#busy').classList.contains('hidden'));
    check((await page.item(1)).name === 'Dragged', 'the new name was not saved');

    // Text behind the photo, and one in front.
    await f.evaluate(async () => {
      const { E, ed } = window.__studio;
      const { textLayer } = await import('./js/studio/model.js');
      E.addLayer(textLayer(ed.doc, { text: 'BEHIND', size: 400, y: 300 }), { below: true });
      E.addLayer(textLayer(ed.doc, { text: 'Front', size: 120, color: '#cc0000', x: 300, y: 1300 }));
    });
    check(await page.differ(2) < 1.5, 'text looks different in Batch');

    // Retouch the large photo: only what was painted may lose detail.
    await page.stepIn('#btnNext');
    await page.stepIn('#btnNext');
    check(await f.locator('#btnNext').isDisabled(), 'there is no photo after the last one');
    const source = await page.item(4);
    const stripes = await page.differ(4);
    await f.click('#rail [data-tab="edit"]');
    await f.click('[data-act="retouch"]');
    await f.waitForSelector('.tool-stage canvas');
    const c = await f.locator('.tool-stage canvas').boundingBox();
    const at = (x, y) => [c.x + (c.width * x) / 3800, c.y + (c.height * y) / 2600];
    await f.locator('#tSize').evaluate((el) => { el.value = 40; });
    await page.mouse.move(...at(400, 340));
    await page.mouse.down();
    await page.mouse.move(...at(400, 460), { steps: 5 });
    await page.mouse.up();
    await f.waitForFunction(() => !document.querySelector('[data-t="undo"]').disabled && document.querySelector('#busy').classList.contains('hidden'));
    await f.click('[data-t="done"]');
    await f.waitForFunction(() => document.querySelector('#tool').classList.contains('hidden') && document.querySelector('#busy').classList.contains('hidden') && document.querySelector('#saveState').textContent === 'Saved');
    const quality = await page.evaluate(async (was) => {
      const { store } = window.__rePhotoroom;
      const item = store.allItemsInOrder()[4];
      const read = async (id) => {
        const img = await createImageBitmap(store.getBlob(id));
        const c = document.createElement('canvas');
        Object.assign(c, { width: img.width, height: img.height });
        const x = c.getContext('2d');
        x.drawImage(img, 0, 0);
        return { w: img.width, h: img.height, red: x.getImageData(400, 400, 1, 1).data[0] - x.getImageData(400, 400, 1, 1).data[1], stripes: x.getImageData(1000, 1200, 400, 1).data };
      };
      const [a, b] = [await read(was.sourceBlobId), await read(item.sourceBlobId)];
      let d = 0;
      for (let i = 0; i < a.stripes.length; i++) d += Math.abs(a.stripes[i] - b.stripes[i]);
      return { size: [b.w, b.h], dims: item.sourceDims, red: [a.red, b.red], blur: d / a.stripes.length, cut: !!item.cutoutBlobId && item.cutoutBlobId !== was.cutoutBlobId };
    }, source);
    check(quality.size.join() === '3800,2600' && quality.dims.width === 3800, `the retouched photo became smaller: ${JSON.stringify(quality)}`);
    check(quality.red[0] > 120 && quality.red[1] < 40 && quality.blur < 4 && quality.cut, `retouching went wrong: ${JSON.stringify(quality)}`);
    const painted = await page.differ(4);
    check(painted < stripes + 1, `the retouched photo looks different in Batch: ${stripes.toFixed(1)}% before, ${painted.toFixed(1)}% after`);

    // Crop with the tool: the photo stays where it is.
    await f.evaluate(() => { const { E } = window.__studio; window.cropping = E.openCrop(E.layerById('photo')); });
    await f.waitForSelector('.tool-stage canvas');
    const cb = await f.locator('.tool-stage canvas').boundingBox();
    await page.shot('in-batch-crop');
    await f.click('[data-t="done"]');
    await f.waitForFunction(() => document.querySelector('#tool').classList.contains('hidden'));
    check(cb.width > 100, 'the crop tool did not open');

    // A template saved here outlives the batch: its images are copied.
    const tpl = await f.evaluate(async () => {
      const { sdb } = await import('./js/studio/db.js');
      const { E, ed, setTab } = window.__studio;
      const { photoLayer } = await import('./js/studio/model.js');
      const p = E.layerById('photo');
      E.addLayer({ ...photoLayer(ed.doc, p.srcId, 100, 70, 'Second', 0.2), x: 200, y: 200 });
      setTab('templates');
      document.querySelector('[data-act="savetemplate"]').click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('#askField').value = 'From a batch';
      document.querySelector('#askOk').click();
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const [t] = await sdb.all('templates');
        if (t) return { ids: t.layers.map((l) => l.srcId), found: await Promise.all(t.layers.map(async (l) => !!(await sdb.getBlob(l.srcId)))) };
      }
      return null;
    });
    check(tpl?.ids.length === 1 && !tpl.ids[0].startsWith('blob_') && tpl.found[0], `the template still needs the batch: ${JSON.stringify(tpl)}`);
    await f.evaluate(() => { window.__studio.E.undo(); });

    // Back: the photo is selected, and Apply to all copies everything but the retouching.
    await page.stepIn('#btnPrev');
    await page.stepIn('#btnPrev');
    await f.click('#btnExport');
    await page.waitForFunction(() => !document.querySelector('.editor-frame'));
    check(await page.evaluate((id) => { const { store } = window.__rePhotoroom; return store.selection.size === 1 && store.selection.has(id); }, ids[2]), 'the photo edited last should be selected');
    await page.waitForTimeout(400);
    await page.shot('in-batch-back');
    await page.click('[data-tab="layers"]');
    check((await page.locator('.layer-item').allInnerTexts()).join().includes('Front'), 'layers of the photo editor should show in Batch');
    await page.click('[data-layer-id] >> nth=0');
    await page.fill('#lyText', 'Changed in Batch');
    await page.locator('#lyText').blur();
    const cropped = await page.evaluate(() => {
      const { store } = window.__rePhotoroom;
      const { doc } = store.firstSelected;
      doc.photo = { ...doc.photo, x: 0.3, y: 0.6, s: 0.5 };
      return store.applyEditsToAll();
    });
    check(cropped === 4, 'Apply to all should reach the other 4 photos');
    const all = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const { layOut } = await import('./js/look.js');
      return store.allItemsInOrder().map((i) => ({ at: layOut(i), text: i.doc.layers.map((l) => l.text).join(), ratio: i.cutoutBox.w / i.cutoutBox.h }));
    });
    for (const { at, text, ratio } of all) {
      const { layer: l } = at;
      check(text === 'BEHIND,Changed in Batch' && Math.abs(l.x / at.w - 0.3) < 1e-6 && Math.abs(Math.max(l.w / at.w, l.h / at.h) - 0.5) < 1e-6 && Math.abs(l.w / l.h / ratio - 1) < 0.02, `Apply to all: ${JSON.stringify([l, text, ratio])}`);
    }
    await page.waitForTimeout(600);
    await page.shot('in-batch-applied');
    f = await page.openIn(3);
    check(await page.differ(3) < 1.5, 'a photo that got the look looks different in the photo editor');
    await page.closeIn();

    // Batch still works on it: padding centres the photo again, a new size moves the layers along.
    await page.locator('.tile').nth(3).click();
    await page.click('[data-tab="layout"]');
    check(await page.locator('.hint:has-text("Placed by hand")').count(), 'Layout should say that the photo was placed by hand');
    await page.click('[data-insp="placement-center"]');
    check(!(await page.item(3)).doc.photo?.s, 'Center should centre the photo again');
    await page.evaluate(() => window.__rePhotoroom.store.setOutputSize({ type: 'custom', width: 1000, height: 1600 }));
    f = await page.openIn(3);
    check(await page.differ(3) < 1.5, 'after resizing in Batch it looks different in the photo editor');
    await page.closeIn();

    // Saved: the same after a reload, images included.
    await page.evaluate(() => window.__rePhotoroom.store.flush());
    const doc = JSON.stringify((await page.item(3)).doc);
    await page.reload();
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    check(JSON.stringify((await page.item(3)).doc) === doc, 'the edits were gone after a reload');
    const files = await page.evaluate(async () => (await window.__rePhotoroom.store.exportItems({ pack: 'images' })).files.map((x) => [x.name, x.blob.size]));
    check(files.length === 5 && files.every(([, size]) => size > 2000), `export: ${JSON.stringify(files)}`);
    return page;
  },

  async inBatchPhone() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    const frame = await batchOf(page, 3);
    await page.evaluate(() => document.documentElement.style.setProperty('--safe-area-inset-top', '30px'));
    const f = await page.openIn(1);
    await page.waitForTimeout(400);
    await page.shot('in-batch-phone');
    const bar = await f.evaluate(() => {
      const seen = [...document.querySelectorAll('.topbar button, .topbar input')].filter((b) => b.offsetWidth).map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.id, l: r.left, r: r.right, t: r.top, w: r.width, h: r.height };
      });
      return { seen, wide: document.documentElement.scrollWidth - innerWidth, width: innerWidth };
    });
    check(bar.wide <= 0 && bar.seen.every((b) => b.l >= 0 && b.r <= bar.width + 0.5), `the top bar does not fit: ${JSON.stringify(bar)}`);
    check(bar.seen.every((b) => b.t >= 30), 'the top bar should stay below the notch');
    for (const id of ['btnHome', 'btnPrev', 'btnNext', 'btnUndo', 'docName']) check(bar.seen.some((b) => b.id === id), `${id} is missing on a phone`);
    const sorted = bar.seen.sort((a, b) => a.l - b.l);
    check(sorted.every((b, i) => !i || b.l >= sorted[i - 1].r - 0.5), `the top bar overlaps: ${JSON.stringify(sorted)}`);

    // Drag with a finger, then the back button of the phone: first closes a tool, then the editor.
    const s = await f.locator('#view').boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 0 }] });
    await touch('touchStart', s.x + s.width / 2, s.y + s.height / 2);
    for (const d of [10, 30, 45, 55, 60, 60]) {
      await touch('touchMove', s.x + s.width / 2 + d, s.y + s.height / 2);
      await page.waitForTimeout(40); // faster is a fling, which swallows the next tap
    }
    await touch('touchEnd');
    await f.locator('[data-act="cutout"]').tap();
    await f.waitForSelector('#tool:not(.hidden)');
    const back = () => page.evaluate(() => window.__rePhotoroom.goBack());
    check(await back() && await page.locator('.editor-frame').count(), 'Back should close the tool first');
    await f.waitForSelector('#tool', { state: 'hidden' });
    await back(); // may take away the selection first
    if (await page.locator('.editor-frame').count()) await back();
    await page.waitForFunction(() => !document.querySelector('.editor-frame'));
    check((await page.item(1)).doc.photo?.x > 0.55, `dragging by finger was not saved: ${JSON.stringify((await page.item(1)).doc.photo)}`);
    await page.waitForTimeout(400);
    await page.shot('in-batch-phone-back');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Batch is wider than the screen afterwards');
    return page;
  },
  async inBatchTrouble() {
    const page = await open();
    const frame = await batchOf(page, 3);
    const state = (n) => page.evaluate((n) => JSON.parse(JSON.stringify(window.__rePhotoroom.store.allItemsInOrder()[n])), n);

    // Enhance in the photo editor counts as the enhancement of Batch, which can remove it.
    await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const c = document.createElement('canvas');
      Object.assign(c, { width: 240, height: 240 });
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 240, 240);
      x.fillStyle = '#36a';
      x.fillRect(60, 40, 120, 160);
      await store.addFiles([new File([await new Promise((ok) => c.toBlob(ok))], 'Small.png', { type: 'image/png' })]);
      while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
    });
    const small = await state(3);
    let f = await page.openIn(3);
    await f.click('[data-act="aienhance"]');
    await f.waitForFunction(() => !document.querySelector('#tool').classList.contains('hidden') || document.querySelector('.modal'), null, { timeout: 60000 });
    await f.waitForSelector('[data-t="done"]:not([disabled])', { timeout: 60000 });
    await f.click('[data-t="done"]');
    await f.waitForFunction(() => document.querySelector('#tool').classList.contains('hidden') && document.querySelector('#busy').classList.contains('hidden') && document.querySelector('#saveState').textContent === 'Saved');
    let now = await state(3);
    check(now.sourceDims.width === 480 && now.enhance?.state === 'done' && now.enhance.from?.sourceBlobId === small.sourceBlobId && now.cutoutBlobId !== small.cutoutBlobId, `enhancing in place: ${JSON.stringify(now)}`);
    check(await page.differ(3) < 1.5, 'the enhanced photo looks different in Batch');
    await page.closeIn();
    await page.evaluate((id) => window.__rePhotoroom.store.revertEnhance([id]), small.id);
    now = await state(3);
    check(now.sourceBlobId === small.sourceBlobId && now.cutoutBlobId === small.cutoutBlobId && !now.enhance, `the enhancement could not be removed: ${JSON.stringify(now)}`);

    // Photos that arrive meanwhile are cut out in the background, and neither edit is lost.
    f = await page.openIn(0);
    const adding = page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const files = await (await import('/scripts/test-photos.js')).makeDemoFiles(6);
      await store.addFiles(files.slice(3));
      while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
    });
    await f.evaluate(() => { const { E } = window.__studio; const l = E.layerById('photo'); l.rot = 25; E.commit(); });
    await adding;
    await page.closeIn();
    check((await state(0)).doc.placement.rotation === 25 && (await state(6)).cutoutBlobId, 'an edit or a cut-out was lost');
    await page.evaluate(() => window.__rePhotoroom.store.undo());
    check(!(await state(0)).doc.placement?.rotation, 'Undo in Batch should take the visit back');

    // The photo disappears meanwhile (another tab): say so, and do not trap the user.
    f = await page.openIn(1);
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.deleteItems([store.allItemsInOrder()[1].id]); });
    await f.evaluate(() => { const { E } = window.__studio; E.layerById('photo').rot = 5; E.commit(); });
    await f.click('#btnHome');
    await f.waitForSelector('text=Leave without saving?');
    check(await f.locator('text=no longer in the batch').count(), 'the message should say why it was not saved');
    await page.shot('in-batch-lost');
    await f.click('.modal .btn:has-text("Leave")');
    await page.waitForFunction(() => !document.querySelector('.editor-frame') && !document.querySelector('#app').inert);

    // An image that cannot be read: back in Batch, with a message.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; const i = store.allItemsInOrder()[1]; store.blobs.set(i.sourceBlobId, new Blob(['broken'], { type: 'image/png' })); });
    await page.locator('.tile-menu-btn').nth(1).click();
    await page.click('.menu-item:has-text("Edit in photo editor")');
    await page.waitForSelector('text=This photo could not be opened in the photo editor.');
    await page.waitForFunction(() => !document.querySelector('.editor-frame') && !document.querySelector('#app').inert);
    page.errors = page.errors.filter((m) => !/no longer in the batch|decode|could not be|ERR_FILE|InvalidState/i.test(m));
    return page;
  },
  async effects() {
    const page = await open();
    await page.shot('home');
    await page.fits('home');
    await page.begin('shadows');
    const l = await page.layer();
    check(l.maskId && l.crop && l.crop.w < 0.9, 'the subject should be cut out and trimmed');
    await page.shot('editor');
    for (const t of ['none', 'soft', 'hard', 'floating', 'drop']) await page.changes(`shadow ${t}`, () => page.click(`[data-set="L.fx.shadow.type"][data-v='"${t}"']`));
    await page.click(`[data-set="L.fx.shadow.type"][data-v='"hard"']`);
    for (const d of ['left', 'front', 'back', 'right']) await page.changes(`direction ${d}`, () => page.click(`[data-set="L.fx.shadow.dir"][data-v='"${d}"']`));
    await page.shot('shadow-hard');
    await page.openGroup('Adjust');
    for (const k of ['brightness', 'contrast', 'highlights', 'shadows', 'saturation', 'warmth', 'hue', 'sharpen']) {
      await page.changes(k, () => page.slide(`L.fx.adjust.${k}`, 60), 0.01);
    }
    await page.click('[data-resetlook="adjust"]');
    await page.openGroup('Filter');
    for (const k of ['noir', 'fade', 'mono', 'process', 'tonal', 'chrome', 'sepia', 'none']) await page.changes(`filter ${k}`, () => page.click(`[data-set="L.fx.filter.name"][data-v='"${k}"']`));
    await page.openGroup('Blur');
    for (const k of ['bokeh', 'disc', 'box', 'motion', 'pixelate', 'gaussian']) await page.changes(`blur ${k}`, () => page.click(`[data-set="L.fx.blur.type"][data-v='"${k}"']`), 0.01);
    await page.slide('L.fx.blur.amount', 0);
    for (const [g, p] of [['Outline', 'L.fx.outline.on'], ['Reflection', 'L.fx.reflection.on']]) {
      await page.openGroup(g);
      await page.changes(g, () => page.locator(`[data-p="${p}"]`).check());
    }
    await page.shot('outline-reflection');
    await page.openGroup('Perspective');
    await page.changes('perspective h', () => page.slide('L.fx.persp.h', 60));
    await page.changes('perspective v', () => page.slide('L.fx.persp.v', -50));
    await page.shot('perspective');
    await page.openGroup('Blend and pattern');
    await page.changes('opacity', () => page.slide('L.opacity', 50));
    await page.changes('pattern', () => page.locator('[data-p="L.fx.tile.on"]').check());
    const before = await page.doc();
    const steps = 6;
    for (let i = 0; i < steps; i++) await page.click('#btnUndo');
    check(JSON.stringify(await page.doc()) !== JSON.stringify(before), 'undo did nothing');
    for (let i = 0; i < steps; i++) await page.click('#btnRedo');
    check(JSON.stringify(await page.doc()) === JSON.stringify(before), 'redo did not restore the design');
    return page;
  },

  async canvas() {
    const page = await open();
    await page.begin('remove', 3);
    check((await page.doc()).bg.type === 'transparent', 'background remover should leave a transparent background');
    const rect = () => page.locator('#selBox').boundingBox();
    const drag = async (x0, y0, x1, y1) => {
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2);
      await page.mouse.move(x1, y1);
      await page.mouse.up();
    };
    let r = await rect();
    const a = await page.layer();
    await drag(r.x + r.width / 2, r.y + r.height / 2, r.x + r.width / 2 + 60, r.y + r.height / 2 + 35);
    const b = await page.layer();
    check(b.x > a.x + 20 && b.y > a.y + 10, 'dragging did not move the layer');
    r = await rect();
    await drag(r.x + r.width, r.y + r.height, r.x + r.width * 0.7, r.y + r.height * 0.7);
    const c = await page.layer();
    check(c.w < b.w * 0.8 && Math.abs(c.w / c.h - b.w / b.h) < 0.01, 'corner handle should scale in proportion');
    check(Math.abs(c.x - c.w / 2 - (b.x - b.w / 2)) < 2, 'the opposite corner should stay in place');
    r = await rect();
    await drag(r.x + r.width / 2, r.y + r.height + 26, r.x - 40, r.y + r.height / 2);
    check(Math.abs((await page.layer()).rot) > 40, 'rotate handle did not rotate');
    await page.keyboard.press('Control+d');
    check((await page.doc()).layers.length === 2, 'Ctrl+D should duplicate');
    await page.keyboard.press('Delete');
    check((await page.doc()).layers.length === 1, 'Delete should remove the layer');

    for (const s of ['rect', 'ellipse', 'triangle', 'star', 'badge', 'heart', 'line', 'arrow', 'bubble']) {
      await page.tab('insert');
      await page.changes(`shape ${s}`, () => page.click(`[data-shape="${s}"]`), 0.01);
      await page.keyboard.press('Delete');
    }
    await page.tab('insert');
    await page.shot('text-styles');
    await page.click('[data-textstyle="7"]');
    await page.fill('#textField', 'CURVED <b>TEXT</b>');
    await page.locator('#textField').blur();
    check((await page.layer()).text === 'CURVED <b>TEXT</b>', 'text was not saved');
    await page.tab('layers');
    check((await page.locator('.layer-item').first().innerText()).includes('<b>'), 'layer names must be shown as plain text');
    await page.locator('[data-lact="hide"]').first().click();
    check((await page.doc()).layers.at(-1).hidden, 'hide did not work');
    await page.shot('layers');
    return page;
  },

  async pixels() {
    const page = await open();
    // Retouch: a red blob on a two-tone wall must vanish and the edge must continue.
    const res = await page.evaluate(async () => {
      const { inpaint, makeCanvas } = await import('./js/studio/fx.js');
      const make = (blob) => {
        const c = makeCanvas(900, 700);
        const x = c.getContext('2d');
        x.fillStyle = '#c9b79c';
        x.fillRect(0, 0, 900, 700);
        x.fillStyle = '#5b7f8f';
        x.fillRect(0, 380, 900, 320);
        for (let i = 0; i < 900; i += 45) {
          x.fillStyle = 'rgba(0,0,0,.18)';
          x.fillRect(i, 0, 6, 700);
        }
        if (blob) {
          x.fillStyle = '#e01010';
          x.beginPath();
          x.arc(450, 380, 70, 0, 7);
          x.fill();
        }
        return c;
      };
      const mask = makeCanvas(900, 700);
      const m = mask.getContext('2d');
      m.beginPath();
      m.arc(450, 380, 80, 0, 7);
      m.fill();
      const t = performance.now();
      const out = await inpaint(make(true), mask);
      const ms = performance.now() - t;
      const a = out.getContext('2d').getImageData(360, 290, 180, 180).data;
      const b = make(false).getContext('2d').getImageData(360, 290, 180, 180).data;
      let d = 0;
      let red = 0;
      for (let i = 0; i < a.length; i += 4) {
        d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (a[i] > 180 && a[i + 1] < 80) red++;
      }
      return { diff: d / (a.length * 0.75), red, ms, url: out.toDataURL() };
    });
    if (SHOTS) await writeFile(join(SHOTS, 'inpaint.png'), Buffer.from(res.url.split(',')[1], 'base64'));
    console.log(`  retouch: mean error ${res.diff.toFixed(1)} of 255, ${Math.round(res.ms)} ms`);
    check(res.red === 0, `retouch left ${res.red} red pixels`);
    check(res.diff < 14, `retouch does not match its surroundings (${res.diff.toFixed(1)})`);

    // Automatic cut-outs drop the photo's own shadow but never a grey product.
    const areas = await page.evaluate(async () => {
      const { makeDemoFiles } = await import('/scripts/test-photos.js');
      const { makeCanvas, gaussian } = await import('./js/studio/fx.js');
      const { photoCanvas } = await import('./js/studio/render.js');
      const { start, E } = window.__studio;
      const area = async (file) => {
        await start('remove', [file]);
        const l = E.selected();
        if (!l.maskId) return null;
        const c = photoCanvas(l);
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) n += d[i] > 127;
        return n;
      };
      const file = (c) => new Promise((ok) => c.toBlob((b) => ok(new File([b], 'x.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.92));
      const box = (colour) => {
      const c = makeCanvas(800, 800);
      const x = c.getContext('2d');
      x.fillStyle = '#f4f4f4';
      x.fillRect(0, 0, 800, 800);
      x.fillStyle = '#777';
      x.beginPath();
      x.ellipse(400, 600, 240, 30, 0, 0, 7);
      x.fill();
      gaussian(c, 14);
      // The blur leaves see-through borders, which JPEG would turn black.
      x.globalCompositeOperation = 'destination-over';
      x.fillStyle = '#f4f4f4';
      x.fillRect(0, 0, 800, 800);
      x.globalCompositeOperation = 'source-over';
      x.fillStyle = colour;
      x.fillRect(250, 200, 300, 400);
      return c;
      };
      const busy = makeCanvas(400, 400);
      const y = busy.getContext('2d');
      for (let i = 0; i < 1600; i++) {
        y.fillStyle = `hsl(${(i * 137) % 360} 80% 50%)`;
        y.fillRect((i % 40) * 10, Math.floor(i / 40) * 10, 10, 10);
      }
      const bottle = (await makeDemoFiles(1))[0];
      return { grey: await area(await file(box('#b4b4b4'))), blue: await area(await file(box('#3a6ea5'))), bottle: await area(bottle), bottleBottom: (() => { const c = E.selected().crop; return c.y + c.h; })(), busy: await area(await file(busy)) };
    });
    await page.idle();
    check(Math.abs(areas.blue / 120000 - 1) < 0.06, `blue box on white: ${areas.blue} px instead of 120000`);
    // Grey like its own shadow: some shadow may stay, but the box must not be eaten.
    check(areas.grey > 113000 && areas.grey < 150000, `grey box on white: ${areas.grey} px instead of 120000`);
    check(areas.bottleBottom < 0.76, `the bottle still has its floor shadow (bottom at ${areas.bottleBottom.toFixed(3)})`);
    check(areas.busy === null, 'a busy background should be reported, not guessed');
    check(await page.locator('.toast.warning').count(), 'the user should be told why the cut-out failed');

    // Retouch and cutout through the interface.
    await page.begin('retouch', 1);
    await page.waitForSelector('.tool-stage > canvas');
    const box = await page.locator('.tool-stage > canvas').boundingBox();
    await page.evaluate(() => new MutationObserver(() => { window.parts ||= !!document.querySelector('.tool-stage .handoff.part'); }).observe(document.querySelector('.tool-stage'), { childList: true }));
    await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.12);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.16, { steps: 4 });
    await page.mouse.up();
    await page.idle();
    check(await page.isEnabled('#tool [data-t="undo"]'), 'a retouch should be undoable');
    check(await page.evaluate(() => window.parts), 'only the painted part should shimmer');
    await page.shot('retouch');
    await page.click('#tool [data-t="done"]');
    await page.waitForSelector('#tool', { state: 'hidden' });
    await page.evaluate(() => window.done);
    await page.idle();

    await page.click('[data-act="removebg"]');
    await page.idle();
    await page.click('[data-act="cutout"]');
    await page.waitForSelector('.tool-stage > canvas');
    const cb = await page.locator('.tool-stage > canvas').boundingBox();
    await page.mouse.click(cb.x + cb.width * 0.45, cb.y + cb.height * 0.45);
    await page.waitForSelector('#tool [data-t="undo"]:enabled', { timeout: 60000 });
    await page.shot('cutout');
    const before = await page.layer();
    await page.click('#tool [data-t="done"]');
    await page.idle();
    check((await page.layer()).maskId !== before.maskId, 'the edited cutout was not applied');
    await page.click('[data-act="restorebg"]');
    await page.idle();
    check(!(await page.layer()).maskId, 'restore background did not work');

    // Its white frame has a dark edge, or it would not show on a white photo.
    const darkest = await page.evaluate(async () => {
      const white = Object.assign(document.createElement('canvas'), { width: 1200, height: 1200 });
      const x = white.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 1200, 1200);
      const { cancelTool, cropTool } = await import('./js/studio/tools.js');
      cropTool(white);
      const c = document.querySelector('.tool-stage > canvas');
      const edge = c.getContext('2d').getImageData(0, c.height / 2, 20, 1).data;
      cancelTool();
      return Math.min(...edge.filter((v, i) => i % 4 === 0));
    });
    check(darkest < 170, `the crop frame should show on white: ${darkest}`);
    await page.click('[data-act="crop"]');
    await page.click('#tool [data-mode="1.7778"]');
    await page.shot('crop');
    await page.click('#tool [data-t="done"]');
    await page.idle();
    const l = await page.layer();
    check(Math.abs(l.w / l.h - 16 / 9) < 0.02, `crop ratio is ${l.w / l.h}`);
    const lit = page.locator('.switch-row input');
    await page.changes('improve lighting', () => page.click('.switch-row'), 0.01);
    check((await lit.isChecked()) && (await page.layer()).fx.adjust.light === true, 'the lighting switch should be on');
    check(!(await page.locator('[data-group="Adjust"] summary .on').count()), 'the switch is not one of the sliders');
    await page.openGroup('Adjust');
    await page.click('[data-resetlook="adjust"]');
    check(await lit.isChecked(), 'resetting the sliders should leave the switch alone');
    await page.shot('lighting');
    await page.click('.switch-row');
    await page.changes('match background', () => page.click('[data-act="relight"]'), 0.01);
    return page;
  },

  async layouts() {
    const page = await open();
    await page.begin('templates', 5);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-tplpreview]')].every((c) => c.width === 240));
    await page.shot('templates');
    const ids = await page.locator('[data-tpl]').evaluateAll((l) => l.map((x) => x.dataset.tpl));
    check(ids.length >= 15, 'templates are missing');
    const src = (await page.doc()).layers.find((l) => l.type === 'photo').srcId;
    for (const id of ids) {
      await page.click(`[data-tpl="${id}"]`);
      await page.waitForTimeout(200);
      const d = await page.doc();
      check(d.layers.filter((l) => l.srcId === src).length === 1, `${id}: product was lost`);
      if (['sale', 'curve', 'price', 'night'].includes(id)) await page.shot(`tpl-${id}`);
    }
    await page.click('[data-act="savetemplate"]');
    await page.fill('#askField', 'My look');
    await page.click('#askOk');
    await page.waitForSelector('.tpl-del');
    const saved = await page.doc();
    await page.click('[data-tpl="white"]');
    await page.waitForTimeout(300);
    await page.locator('.tpl button').first().click();
    await page.waitForTimeout(400);
    const again = await page.doc();
    saved.layers.forEach((l, i) => {
      const m = again.layers[i];
      check(m && m.type === l.type && Math.hypot(m.x - l.x, m.y - l.y) < 4 && Math.abs(m.w - l.w) < 6, `own template does not reproduce layer ${i}`);
    });

    await page.tab('resize');
    await page.fill('#sizeSearch', 'story');
    check((await page.locator('.size-row').count()) === 1, 'size search should find Instagram Story');
    await page.click('.size-row');
    await page.idle();
    let d = await page.doc();
    check(d.w === 1080 && d.h === 1920, 'resize preset was not applied');
    await page.shot('story');

    await page.tab('background');
    await page.click('[data-bgtab="scenes"]');
    await page.changes('AI scene', () => page.click('[data-prompt="white marble"]'));
    check((await page.locator('[data-scene]').count()) === 4, 'four scenes expected');
    for (const k of ['zoom', 'blur']) await page.changes(`background ${k}`, () => page.slide(`D.bg.${k}`, k === 'zoom' ? 200 : 60), 0.03);
    await page.click('[data-act="savebg"]');
    await page.tab('brand');
    await page.click('[data-act="palette-design"]');
    await page.click('[data-popular="0"]');
    await page.waitForFunction(() => document.querySelectorAll('.palette').length === 2);
    await page.shot('brand');

    // Expand keeps the size asked for and fills every pixel.
    await page.evaluate(() => window.__studio.showHome());
    await page.begin('expand', 2);
    await page.fill('#sizeSearch', 'youtube cover');
    await page.click('.size-row');
    await page.idle();
    d = await page.doc();
    check(d.w === 1280 && d.h === 720 && d.layers[0].w === 1280, 'expand should fill the new size');
    await page.shot('expand');
    const ok = await page.evaluate(() => {
      const c = document.querySelector('#view');
      const p = c.getContext('2d').getImageData(4, c.height / 2, 1, 1).data;
      return p[3] === 255 && p[0] + p[1] + p[2] > 300 && p[0] + p[1] + p[2] < 760;
    });
    check(ok, 'the expanded area does not continue the backdrop');
    return page;
  },

  async output() {
    const page = await open();
    await page.begin('shadows', 7);
    for (const [format, magic] of [['png', '89504e47'], ['jpg', 'ffd8ff'], ['webp', '52494646']]) {
      await page.click('#btnExport');
      if (format === 'png') check((await page.innerText('#exFormat option')) === 'Auto (JPG)', 'Auto should say which format it takes');
      await page.selectOption('#exFormat', format);
      await page.selectOption('#exUpscale', '2');
      await page.fill('#exName', 'My: file');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exStart')]);
      check(dl.suggestedFilename() === `My- file.${format}`, `bad name ${dl.suggestedFilename()}`);
      check((await readFile(await dl.path())).toString('hex').startsWith(magic), `${format} file has the wrong type`);
      await page.waitForSelector('.modal', { state: 'detached' });
    }
    await page.tab('animate');
    for (const m of ['push', 'float', 'drop', 'slide', 'turn', 'pulse', 'pan']) {
      await page.click(`[data-motion="${m}"]`);
      await page.waitForTimeout(150);
    }
    await page.locator('#secs').evaluate((el) => {
      el.value = 2;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const [video] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="record"]')]);
    const file = await readFile(await video.path());
    check(file.length > 20000, `video is only ${file.length} bytes`);
    const info = await page.evaluate(async (b64) => {
      const v = document.createElement('video');
      v.muted = true;
      v.src = `data:video/mp4;base64,${b64}`;
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('video cannot be played')); });
      return [v.videoWidth, v.videoHeight, v.duration];
    }, file.toString('base64'));
    console.log(`  video: ${video.suggestedFilename()}, ${info[0]}x${info[1]}, ${(file.length / 1024).toFixed(0)} KB`);

    // Saved, listed on the home screen, and reopened unchanged.
    await page.idle();
    const doc = await page.doc();
    await page.click('#btnHome');
    await page.waitForSelector('.project-card img');
    await page.shot('home-designs');
    await page.click('[data-open]');
    await page.waitForFunction(() => window.__studio.ed.doc);
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    check(JSON.stringify(await page.doc()) === JSON.stringify(doc), 'the design changed after reopening');
    return page;
  },

  /** One design in two tabs, a database that closes, and a picture that is gone. */
  async twoTabs() {
    const page = await open();
    await page.begin('animate', 7);
    check((await page.doc()).bg.type === 'gradient', 'Animate should put a soft background behind the product');
    await page.evaluate(() => window.__studio.E.flush());
    const b = await page.context().newPage();
    b.on('pageerror', (e) => page.errors.push(e.message));
    await b.goto(page.url());
    await b.waitForSelector('body[data-ready][data-view="home"]');
    const refused = () => b.waitForFunction(() => {
      const all = [...document.querySelectorAll('#toasts > *')].filter((t) => /open in another tab/.test(t.innerText));
      all.forEach((t) => t.remove());
      return all.length;
    });
    await refused();
    await b.click('[data-open]');
    await refused();
    for (const item of ['Rename', 'Delete']) {
      await b.click('[data-dmenu]');
      await b.click(`.menu-item:has-text("${item}")`);
      await refused();
    }
    await b.click('[data-dmenu]');
    await b.click('.menu-item:has-text("Duplicate")');
    await b.waitForFunction(() => document.querySelectorAll('[data-open]').length === 2);

    // A reload keeps the design, and closing it lets the other tab have it.
    await page.reload();
    await page.waitForSelector('body[data-ready][data-view="editor"]');
    const { id, name } = await page.doc();
    await page.click('#btnHome');
    await page.waitForSelector('body[data-view="home"]');
    await b.click(`[data-open="${id}"]`);
    await b.waitForSelector('body[data-view="editor"]');
    await b.click('#btnHome');
    await b.waitForSelector('body[data-view="home"]');
    await b.click(`[data-dmenu="${id}"]`);
    await b.click('.menu-item:has-text("Rename")');
    await b.fill('.modal input', 'Renamed');
    await b.keyboard.press('Enter');
    await b.waitForFunction(() => [...document.querySelectorAll('.pc-name')].some((n) => n.textContent === 'Renamed'));
    await page.click(`[data-open="${id}"]`);
    await page.waitForSelector('body[data-view="editor"]');
    check(name !== 'Renamed' && (await page.doc()).name === 'Renamed', 'the new name was lost');

    // The browser closes the database: the next save must still work.
    const saved = await page.evaluate(async (id) => {
      const { sdb } = await import('./js/studio/db.js');
      const { transaction } = IDBDatabase.prototype;
      let conn;
      IDBDatabase.prototype.transaction = function (...args) { conn = this; return transaction.apply(this, args); };
      await sdb.get('designs', id);
      IDBDatabase.prototype.transaction = transaction;
      conn.close();
      const { E, ed } = window.__studio;
      ed.doc.bg = { type: 'color', color: '#ff0000' };
      E.commit();
      await E.flush();
      const rec = await sdb.get('designs', id);
      await sdb.remove('blobs', ed.doc.layers[0].maskId);
      return rec.doc.bg.color;
    }, id);
    check(saved === '#ff0000', `not saved after the database closed: ${saved}`);

    // Without its cut-out the photo would show its old background, so the export must fail.
    await page.reload();
    await page.waitForSelector('body[data-ready][data-view="editor"]');
    await page.click('#btnExport');
    await page.click('#exStart');
    await page.waitForFunction(() => /Export failed: An image of this design is missing/.test(document.querySelector('#exStep').textContent));
    page.errors = page.errors.filter((m) => !/Export failed/.test(m));
    return page;
  },

  /** The export window when things go differently: sharing, copying, cancelling, a batch that disappears. */
  async exportWays() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open({ ...pixel, permissions: ['clipboard-read', 'clipboard-write'] });
    await page.evaluate(() => {
      window.shares = [];
      window.answers = ['AbortError', 'NotAllowedError', null];
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => {
        const no = window.answers.shift();
        if (no) throw new DOMException('no', no);
        window.shares.push(files.map((f) => f.name).join());
      };
    });
    await page.begin('open', 1);
    await page.tap('#btnExport');
    await page.tap('[data-ex="share"]');
    await page.waitForFunction(() => document.querySelector('#exStep').textContent === 'Not shared');
    await page.tap('[data-ex="share"]'); // too long after the tap, so it asks for another one
    await page.tap('#rdShare');
    await page.waitForFunction(() => document.querySelector('#rdStatus').textContent === 'Shared.');
    check(/^[^,]+\.jpg$/.test((await page.evaluate(() => window.shares)).join('|')), 'one JPG should be shared');
    await page.tap('#rdDone');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.tap('#btnExport');
    await page.tap('[data-ex="copy"]');
    await page.waitForFunction(() => /Copied/.test(document.querySelector('#toasts').innerText));
    check((await page.evaluate(async () => (await navigator.clipboard.read())[0].types.join())) === 'image/png', 'a PNG should be on the clipboard');

    await page.goto(`${base}/batch.html?new`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      await store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(3));
      while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
      store.allItemsInOrder()[1].status = 'processing'; // the export waits for this one
      await store.flush();
    });
    const start = async () => {
      await page.tap('[data-tabbar="export"]');
      await page.tap('#exStart');
      await page.waitForFunction(() => /^Waiting/.test(document.querySelector('#exStep').textContent));
    };
    await start();
    await page.touchscreen.tap(200, 5); // beside the window: ignored while it works
    check(await page.isVisible('#exStep'), 'a tap beside the window stopped the export');
    await page.tap('#exCancel');
    await page.waitForSelector('.modal', { state: 'detached' });
    check(/Export cancelled/.test(await page.innerText('#toasts')), 'cancelling should be confirmed');
    await start();
    await page.evaluate(async () => (await import('./js/batches.js')).deleteBatch(window.__rePhotoroom.store.project.id));
    await page.waitForSelector('.modal:has-text("deleted in another tab")');
    await page.waitForTimeout(600);
    check((await page.locator('.modal').count()) === 1, 'the message should stay when the export stops');
    return page;
  },

  async firstVisit() {
    const page = await open();
    const steps = () => page.locator('.first-steps').count();
    check((await steps()) === 1, 'the first visit should show the steps');
    const photo = Buffer.from(await page.evaluate(async () => {
      const { makeDemoFiles } = await import('/scripts/test-photos.js');
      return [...new Uint8Array(await (await makeDemoFiles(12))[0].arrayBuffer())];
    }));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-home="photo"]')]);
    await chooser.setFiles({ name: 'bottle.png', mimeType: 'image/png', buffer: photo });
    await page.click('[data-act="onwhite"]');
    await page.waitForSelector('[data-act="cutout"]');
    await page.idle();
    const doc = await page.doc();
    const [l] = doc.layers;
    check(l.maskId && doc.bg.color === '#ffffff', 'the photo should be cut out on white');
    check(Math.abs(l.x - doc.w / 2) < 1 && Math.abs(l.y - doc.h / 2) < 1, `the product should be centred: ${l.x}, ${l.y}`);
    check(Math.abs(Math.max(l.w / doc.w, l.h / doc.h) - 0.84) < 0.01, 'the product should fill the space inside the padding');
    await page.click('#btnUndo');
    await page.waitForSelector('[data-act="onwhite"]');
    check(!(await page.layer()).maskId, 'one undo should bring the photo back');

    // The steps go once a design exists, and stay away after it is deleted.
    await page.click('#btnHome');
    await page.waitForSelector('.project-card');
    check((await steps()) === 0, 'the steps should go after the first design');
    await page.click('[data-dmenu]');
    await page.click('.menu-item.danger');
    await page.click('#askOk');
    await page.waitForFunction(() => !document.querySelector('.project-card'));
    check((await steps()) === 0, 'the steps should not come back');
    return page;
  },

  /** Dialogs, menus and Batch's panel keep the keyboard, and give it back. */
  async keyboard() {
    const page = await open();
    const on = (sel) => page.evaluate((s) => document.activeElement.matches(s), sel);
    const press = (...keys) => keys.reduce((p, k) => p.then(() => page.keyboard.press(k)), Promise.resolve());
    /** Tabs all the way round: nothing behind the dialog may get the keyboard. */
    const stays = async (box, name) => {
      check(await on(`${box}, ${box} *`), `${name} should take the keyboard`);
      const seen = new Set();
      for (let i = 0; i < 14; i++) {
        await press('Tab');
        check(await on(`body, ${box} *`), `${name}: Tab reached the page behind it`);
        seen.add(await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));
      }
      check(seen.size > 3, `${name}: Tab should reach its controls`);
    };
    /** Opens a menu with Enter and walks through it. */
    const walks = async (button, name) => {
      await page.focus(button);
      await press('Enter');
      const items = page.locator('.menu-item:not(:disabled)');
      const at = () => items.evaluateAll((all) => all.indexOf(document.activeElement));
      const last = (await items.count()) - 1;
      check((await at()) === 0, `${name}: the first item should have the keyboard`);
      for (const [key, want] of [['ArrowUp', last], ['ArrowDown', 0], ['ArrowDown', Math.min(1, last)], ['End', last], ['Home', 0]]) {
        await press(key);
        check((await at()) === want, `${name}: ${key} should go to item ${want}, not ${await at()}`);
      }
      await press('Escape');
      check(await on(button), `${name}: Escape should go back to the button`);
      await press('Enter', 'Tab');
      check(!(await page.locator('.menu:not(.leaving)').count()) && !(await on(`body, .menu *, ${button}`)), `${name}: Tab should close it and go on from the button`);
    };

    await page.begin('open');
    const { x } = await page.layer();
    await walks('[data-menu="style"]', 'layer menu');
    check((await page.layer()).x === x, 'arrows in a menu should not move the layer');
    await page.focus('#btnExport');
    await press('Enter');
    await stays('.modal', 'Export');
    await press('Escape');
    check(await on('#btnExport'), 'closing Export should go back to its button');
    await page.focus('[data-act="crop"]');
    await press('Enter');
    await page.waitForSelector('#tool:not(.hidden)');
    await stays('#tool', 'Crop');
    await press('Escape');
    check(!(await page.locator('[inert]:not(.leaving)').count()), 'the page should work again after Crop');

    // Not edited at all, and still with its picture.
    await page.click('#btnHome');
    await page.waitForSelector('.project-card');
    check(await page.locator('.project-thumb img').count(), 'a new design should have its picture on the home screen');
    await walks('[data-dmenu]', 'design menu');
    await page.focus('[data-dmenu]');
    await press('Enter', 'Enter');
    await page.waitForSelector('#askField');
    check(await on('#askField'), 'Rename should start in its field');
    await press('Escape');
    await page.waitForTimeout(300); // the list is drawn again
    check(await on('[data-dmenu]'), 'closing Rename should go back to the menu button');
    await page.click('[data-dmenu]');
    await page.click('.menu-item:has-text("Rename")');
    await page.click('.modal [data-close]');
    await page.waitForTimeout(300);
    check(!(await on(':focus-visible')), 'a mouse should not leave a focus ring on the home screen');

    await page.goto(`${base}/batch.html?new`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => window.__rePhotoroom.store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(3)));
    await page.waitForFunction(() => document.querySelectorAll('.tile.has-preview:not(.processing)').length === 3);
    await walks('.tile-menu-btn', 'photo menu');
    await page.locator('.tile').first().press('Enter');
    /** Presses a control of the panel, which is drawn again. It must keep the keyboard. */
    const keeps = async (sel) => {
      await page.focus(sel);
      await page.evaluate(() => { document.activeElement.old = true; });
      await press('Enter');
      check(await page.evaluate(() => !document.activeElement.old), `${sel} should have been drawn again`);
      check(await on(`${sel}:focus-visible`), `${sel} should keep the keyboard`);
    };
    await keeps('[data-preset="black"]');
    await keeps('[data-tab="layout"]');
    await keeps('[data-insp="size-custom"]');
    await page.focus('#outW');
    await page.fill('#outW', '900');
    await press('Tab');
    check(await on('#outH'), 'Tab should go from the width to the height');
    await keeps('[data-tab="shadow"]');
    await keeps('[data-v*="hard"]');
    await page.focus('[data-p="L.fx.shadow.intensity"]');
    await press('ArrowLeft');
    check(await on('[data-p="L.fx.shadow.intensity"]'), 'a slider should keep the keyboard');
    await keeps('[data-tab="layers"]');
    await keeps('[data-insp="add-rect"]');
    await page.focus('[data-insp="layer-delete"]');
    await press('Enter');
    check(await on('[data-tab="layers"]'), 'after deleting a layer, the tab should have the keyboard');
    await page.click('[data-insp="add-text"]');
    await page.fill('#lyText', 'abcd');
    await press('ArrowLeft', 'ArrowLeft');
    await page.evaluate(() => window.__rePhotoroom.store.emit({ panel: true }));
    await page.keyboard.type('X');
    check((await page.inputValue('#lyText')) === 'abXcd', `typing should go on in the same place: ${await page.inputValue('#lyText')}`);
    await page.click('[data-tab="background"]');
    await page.click('[data-preset="white"]');
    check(!(await on(':focus-visible')), 'a mouse should not leave a focus ring');
    await page.focus('#btnExport');
    await press('Enter');
    await stays('.modal', 'Batch export');
    await press('Escape');
    check(await on('#btnExport'), 'closing Batch export should go back to its button');
    await page.focus('[data-sel="more"]');
    await press('Enter', 'End', 'ArrowUp', 'Enter');
    await page.waitForSelector('.modal');
    await press('Escape');
    check(await on('[data-sel="more"]'), 'closing it should go back to More');
    return page;
  },

  /** Edits show as a light over the faded photo, which then dissolves into the result. */
  async shimmer() {
    const page = await open();
    const gone = () => page.waitForFunction(() => !document.querySelector('.handoff'));
    await page.begin('open', 2);
    const first = await page.evaluate(async () => {
      const { E } = window.__studio;
      const steps = [0, 0].map(() => { let go; const wait = new Promise((ok) => (go = ok)); return { go, wait }; });
      window.steps = steps;
      window.edited = E.editing('Step one…', () => steps[0].wait).then(() => E.editing('Step two…', () => steps[1].wait));
      await new Promise((r) => setTimeout(r, 700));
      window.overlay = document.querySelector('#frame > .handoff');
      const at = document.querySelector('#btnExport').getBoundingClientRect();
      return {
        words: window.overlay?.innerText,
        photo: getComputedStyle(window.overlay.querySelector('canvas')).opacity,
        blocked: document.elementFromPoint(at.x + 5, at.y + 5).id,
        cover: getComputedStyle(document.querySelector('#busy')).backgroundColor,
      };
    });
    check(first.words === 'Step one…' && first.photo === '0.35', `the photo should fade under the words: ${JSON.stringify(first)}`);
    check(first.blocked === 'busy' && first.cover === 'rgba(0, 0, 0, 0)', 'the page should be blocked, but not covered');
    await page.shot('shimmer');
    const second = await page.evaluate(async () => {
      window.steps[0].go();
      await new Promise((r) => setTimeout(r, 200));
      const now = document.querySelectorAll('.handoff');
      return now.length === 1 && now[0] === window.overlay && !now[0].classList.contains('leaving') && now[0].innerText;
    });
    check(second === 'Step two…', 'steps that follow each other should share one shimmer');
    await page.evaluate(() => window.steps[1].go());
    await gone();
    check(await page.isHidden('#busy'), 'the page should respond again');

    // Expand shows the new shape at once, and goes back to the old one if it fails.
    const shape = await page.evaluate(async () => {
      const { E } = window.__studio;
      const size = () => { const { width, height } = document.querySelector('#frame').getBoundingClientRect(); return (width / height).toFixed(2); };
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = () => { throw new Error('No space'); };
      const run = E.resizeTo(1600, 900, 'expand');
      const during = size();
      await new Promise((r) => setTimeout(r, 60));
      const all = [during, size()];
      await run;
      IDBObjectStore.prototype.put = put;
      return [...all, size()].join();
    });
    check(shape === '1.00,1.78,1.00', `the canvas shape before, during and after a failed Expand: ${shape}`);
    await gone();

    // Batch: the shimmer covers each tile until its new preview is there.
    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    const tiles = await page.evaluate(async () => {
      const { makeDemoFiles } = await import('/scripts/test-photos.js');
      const { store } = window.__rePhotoroom;
      const until = async (fn) => { while (!fn()) await new Promise((r) => setTimeout(r, 10)); };
      await store.addFiles([...(await makeDemoFiles(3)), new File(['no picture'], 'broken.jpg', { type: 'image/jpeg' })]);
      await until(() => document.querySelectorAll('.tile .handoff').length >= 3);
      await until(() => document.querySelectorAll('.tile.has-preview').length === 3 && document.querySelector('.tile.failed'));
      await until(() => !document.querySelector('.handoff'));
      const [id] = Object.keys(store.project.items);
      store.redoCutouts([id]);
      await until(() => document.querySelector('.handoff'));
      const again = !!document.querySelector('.handoff canvas');
      store.undo();
      await until(() => !document.querySelector('.handoff'));
      return { again, failed: document.querySelectorAll('.tile.failed').length };
    });
    check(tiles.again, 'cutting out again should keep the picture under the light');
    check(tiles.failed === 1, 'a photo that cannot be opened should show its error');
    page.errors = page.errors.filter((e) => !/broken|decode|No space/i.test(e));
    return page;
  },

  /** While photos are cut out, their label moves through words that blur into each other. */
  async musings() {
    const page = await open();
    await page.goto(`${base}/batch.html`);
    const watch = (many) => page.evaluate(async (n) => {
      const { handoff } = await import('/js/handoff.js');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const hosts = Array.from({ length: n }, (_, i) => {
        const h = document.createElement('div');
        h.style.cssText = `position:fixed;z-index:999;left:${20 + (i % 3) * 200}px;top:${80 + Math.floor(i / 3) * 200}px;width:180px;height:180px;background:#777`;
        document.body.append(h);
        return h;
      });
      window.hands = hosts.map((h) => handoff(h, null, { label: 'Cutting out…', musing: true }));
      const labels = hosts.map((h) => h.querySelector('b'));
      const first = labels.map((b) => b.innerText);
      const b = labels[0];
      const seen = new Set();
      const widths = new Set();
      let [blur, shift, fade] = [0, 0, 1];
      const end = performance.now() + 7500;
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame);
        const st = getComputedStyle(b.firstElementChild);
        seen.add(b.innerText);
        widths.add(b.offsetWidth);
        if (performance.now() < end - 6500) continue; // the first word arrives with its label
        blur = Math.max(blur, parseFloat(st.filter.slice(5)) || 0);
        shift = Math.max(shift, Math.abs(parseFloat(st.translate.split(' ')[1]) || 0));
        fade = Math.min(fade, +st.opacity);
      }
      const name = b.ariaLabel;
      const away = hosts[1];
      away.classList.add('away');
      await sleep(300);
      const still = away.innerText;
      window.hands[2].finish();
      await sleep(3800);
      const res = { first, seen: [...seen], widths: widths.size, blur, shift, fade, name, still: away.innerText === still, left: hosts[2].childElementCount };
      window.hands.forEach((h) => h.drop());
      hosts.forEach((h) => h.remove());
      return res;
    }, many);
    const run = watch(6);
    await page.waitForFunction(() => document.querySelector('.musing .out'));
    await page.shot('musings');
    const r = await run;
    check(new Set(r.first).size === 6, `neighbours should differ: ${r.first}`);
    check(r.seen.length >= 3 && r.seen.every((w) => /^[A-Z][a-z]+…$/.test(w)), `the words should change: ${r.seen}`);
    check(r.blur > 1.5 && r.shift > 2 && r.fade < 0.2 && r.widths > 3, `the words should blur into each other: ${JSON.stringify(r)}`);
    check(r.name === 'Cutting out…', 'screen readers should hear what is going on');
    check(r.still, 'words off screen should rest');
    check(r.left === 0, 'the words should go with the light');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const calm = await watch(3);
    check(calm.seen.length >= 3 && calm.blur === 0 && calm.shift === 0 && calm.fade < 0.2, `only a fade with less motion: ${JSON.stringify(calm)}`);
    return page;
  },

  async aiService() {
    const page = await open();
    await page.begin('ai', 4);
    aiCalls = [];
    await page.click('[data-act="connect"]');
    await page.fill('#svUrl', 'http://example.com/v1');
    await page.fill('#svKey', 'test-key');
    await page.click('#svOk');
    check((await page.locator('#svError').innerText()).includes('https'), 'insecure addresses must be refused');
    await page.fill('#svUrl', `${base}/v1/`);
    await page.click('#svOk');
    check(await page.evaluate(() => !localStorage.getItem('re-photoroom.aiService')), 'the key must not be kept unless asked');
    await page.evaluate(() => {
      new MutationObserver(() => { window.waited ||= !!document.querySelector('#aiWait .handoff canvas'); }).observe(document.querySelector('#panel'), { subtree: true, childList: true });
    });
    await page.click('[data-act="aigenerate"]');
    await page.idle();
    await page.waitForSelector('[data-airesult]');
    check(await page.evaluate(() => window.waited), 'a tile should shimmer where the result will be');
    check(await page.locator('.ai-candidate').count() === 1, 'the waiting tile should become the result');
    await page.shot('ai');
    check(aiCalls[0].path === '/v1/images/edits' && aiCalls[0].auth === 'Bearer test-key' && aiCalls[0].body.includes('name="image"'), 'wrong edit request');
    await page.click('[data-airesult]');
    await page.idle();
    check((await page.doc()).layers.length === 2, 'the result was not added');
    await page.fill('#aiPrompt', 'a red chair');
    await page.click('[data-act="aiimage"]');
    await page.idle();
    check(aiCalls[1].path === '/v1/images/generations' && JSON.parse(aiCalls[1].body).prompt === 'a red chair', 'wrong generate request');
    return page;
  },

  /** Every button gives a little while it is pressed, and still works when pressed at its edge. */
  async press() {
    const page = await open();
    const { all, seen } = pressing(page);
    await all('home');
    await page.click('#btnTools');
    await page.waitForFunction(menuStill);
    await all('tools panel');
    await page.keyboard.press('Escape');
    await page.begin('blank', 0);
    await page.begin('shadows', 0);
    for (const t of ['background', 'insert', 'more', 'templates', 'resize', 'layers', 'brand', 'ai', 'animate', 'edit']) {
      await page.tab(t);
      await all(t);
      await page.shot(`press-${t}`);
    }
    await page.tab('background');
    for (const t of ['gradient', 'image', 'scenes', 'color']) {
      await page.click(`[data-bgtab="${t}"]`);
      await all(`background ${t}`);
    }

    // Right at the edge, the button shrinks away from the pointer. The click must still count.
    await page.tab('insert');
    for (const [sel, corner] of [['[data-shape]', 0], ['[data-sticker]', 0], ['[data-textstyle="1"]', 0], ['[data-textstyle="2"]', 1]]) {
      const b = await page.locator(sel).first().boundingBox();
      const before = (await page.doc()).layers.length;
      await page.mouse.move(corner ? b.x + b.width - 0.6 : b.x + 0.6, b.y + b.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(250);
      await page.mouse.up();
      await page.idle();
      check((await page.doc()).layers.length === before + 1, `a press at the edge of ${sel} was lost`);
      await page.tab('insert');
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await all('less motion', 1);
    await page.emulateMedia({ reducedMotion: null });
    for (const n of ['tool-btn', 'swatch-btn', 'more-row', 'brand', 'menu-item', 'icon-btn']) check([...seen].some((x) => x.includes(n)), `never pressed: ${n}`);
    return page;
  },

  async pressBatch() {
    const page = await open();
    const { all, seen } = pressing(page);
    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom);
    await page.evaluate(async () => window.__rePhotoroom.store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(3)));
    await page.waitForSelector('.tile-menu-btn');
    await page.waitForFunction(() => document.querySelectorAll('.tile.has-preview:not(.processing)').length === 3);
    await page.locator('.tile').first().click();
    await page.waitForTimeout(500); // the selection bar is drawn again once the photo is ready
    for (const t of await page.locator('.insp-tab').evaluateAll((l) => l.map((x) => x.dataset.tab))) {
      await page.click(`.insp-tab[data-tab="${t}"]`);
      await all(`batch ${t}`);
    }
    await page.locator('.tile-menu-btn').first().click();
    await all('batch menu');
    // The item grows its clickable area while pressed, which must not bring up scroll bars.
    const item = await page.locator('.menu-item').first().boundingBox();
    await page.mouse.move(item.x + 20, item.y + 10);
    await page.mouse.down();
    check(await page.evaluate(() => { const m = document.querySelector('.menu'); return m.offsetHeight - m.clientHeight <= 2 && m.offsetWidth - m.clientWidth <= 2; }), 'a pressed menu item should not bring up scroll bars');
    await page.mouse.move(2, 400);
    await page.mouse.up();
    await page.shot('press-batch');
    for (const n of ['tool-btn', 'swatch-btn', 'insp-tab', 'menu-item', 'tile-check', 'tile-menu-btn', 'icon-btn']) check([...seen].some((x) => x.includes(n)), `never pressed: ${n}`);
    return page;
  },
  /** Glass: the bar of phones hides nothing and its pill follows, text on it stays readable over anything, it never lies on other glass, and it is easy to hit. */
  async glassBar() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open({ ...pixel, viewport: { width: 360, height: 700 } });
    const cdp = await page.context().newCDPSession(page);
    const clear = (value) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value }] });
    await clear('no-preference'); // the computer's own setting may turn the glass off
    const bar = (sel) => page.evaluate((s) => {
      const el = document.querySelector(s);
      const r = el.getBoundingClientRect();
      const pill = getComputedStyle(el, '::before');
      const on = el.querySelector('button.active:not(:disabled)')?.getBoundingClientRect();
      const labels = [...el.querySelectorAll('span')].map((x) => x.getBoundingClientRect());
      return {
        left: r.left, right: innerWidth - r.right, under: innerHeight - r.bottom, top: r.top, filter: getComputedStyle(el).backdropFilter, shown: pill.opacity === '1',
        off: on && Math.abs(r.left + parseFloat(pill.left) + parseFloat(pill.width) * (el.style.getPropertyValue('--at') || 0) + parseFloat(pill.width) / 2 - on.left - on.width / 2),
        tight: labels.some((l, i) => l.left < (i ? labels[i - 1].right + 2 : r.left + 8) || l.right > r.right - 8),
      };
    }, sel);
    /** The lowest contrast of the labels, with this colour behind the bar. */
    const contrastOver = async (texts, colour) => {
      const marks = await page.locator(texts).evaluateAll(async (l) => {
        // The text fades back in after the last measurement. Read too early, its colour is transparent black.
        await Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished));
        return l.map((el) => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 1, ink: getComputedStyle(el).color }; });
      });
      const plate = await page.addStyleTag({ content: `body::after, .tool-stage::after { content: ""; position: fixed; inset: 0; z-index: 29; background: ${colour}; } .tool-stage::after { z-index: 0; } .glass-bar *, .tool-foot * { color: transparent !important; transition: none !important; }` });
      await page.waitForTimeout(60);
      const shot = (await page.screenshot({ scale: 'css' })).toString('base64');
      await plate.evaluate((el) => el.remove());
      return page.evaluate(async ([data, list]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d');
        c.drawImage(img, 0, 0);
        const light = (rgb) => rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        return Math.min(...list.map(({ x, y, ink }) => {
          const [a, b] = [ink.match(/[\d.]+/g).slice(0, 3).map(Number), [...c.getImageData(x, y, 1, 1).data].slice(0, 3)].map(light);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }));
      }, [shot, marks]);
    };
    /** Text must reach 4.5:1 over the hardest backgrounds. */
    const readable = async (texts) => {
      await page.waitForTimeout(400);
      for (const colour of ['#fff', '#000', '#00f', '#ff0', '#808080']) {
        const least = await contrastOver(texts, colour);
        check(least >= 4.5, `${texts} over ${colour}: ${least.toFixed(2)}`);
      }
    };
    /** No glass on other glass, and every control on it at least 44 px. */
    const wellPlaced = async (where, p = page) => {
      const [stacked, small] = await p.evaluate(async () => {
        await Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished));
        const glass = [...(document.querySelector('.tool:not(.hidden)') || document.body).querySelectorAll('*')].filter((el) => getComputedStyle(el).backdropFilter !== 'none' && el.offsetWidth && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
        const name = (el) => el.id || el.className;
        const over = (a, b) => { const [r, s] = [a, b].map((el) => el.getBoundingClientRect()); return r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1; };
        const buttons = glass.filter((el) => !el.matches('.menu, .modal')).flatMap((el) => (el.matches('button, a') ? [el] : [...el.querySelectorAll('button')])).filter((b) => b.offsetWidth);
        return [
          glass.flatMap((a, i) => glass.slice(i + 1).filter((b) => over(a, b)).map((b) => `${name(a)} and ${name(b)}`)),
          buttons.map((b) => [b, b.getBoundingClientRect()]).filter(([, r]) => r.width < 43.9 || r.height < 43.9).map(([b, r]) => `${name(b)} ${r.width}x${r.height}`),
        ];
      });
      check(!stacked.length, `${where}: glass on glass: ${stacked}`);
      check(!small.length, `${where}: too small to tap: ${small}`);
    };
    const floats = async (where, sel) => {
      const b = await bar(sel);
      check(b.left >= 12 && Math.abs(b.left - b.right) < 1 && b.under >= 12 && b.filter !== 'none', `${where}: the bar should float: ${JSON.stringify(b)}`);
      check((sel === '#tabbar' ? !b.shown : b.shown && b.off < 1) && !b.tight, `${where}: the pill or the labels are off: ${JSON.stringify(b)}`);
      return b;
    };

    await page.begin('blank', 0);
    await page.begin('shadows', 0);
    await page.evaluate(() => { window.first = document.querySelector('#rail button'); });
    for (const t of ['background', 'insert', 'more', 'templates', 'resize', 'layers', 'brand', 'ai', 'animate', 'edit']) {
      await page.tab(t);
      await page.waitForTimeout(600); // the pill slides, and the bar may have to grow again
      const b = await floats(t, '#rail');
      const last = await page.evaluate(() => { const p = document.querySelector('#panel'); p.scrollTop = p.scrollHeight; return p.lastElementChild.getBoundingClientRect().bottom; });
      check(last <= b.top, `${t}: the bar covers the end of the panel (${last} > ${b.top})`);
    }
    check(await page.evaluate(() => window.first === document.querySelector('#rail button')), 'the buttons should stay, or the pill cannot slide');
    // It shrinks to its icons on the way down, and grows on the way up.
    const wheel = (by) => page.evaluate((y) => { document.querySelector('#panel').scrollTop += y; }, by);
    const width = async () => { await page.waitForTimeout(600); return (await page.locator('#rail').boundingBox()).width; };
    await wheel(-9999);
    const full = await width();
    await wheel(120);
    const compact = await width();
    check(compact < full - 15 && await page.locator('#rail.compact span').first().evaluate((el) => getComputedStyle(el).opacity === '0'), `the bar should shrink: ${full} to ${compact}`);
    await wellPlaced('shrunk bar');
    await wheel(-30);
    check(Math.abs(await width() - full) < 1, 'the bar should grow again on the way up');
    await wheel(120);
    await page.keyboard.press('Tab');
    await page.locator('#rail button').first().focus();
    check(Math.abs(await width() - full) < 1, 'the bar should grow for the keyboard');
    await page.evaluate(() => document.activeElement.blur());
    await readable('#rail span');
    await wellPlaced('editor');
    await page.shot('glass-editor');
    // The photo tools float too: the photo rests above their controls, and takes the taps between them.
    const tool = async (act) => {
      await page.locator(`[data-act="${act}"]`).tap();
      await page.waitForSelector('.tool-stage > canvas');
      for (const mode of await page.locator('.tool-foot .glass-bar button').all()) {
        await mode.tap();
        await page.waitForTimeout(600); // the pill slides
        const name = `${act}, ${await mode.innerText()}`;
        await floats(name, '.tool-foot .glass-bar');
        await wellPlaced(name);
        const room = await page.evaluate(() => {
          const [photo, foot] = ['.tool-stage > canvas', '.tool-foot'].map((s) => document.querySelector(s).getBoundingClientRect());
          return { under: foot.top - photo.bottom, free: !!document.elementFromPoint(4, foot.top + 20).closest('.tool-stage') };
        });
        check(room.under >= 0 && room.free && await mode.getAttribute('aria-pressed') === 'true', `${name}: the controls are in the way: ${JSON.stringify(room)}`);
      }
    };
    await tool('cutout');
    await page.tap('[data-mode="erase"]');
    // Fix cut-out shows only what does something now, and the photo stays where it is.
    const shows = async (where, ...names) => {
      await page.waitForTimeout(500);
      const seen = (await page.locator('.tool button:visible').allInnerTexts()).map((x) => x.trim());
      check(seen.join() === names.join(), `${where} shows ${seen}`);
      check((await page.locator('.tool-stage > canvas').boundingBox()).y === rest, `${where}: the photo jumped`);
      await wellPlaced(where);
    };
    const rest = (await page.locator('.tool-stage > canvas').boundingBox()).y;
    const always = ['Brush', 'Erase', 'Restore', 'Reset'];
    await shows('start', 'Cancel', 'Done', ...always);
    await readable('.tool-foot :is(.tool-status, .glass-bar span)');
    await page.shot('glass-tool');
    await page.tap('#tBrush');
    await shows('brush', 'Cancel', 'Done', ...always);
    check(await page.isVisible('#tSize') && await page.getAttribute('#tBrush', 'aria-expanded') === 'true', 'the brush should open');
    await readable('.tool-foot :is(.tool-slider, #tReset)');
    await page.tap('#tReset');
    await shows('menu', 'Cancel', 'Done', ...always, 'Automatic cut-out', 'Whole photo');
    await readable('.tool .menu-item span');
    check(await page.evaluate(() => window.__studio.goBack()) && await page.isVisible('#tool'), 'Back should close only the menu');
    await page.waitForSelector('.tool .menu', { state: 'detached' });
    await page.tap('#tReset');
    await page.tap('.menu-item:has-text("Whole photo")');
    await shows('undo', 'Cancel', '', 'Done', ...always);
    await page.tap('#tool [data-t="undo"]');
    await shows('undone', 'Cancel', 'Done', ...always);
    await page.tap('#tBrush');
    check(!(await page.innerText('.tool-status')), 'the hint should be gone after the first action');
    await page.tap('[data-t="cancel"]');
    await tool('crop');
    await page.tap('[data-t="cancel"]');
    await clear('reduce');
    check((await bar('#rail')).filter === 'none', 'less transparency should give a solid bar');
    await clear('no-preference');
    await page.setViewportSize({ width: 740, height: 360 });
    const side = await bar('#rail');
    check(side.left === 0 && side.under === 0 && side.filter === 'none', `on its side, the phone should have the solid bar: ${JSON.stringify(side)}`);
    await page.setViewportSize({ width: 360, height: 700 });

    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => window.__rePhotoroom.store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(6)));
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 6);
    const { top } = await floats('batch', '#tabbar');
    const end = await page.evaluate(() => { const g = document.querySelector('.grid-scroll'); g.scrollTop = g.scrollHeight; return Math.max(...[...document.querySelectorAll('.tile')].map((t) => t.getBoundingClientRect().bottom)); });
    check(end <= top, `the bar covers the last photo (${end} > ${top})`);

    // The boxes that float over the page are glass too. A dialog fades by itself: a fading parent would switch its blur off.
    const glass = (sel) => page.evaluate((s) => { const el = document.querySelector(s); return /blur|url/.test(getComputedStyle(el).backdropFilter) && getComputedStyle(el.parentElement).opacity === '1'; }, sel);
    await page.tap('[data-tabbar="export"]');
    check(await glass('.modal'), 'a dialog should be glass, also while it fades in');
    await wellPlaced('dialog');
    await page.keyboard.press('Escape');
    await page.evaluate(async () => (await import('./js/menu.js')).openMenu(document.querySelector('#btnUndo'), [{ label: 'One', icon: 'close', action() {} }]));
    check(await glass('.menu'), 'a menu should be glass');
    await wellPlaced('menu');
    await clear('reduce');
    check(!(await glass('.menu')), 'less transparency should give a solid menu');
    await clear('no-preference');
    await page.keyboard.press('Escape');

    await page.tap('[data-tabbar="select"]');
    await page.locator('.tile').last().tap();
    await floats('photo selected', '#tabbar');
    const scrollTo = (y) => page.evaluate((to) => { document.querySelector('.grid-scroll').scrollTop = to; }, y);
    await scrollTo(0); // the bar grows, as its labels are hidden while it is small
    await page.waitForTimeout(600);
    check(await page.isHidden('#tabbar.compact'), 'the bar should have its labels at the top of the list');
    await readable('#tabbar span');
    await scrollTo(9999);
    await wellPlaced('photo selected');
    await page.shot('glass-batch');
    // The menu of the last photo must not lie on the bar.
    await page.tap('#btnSelClose');
    await page.locator('.tile-menu-btn').last().tap();
    await wellPlaced('menu of the last photo');
    await page.keyboard.press('Escape');

    const desk = await open();
    await desk.begin('shadows', 0);
    await wellPlaced('computer, editor', desk);
    await desk.click('#btnExport');
    await wellPlaced('computer, dialog', desk);
    await batchOf(desk, 6);
    await desk.locator('.tile').first().click();
    await wellPlaced('computer, batch', desk);
    check(!desk.errors.length, `console: ${desk.errors.join(' | ')}`);
    await desk.context().close();
    return page;
  },
  /** Menus grow out of their button, settle beside it and shrink back into it. */
  async menus() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    /** Presses a button and holds its menu at `ms`. Returns the boxes of the menu, its first item and the button. */
    const press = (sel, ms) => page.evaluate(([s, t]) => {
      const button = document.querySelector(s);
      button.click();
      const menu = document.querySelector('.menu');
      window.held = menu.getAnimations({ subtree: true });
      for (const a of window.held) { a.pause(); a.currentTime = t; }
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
      return { menu: box(menu), item: box(menu.querySelector('.menu-item')), button: box(button), room: innerWidth, moves: window.held.map((a) => a.transitionProperty) };
    }, [sel, ms]);
    const settle = async (left) => {
      await page.evaluate(() => window.held.forEach((a) => a.finish()));
      await page.waitForFunction((n) => document.querySelectorAll('.menu').length === n && [...document.querySelectorAll('.menu')].every((m) => !m.getAnimations().length), left, { timeout: 3000 });
    };
    const near = (a, b, by = 1) => a.every((v, i) => Math.abs(v - b[i]) <= by);
    const count = () => page.evaluate(() => window.__rePhotoroom.store.itemCount);
    const morphs = async (name, sel) => {
      const start = await press(sel, 0);
      check(start.moves.sort().join() === 'opacity,scale', `${name}: anything else is drawn again for every frame: ${start.moves}`);
      const [x, y] = [0, 1].map((i) => start.button[i] + start.button[i + 2] / 2);
      check(start.menu[0] <= x && start.menu[0] + start.menu[2] >= x && Math.min(Math.abs(start.menu[1] - y), Math.abs(start.menu[1] + start.menu[3] - y)) < start.button[3] / 2 + 8, `${name}: should start at its button: ${JSON.stringify(start)}`);
      await settle(1);
      const end = await page.evaluate(() => { const r = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }; return { menu: r(document.querySelector('.menu')), item: r(document.querySelector('.menu-item')) }; });
      const [, top, , height] = start.button;
      const gap = end.menu[1] > top ? end.menu[1] - top - height : top - end.menu[1] - end.menu[3];
      check(Math.abs(gap - 6) <= 1, `${name}: should settle beside its button, not ${gap}px away`);
      check(end.menu[0] >= 7 && end.menu[0] + end.menu[2] <= start.room - 7, `${name}: should stay on screen`);
      check(start.menu[3] < end.menu[3] * 0.4, `${name}: should start small: ${start.menu}`);
      await page.shot(`menu-${name}`);
      const back = await press(sel, 75);
      check(back.menu[3] < end.menu[3] * 0.8, `${name}: a second press should shrink it: ${JSON.stringify(back)}`);
      await settle(0);
      return end.menu[1] > top;
    };

    await page.begin('shadows');
    await page.tab('edit');
    await morphs('layer', '[data-menu="style"]');
    await page.click('#btnHome');
    await page.waitForSelector('[data-dmenu]');
    await morphs('design', '[data-dmenu]');
    await page.tap('[data-dmenu]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.menu', { state: 'detached' });

    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => window.__rePhotoroom.store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(3)));
    await page.waitForFunction(() => document.querySelectorAll('.tile.has-preview:not(.processing)').length === 3);
    check(await morphs('photo', '.tile-menu-btn'), 'the menu of a photo at the top should open below it');
    await morphs('section', '[data-action="section-more"]');
    await morphs('add', '[data-tabbar="add"]');
    await page.tap('[data-tabbar="select"]');
    await page.locator('.tile').first().tap();
    const more = '[data-tabbar="more"]';
    check(!(await morphs('more', more)), 'More should open above the bar');

    // Real taps: the second one closes it, also on the way, and never lands on an item.
    const at = await page.locator(more).boundingBox();
    const tap = () => page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    for (const wait of [0, 60, 400]) {
      await tap();
      await page.waitForTimeout(wait);
      await tap();
      await page.waitForFunction(() => !document.querySelector('.menu'), null, { timeout: 3000 });
      check(await count() === 3 && await page.isVisible(more), `a second tap after ${wait} ms should only close the menu`);
    }
    await tap();
    await page.tap('.menu-item:has-text("Copy look")');
    await page.waitForFunction(() => !document.querySelector('.menu'), null, { timeout: 3000 });

    // Without its button there is nothing to shrink into.
    await press(more, 0);
    await settle(1);
    const [was, now, rest] = await page.evaluate((s) => {
      const menu = document.querySelector('.menu');
      const height = menu.offsetHeight;
      document.querySelector(s).style.display = 'none';
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      window.held = menu.getAnimations({ subtree: true });
      for (const a of window.held) { a.pause(); a.currentTime = 75; }
      return [height, menu.offsetHeight, +getComputedStyle(menu).opacity];
    }, more);
    check(was === now && rest < 1, `without its button it should only fade: ${[was, now, rest]}`);
    await settle(0);
    await page.evaluate((s) => { document.querySelector(s).style.display = ''; }, more);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const calm = await press(more, 20);
    check(calm.menu[1] + calm.menu[3] <= calm.button[1], `no growing with less motion: ${calm.menu}`);
    await settle(1);
    const gone = await press(more, 75);
    check(near(gone.menu, calm.menu), `no shrinking with less motion: ${gone.menu}`);
    await settle(0);
    await page.emulateMedia({ reducedMotion: null });

    await tap();
    await page.tap('.menu-item.danger');
    await page.waitForFunction(() => !document.querySelector('.menu'), null, { timeout: 3000 });
    check(await count() === 2, 'Delete should still work');
    return page;
  },
  async phone() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    await page.shot('phone-home');
    await page.fits('phone home');
    const top = async (where) => {
      for (const colorScheme of ['dark', 'light']) { // the app stays light on a dark device
        await page.emulateMedia({ colorScheme });
        const got = await page.evaluate(topEdge);
        check(got === 'rgb(240, 240, 240)', `${where}, ${colorScheme}: ${got}`);
      }
    };
    await top('home');
    await page.evaluate(() => document.querySelector('#home').scrollTo(0, 200));
    await top('home, scrolled');
    await toolsPanel(page, 'phone');
    for (const [name, viewport] of [['small phone', { width: 320, height: 568 }], ['phone on its side', { width: 844, height: 390 }]]) {
      const other = await open({ ...pixel, viewport });
      await toolsPanel(other, name);
      await other.context().close();
    }
    await page.begin('shadows', 0);
    await page.shot('phone-editor');
    await page.fits('phone editor');
    await top('editor');
    check(await page.isVisible('#btnExport'), 'Export must be reachable on a phone');
    const rail = await page.evaluate(() => { const r = document.querySelector('#rail'); return [r.children.length, r.scrollWidth <= r.clientWidth]; });
    check(rail[0] === 5 && rail[1], `all five tabs should fit: ${rail}`);
    check(await page.isVisible('#docName'), 'the design name should show on a phone');
    for (const t of ['background', 'insert', 'more', 'templates', 'resize', 'layers', 'brand', 'ai', 'animate', 'edit']) {
      await page.tab(t);
      await page.waitForTimeout(100);
      const over = await page.evaluate(() => { const p = document.querySelector('#panel'); return p.scrollWidth - p.clientWidth; });
      check(over <= 1, `${t} panel is ${over}px too wide`);
    }
    // Pinch with two fingers scales the selected layer.
    const a = await page.layer();
    const s = await page.locator('#stage').boundingBox();
    const [cx, cy] = [s.x + s.width / 2, s.y + s.height / 2];
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, d) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: d ? [{ x: cx - d, y: cy, id: 0 }, { x: cx + d, y: cy, id: 1 }] : [] });
    await touch('touchStart', 60);
    for (const d of [55, 48, 40, 30]) await touch('touchMove', d);
    await touch('touchEnd');
    const b = await page.layer();
    check(b.w < a.w * 0.7, `pinch did not scale (${a.w} to ${b.w})`);
    await page.locator('[data-act="cutout"]').tap();
    await page.shot('phone-cutout');
    await page.fits('phone tool');
    await top('tool');
    await page.evaluate(() => window.__studio.goBack());
    await page.waitForSelector('#tool', { state: 'hidden' });
    return page;
  },

  /** Rubber banding: a list gives a little past its end and springs back, on both ends. */
  /** The row of photos on the home screen loses its backgrounds once, when it comes into view. */
  async tiles() {
    const page = await open({ viewport: { width: 1366, height: 420 } }); // too low for the row, so it has to wait
    const states = () => page.evaluate(() => document.querySelector('.tiles').getAnimations({ subtree: true }).map((a) => a.playState).join());
    const messy = () => page.evaluate(() => [...document.querySelectorAll('.tiles i')].filter((i) => i.getBoundingClientRect().left < i.parentElement.getBoundingClientRect().right - 1).length);
    await page.waitForTimeout(400);
    check(await states() === Array(8).fill('paused').join() && await messy() === 4, `out of view the row should wait: ${await states()}`);
    await page.shot('tiles-messy');
    await page.setViewportSize({ width: 1366, height: 820 });
    await page.waitForFunction(() => document.querySelector('.tiles.clean'));
    await page.waitForTimeout(1300);
    await page.shot('tiles-half');
    await page.waitForFunction(() => !document.querySelector('.tiles').getAnimations({ subtree: true }).length);
    check(await messy() === 0, 'every photo should end up clean');
    await page.shot('tiles-clean');
    check(await page.evaluate(() => Promise.all(['before', 'products'].map(async (n) => (await fetch(`icons/tiles-${n}.webp`)).ok))).then((ok) => ok.every(Boolean)), 'both pictures should be there');

    await page.begin('shadows', 0);
    await page.click('#btnHome');
    await page.waitForSelector('[data-dmenu]');
    check((await states()).startsWith('running'), 'it should play when Home opens again');
    await page.click('[data-dmenu]');
    await page.click('.menu-item:has-text("Duplicate")');
    await page.waitForFunction(() => document.querySelectorAll('[data-dmenu]').length === 2);
    check(await states() === '' && await messy() === 0, 'a change in the list should not play it again');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    check(await states() === '' && await messy() === 0, 'with less motion only the clean photos should show');
    return page;
  },
  async rubber() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    const { cdp, touch, at, settle, pull, scroll } = await pulling(page);
    await pull('home, top', '.home-inner', [200, 300], [0, 300], { slop: 2 });
    await scroll('#home', 9999);
    await pull('home, bottom', '.home-inner', [200, 600], [0, -300], { slop: 2 });
    // One swipe that scrolls to the end and carries on.
    await page.evaluate(() => { const h = document.querySelector('#home'); h.scrollTop = 100; });
    await touch('touchStart', [200, 300]);
    for (let i = 1; i <= 20; i++) await touch('touchMove', [200, 300 + i * 18]);
    const joined = await page.evaluate(() => [document.querySelector('#home').scrollTop, parseFloat(document.querySelector('.home-inner').style.translate.split(' ')[1])]);
    check(joined[0] === 0 && joined[1] > 20 && joined[1] < 64, `a swipe past the top: ${joined}`);
    // Caught on its way back, it stays under the finger.
    await touch('touchEnd');
    await page.waitForTimeout(70);
    await touch('touchStart', [200, 300]);
    const caught = [];
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(40);
      caught.push((await at('.home-inner'))[1]);
    }
    check(new Set(caught).size === 1, `a finger should hold the list: ${caught}`);
    await touch('touchEnd');
    await settle('.home-inner');
    check(await page.evaluate(() => !document.querySelector('.home-inner').style.translate), 'nothing should be left on the list');
    // A flick that rolls into the end. From 235 px it gets there in the first frame after the finger left.
    await page.evaluate(() => { document.querySelector('.home-inner').style.paddingBottom = '600px'; }); // an empty home screen is too short for this
    for (const room of [250, 235]) {
      await page.evaluate((left) => { const h = document.querySelector('#home'); h.scrollTop = h.scrollHeight - h.clientHeight - left; }, room);
      await page.waitForTimeout(200);
      const rolled = page.evaluate(() => new Promise((done) => {
        const el = document.querySelector('.home-inner');
        const all = [];
        const until = performance.now() + 2500;
        requestAnimationFrame(function step() {
          all.push(parseFloat(el.style.translate.split(' ')[1]) || 0);
          if (performance.now() < until) requestAnimationFrame(step);
          else done(all);
        });
      }));
      await touch('touchStart', [200, 700]);
      for (let i = 1; i <= 8; i++) {
        await page.waitForTimeout(14);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 700 - i * 30 }] });
      }
      await touch('touchEnd');
      const roll = await rolled;
      check(Math.min(...roll) < -3 && Math.min(...roll) > -26 && Math.max(...roll) <= 0 && !roll.at(-1), `a flick into the end, ${room} px away: ${Math.min(...roll)} to ${Math.max(...roll)}`);
    }

    // The editor: its panel, a sideways row, and the picture itself.
    await page.begin('remove', 3);
    await page.evaluate(async () => {
      const { rememberBackground } = await import('./js/ai.js');
      for (let i = 0; i < 12; i++) {
        const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
        const x = c.getContext('2d');
        x.fillStyle = `hsl(${i * 30} 40% 60%)`;
        x.fillRect(0, 0, 64, 64);
        rememberBackground({ id: `scene${i}`, prompt: `scene ${i}`, dataUrl: c.toDataURL() });
      }
    });
    await page.tab('background');
    await page.click('[data-bgtab="scenes"]');
    await page.waitForSelector('.recent-row');
    const panel = await page.locator('#panel').boundingBox();
    await scroll('#panel', 0);
    await pull('panel, top', '#panel > :first-child', [200, panel.y + 40], [0, 260], { slop: 2 });
    // The panel can be drawn again under the finger.
    await touch('touchStart', [200, panel.y + 40]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [200, panel.y + 40 + i * 15]);
    await page.evaluate(async () => (await import('./js/studio/panels.js')).renderPanel());
    await touch('touchEnd');
    await page.waitForTimeout(700);
    check(await page.evaluate(() => [...document.querySelector('#panel').children].every((c) => !c.style.translate)), 'a panel drawn again during a pull stayed off');
    await page.locator('.recent-row').scrollIntoViewIfNeeded();
    const row = await page.locator('.recent-row').boundingBox();
    if (await page.evaluate(() => { const r = document.querySelector('.recent-row'); return r.scrollWidth > r.clientWidth + 1; })) {
      await pull('recent row, start', '.recent-row > :first-child', [row.x + 40, row.y + 25], [280, 0], { slop: 3 });
      await scroll('.recent-row', 9999);
      await pull('recent row, end', '.recent-row > :first-child', [row.x + 340, row.y + 25], [-280, 0], { slop: 3 });
    } else check(false, 'the recent row should overflow in this test');
    // A value slider at the top of a panel moves the value, not the panel.
    await page.evaluate(() => window.__studio.E.select(window.__studio.ed.doc.layers.at(-1).id));
    await page.tab('edit');
    await page.evaluate(() => { for (const d of document.querySelectorAll('#panel details')) d.open = true; });
    const range = await page.evaluate(() => {
      const p = document.querySelector('#panel');
      const r = p.querySelector('input[type=range]');
      p.scrollTop = 0;
      const b = r.getBoundingClientRect();
      return { x: b.left, y: b.top + b.height / 2, w: b.width, seen: b.bottom < p.getBoundingClientRect().bottom };
    });
    if (range.seen) {
      await touch('touchStart', [range.x + 20, range.y]);
      for (let i = 1; i <= 10; i++) await touch('touchMove', [range.x + 20 + i * 15, range.y + i * 3]);
      check(await page.evaluate(() => [...document.querySelector('#panel').children].every((c) => !c.style.translate)), 'a value slider pulled the panel');
      await touch('touchEnd');
    }
    // With Reduce Motion, everything stops at its end.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => { document.querySelector('#panel').scrollTop = 0; });
    const first = await at('#panel > :first-child');
    await touch('touchStart', [200, panel.y + 40]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [200, panel.y + 40 + i * 25]);
    check(String(await at('#panel > :first-child')) === String(first), 'Reduce Motion should keep a list still');
    await touch('touchEnd');
    return page;
  },

  /** The same for a picture that is dragged around, by touch and by mouse. */
  async rubberPhoto() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    const { touch, band, settle, pull } = await pulling(page);
    await page.begin('remove', 3);
    const s = await page.locator('#stage').boundingBox();
    const lock = (on) => page.evaluate((v) => { const { E, ed } = window.__studio; E.select(null); for (const l of ed.doc.layers) l.locked = v; }, on);
    await lock(true); // two fingers on an object scale it instead
    /** Leaves the picture against its limits, to pull from there. */
    const corner = (sign) => page.evaluate((v) => { const { ed } = window.__studio; ed.px = ed.py = v * 9999; window.__studio.E.layoutStage(); return [ed.px, ed.py]; }, sign);
    for (const [name, sign] of [['bottom right', 1], ['top left', -1]]) {
      const limit = await corner(sign);
      check(limit[0] * sign > 10 && Number.isFinite(limit[0]), `limit: ${limit}`);
      const mid = [s.x + s.width / 2 - 30, s.y + s.height / 2];
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        await pull(`canvas, ${name}, ${dx ? 'sideways' : 'up and down'}`, '#frame', mid, [dx * sign * 140, dy * sign * 140], { slop: 3, fingers: dx ? 2 : 1 });
        const kept = await page.evaluate(() => [window.__studio.ed.px, window.__studio.ed.py]);
        check(Math.abs(kept[0] - limit[0]) < 0.01 && Math.abs(kept[1] - limit[1]) < 0.01, `the canvas should rest at its limit: ${kept}, not ${limit}`);
      }
    }
    // A photo tool, with two fingers.
    await page.waitForTimeout(1200); // Chrome ignores a tap right after a series of touches
    await lock(false);
    await page.evaluate(() => window.__studio.E.select(window.__studio.ed.doc.layers.at(-1).id));
    await page.tab('edit');
    await page.locator('[data-act="cutout"]').tap();
    await page.waitForSelector('.tool-stage > canvas');
    await page.waitForTimeout(500);
    const t = await page.locator('.tool-stage').boundingBox();
    const [tx, ty] = [t.x + t.width / 2 - 30, t.y + t.height / 2];
    // One finger paints. When a second one follows, it was a pinch, so that stroke goes again.
    const undo = () => page.isEnabled('#tool [data-t="undo"]');
    await touch('touchStart', [tx, ty]);
    await touch('touchMove', [tx + 8, ty]);
    check(!(await undo()), 'a finger that shakes should not paint');
    await touch('touchMove', [tx + 40, ty]);
    check(await undo(), 'one finger should paint');
    await touch('touchStart', [tx + 40, ty], [tx + 100, ty]);
    check(!(await undo()), 'a pinch should leave no stroke');
    await touch('touchEnd');
    await touch('touchStart', [tx, ty], [tx + 60, ty]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [tx, ty + i * 14], [tx + 60, ty + i * 14]);
    await touch('touchEnd'); // now against its limit
    await settle('.tool-stage > canvas');
    await pull('photo tool', '.tool-stage > canvas', [tx, ty], [0, 200], { slop: 3, fingers: 2 });
    await page.evaluate(() => window.__studio.goBack());
    await page.waitForSelector('#tool', { state: 'hidden' });

    // The mouse pulls the canvas too, and a wheel still stops at the end.
    const desk = await open();
    await desk.begin('remove', 3);
    const d = await desk.evaluate(async () => { const { left: x, top: y } = (await import('./js/util.js')).roomIn(document.querySelector('#stage')); return { x, y }; }); // clear of the bars
    const where = () => desk.evaluate(() => { const r = document.querySelector('#frame').getBoundingClientRect(); return [r.left, r.top]; });
    await desk.mouse.move(d.x + 8, d.y + 8);
    for (let i = 0; i < 4; i++) await desk.mouse.wheel(-2000, 0);
    await desk.waitForTimeout(100);
    const edge = await where();
    await desk.mouse.wheel(-500, 0);
    await desk.waitForTimeout(100);
    check(String(await where()) === String(edge), 'the wheel should stop at the end');
    await desk.mouse.down();
    await desk.mouse.move(d.x + 312, d.y + 8, { steps: 10 });
    const pulled = (await where())[0] - edge[0];
    check(Math.abs(pulled - band(304)) < 1, `the mouse should pull the canvas ${band(304)} px, not ${pulled}`);
    await desk.mouse.up();
    await desk.waitForTimeout(700);
    check(Math.abs((await where())[0] - edge[0]) < 0.01, 'the canvas should spring back after the mouse');
    check(!desk.errors.length, `console: ${desk.errors.join(' | ')}`);
    await desk.context().close();
    return page;
  },

  /** Cut-out models get several threads once sw.js is in charge of the page. */
  async threads() {
    const page = await open();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    await page.evaluate(async () => {
      const { findSubject } = await import('./js/matte.js');
      const { alpha } = await findSubject((ctx, side) => { ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, side, side); ctx.fillStyle = '#a22'; ctx.fillRect(side / 4, side / 4, side / 2, side / 2); });
      window.middle = alpha[alpha.length / 2 + Math.sqrt(alpha.length) / 2];
    });
    check(await page.evaluate(() => window.middle) > 200, 'the model did not find the subject');
    const threads = await page.workers().find((w) => w.url().includes('matte-worker')).evaluate(async () => (await import(new URL('./model-loader.js', location.href).href)).ort.env.wasm.numThreads);
    const want = await page.evaluate(() => Math.max(1, Math.min(8, Math.floor(navigator.hardwareConcurrency / 2))));
    check(threads === want, `the model runs on ${threads} threads instead of ${want}`);
    return page;
  },

  /** Enhance goes on with the processor when the graphics card stops or calculates wrongly, and looks the same. */
  async gpuTrouble() {
    const run = async (change) => {
      const page = await open({ viewport: { width: 1366, height: 820 }, serviceWorkers: 'block' });
      page.errors = [];
      page.notes = [];
      page.on('console', (m) => page.notes.push(m.text()));
      await page.route('**/enhance-worker.js', async (route) => {
        const body = change((await readFile('js/studio/enhance-worker.js', 'utf8')));
        await route.fulfill({ body, contentType: 'text/javascript' });
      });
      page.pixels = await page.evaluate(async () => {
        const { enhancePhoto } = await import('./js/studio/enhance.js');
        const { makeCanvas } = await import('./js/studio/fx.js');
        const src = makeCanvas(400, 320);
        const x = src.getContext('2d');
        x.fillStyle = '#e9e4da';
        x.fillRect(0, 0, 400, 320);
        x.fillStyle = '#20253a';
        x.font = '800 90px Arial';
        x.fillText('STAR 7', 40, 190);
        const out = makeCanvas(800, 640);
        await enhancePhoto(src, out, () => {}, new AbortController().signal);
        return [...out.getContext('2d').getImageData(0, 0, 800, 640).data.filter((v, i) => i % 41 === 0)];
      });
      return page;
    };
    const plain = await run((js) => js);
    const usesGpu = await plain.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter();
      return !!a && !(a.info?.isFallbackAdapter ?? a.isFallbackAdapter);
    });
    if (!usesGpu) {
      console.log('  gpuTrouble skipped: no graphics card here');
      plain.errors = []; // Chrome warns about looking for one
      return plain;
    }
    const swap = (js, a, b) => {
      check(js.includes(a), `enhance-worker.js changed: ${a}`);
      return js.replace(a, b);
    };
    const trouble = {
      lost: [(js) => `${js}
        const answer = self.onmessage;
        let onGpu = false;
        let tiles = 0;
        self.onmessage = async (e) => {
          if (e.data.start) onGpu = e.data.gpu;
          else if (onGpu && ++tiles === 3) (await ort.env.webgpu.device).destroy();
          return answer(e);
        };`, /goes on without the graphics card/],
      wrong: [(js) => swap(js, 'off / v.length < 0.05', 'false'), /cannot use the graphics card/],
    };
    for (const [name, [change, note]] of Object.entries(trouble)) {
      const page = await run(change);
      const far = page.pixels.reduce((m, v, i) => Math.max(m, Math.abs(v - plain.pixels[i])), 0);
      check(page.notes.some((n) => note.test(n)), `${name}: the graphics card was still used: ${page.notes}`);
      check(far <= 3, `${name}: the photo looks different (${far})`);
      await page.context().close();
    }
    return plain;
  },

  /** A fast graphics card enhances large photos at their full size, a slow one a reduced copy. */
  async enhanceLimit() {
    for (const [ms, tiles] of [[1, 48], [1e6, 35]]) {
      const page = await open({ viewport: { width: 1366, height: 820 }, serviceWorkers: 'block' });
      page.errors = []; // the blocked service worker
      await page.route('**/enhance-worker.js', async (route) => {
        const js = await readFile('js/studio/enhance-worker.js', 'utf8');
        check(js.includes('ms: performance.now() - began'), 'enhance-worker.js changed');
        await route.fulfill({ body: js.replace('ms: performance.now() - began', `ms: ${ms}`), contentType: 'text/javascript' });
      });
      const got = await page.evaluate(async () => {
        const a = await navigator.gpu?.requestAdapter();
        if (!a || (a.info?.isFallbackAdapter ?? a.isFallbackAdapter)) return null;
        const { enhancePhoto } = await import('./js/studio/enhance.js');
        const { makeCanvas } = await import('./js/studio/fx.js');
        let total;
        await enhancePhoto(makeCanvas(1200, 900), makeCanvas(2048, 1536), (p) => (total = p.total), new AbortController().signal);
        return total;
      });
      if (got === null) {
        console.log('  enhanceLimit skipped: no graphics card here');
        page.errors = [];
        return page;
      }
      check(got === tiles, `${got} tiles instead of ${tiles} at ${ms} ms each`);
      if (ms > 1) return page;
      await page.context().close();
    }
  },

  /** AI enhance: better than resampling, no seams, keeps transparency, can be cancelled. */
  async aiEnhance() {
    const page = await open();
    const r = await page.evaluate(async () => {
      const { enhancePhoto, enhancedSize } = await import('./js/studio/enhance.js');
      const { copyCanvas, makeCanvas } = await import('./js/studio/fx.js');
      const sharp = makeCanvas(800, 640);
      const x = sharp.getContext('2d');
      x.fillStyle = '#e9e4da';
      x.fillRect(0, 0, 800, 640);
      x.fillStyle = '#20253a';
      x.beginPath();
      x.arc(400, 320, 250, 0, 7);
      x.fill();
      x.fillStyle = '#f3c33c';
      x.font = '800 130px Arial';
      x.textAlign = 'center';
      x.fillText('STAR 7', 400, 365);
      const low = copyCanvas(sharp, 400, 320);
      const out = makeCanvas(800, 640);
      const steps = [];
      const t = performance.now();
      await enhancePhoto(low, out, (p) => steps.push(p), new AbortController().signal);
      const ms = performance.now() - t;
      const px = (c, w = 800, h = 640) => c.getContext('2d').getImageData(0, 0, w, h).data;
      const ref = px(sharp);
      const err = (c) => px(c).reduce((n, v, i) => n + (v - ref[i]) ** 2, 0) / ref.length;
      // Tile borders lie on flat backdrop at the top: any seam would show there.
      const flat = out.getContext('2d').getImageData(20, 8, 760, 20).data;
      let lo = 255;
      let hi = 0;
      for (let i = 0; i < flat.length; i += 4) {
        lo = Math.min(lo, flat[i]);
        hi = Math.max(hi, flat[i]);
      }
      // A cut-out: a light disc on nothing must not get a dark rim.
      const disc = makeCanvas(160, 160);
      const d = disc.getContext('2d');
      d.fillStyle = '#f0e8d8';
      d.arc(80, 80, 50, 0, 7);
      d.fill();
      const cut = makeCanvas(320, 320);
      await enhancePhoto(disc, cut, () => {}, new AbortController().signal);
      const c = px(cut, 320, 320);
      let darkest = 255;
      for (let i = 0; i < c.length; i += 4) if (c[i + 3] > 128) darkest = Math.min(darkest, c[i]);
      return { ms, ai: err(out), plain: err(copyCanvas(low, 800, 640)), range: hi - lo, last: steps.at(-1), corner: c[3], darkest, sizes: [enhancedSize(600, 400), enhancedSize(1536, 2048), enhancedSize(3000, 2000)], url: out.toDataURL() };
    });
    if (SHOTS) await writeFile(join(SHOTS, 'enhanced.png'), Buffer.from(r.url.split(',')[1], 'base64'));
    console.log(`  enhance: error ${r.ai.toFixed(1)}, resampled ${r.plain.toFixed(1)}; ${Math.round(r.ms)} ms`);
    check(r.ai < r.plain * 0.7, 'AI enhance is no better than resampling');
    check(r.range < 6, `seams between tiles (${r.range})`);
    check(r.last.done === r.last.total, 'some tiles are missing');
    check(r.corner === 0 && r.darkest > 200, `cut-out: corner ${r.corner}, rim ${r.darkest}`);
    check(JSON.stringify(r.sizes.map((s) => s.w)) === '[1200,1536,3000]', `sizes ${JSON.stringify(r.sizes)}`);

    // Through the interface: cancel, then run it, compare and apply.
    const small = (w, h) => page.evaluate(async ([a, b]) => {
      const { makeDemoFiles } = await import('/scripts/test-photos.js');
      const { blobToCanvas, canvasBlob } = await import('./js/studio/render.js');
      const { copyCanvas } = await import('./js/studio/fx.js');
      const c = copyCanvas(await blobToCanvas((await makeDemoFiles(1))[0]), a, b);
      window.done = window.__studio.start('enhance', [new File([await canvasBlob(c)], 'small.png')]);
    }, [w, h]);
    await small(400, 400);
    await page.waitForFunction(() => /Enhancing/.test(document.querySelector('.enhance-status')?.innerText));
    check(await page.isDisabled('#tool [data-t="done"]'), 'Done must wait for the result');
    await page.shot('enhance-running');
    check(await page.locator('.tool-stage .handoff').count() === 1, 'the photo should shimmer while it is enhanced');
    await page.click('#tool [data-t="cancel"]');
    await page.evaluate(() => window.done);
    check((await page.doc()).w === 400 && (await page.doc()).layers[0].iw === 400, 'cancel must not change the design');
    await page.evaluate(() => window.__studio.showHome());
    await small(300, 300);
    await page.waitForSelector('.enhance-result:not(.hidden)', { timeout: 60000 });
    const b = await page.locator('.tool-stage > canvas').boundingBox();
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.5, { steps: 3 });
    await page.mouse.up();
    await page.shot('enhance-compare');
    await page.click('#tool [data-t="done"]');
    await page.evaluate(() => window.done);
    await page.idle();
    const d = await page.doc();
    check(d.w === 600 && d.layers[0].iw === 600, `the enhanced photo was not applied (${d.w}, ${d.layers[0].iw})`);

    // On a cut-out layer, the cut-out stays.
    await page.click('[data-act="removebg"]');
    await page.idle();
    const { maskId } = await page.layer();
    await page.click('[data-act="aienhance"]');
    await page.waitForSelector('.enhance-result:not(.hidden)', { timeout: 90000 });
    await page.locator('#tStrength').fill('50');
    await page.click('#tool [data-t="done"]');
    await page.idle();
    const l = await page.layer();
    check(maskId && l.maskId === maskId && l.iw === 1200, 'enhancing lost the cut-out');
    await page.shot('enhance-cutout');
    return page;
  },

  /** Batch: tap the floor in a photo that was kept whole, and it goes; undo brings it back. */
  async tapToFix() {
    const page = await open();
    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1200;
      const x = c.getContext('2d');
      for (let i = 0; i < 120; i++) {
        x.fillStyle = `hsl(${28 + (i % 4) * 3} 45% ${50 + ((i * 7) % 5) * 5}%)`; // grain, so one colour is not enough
        x.fillRect(0, i * 10, 900, 10);
      }
      x.fillStyle = '#23242e';
      x.beginPath();
      [[0, 0], [250, 0], [900, 260], [900, 1200], [0, 1200]].forEach((p) => x.lineTo(...p));
      x.fill();
      x.fillStyle = '#e8e8f0';
      x.fillRect(0, 700, 900, 22);
      const { store } = window.__rePhotoroom;
      const file = new File([await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92))], 'close-up.jpg', { type: 'image/jpeg' });
      await store.addFiles([file]);
    });
    const item = () => page.evaluate(() => { const { doc, ...i } = Object.values(window.__rePhotoroom.store.project.items)[0]; return i; });
    await page.waitForFunction(() => Object.values(window.__rePhotoroom.store.project.items)[0]?.status === 'ready', null, { timeout: 60000 });
    // Start from the whole photo, whatever the model made of the drawing.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.setManualCutout(Object.keys(store.project.items)[0], { whole: true }); });
    const edit = async () => {
      await page.locator('.tile-menu-btn').first().click();
      await page.click('.menu-item:has-text("Fix cut-out")');
      await page.waitForSelector('.tool-stage > canvas');
    };
    const tap = async (fx, fy) => {
      const b = await page.locator('.tool-stage > canvas').boundingBox();
      await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
      await page.waitForSelector('#tool [data-t="undo"]:enabled', { timeout: 60000 });
    };
    await edit();
    await page.waitForFunction(() => document.querySelector('.tool-status').innerText.includes('MB')); // the download size is announced
    await page.keyboard.press('Escape');
    await page.waitForSelector('#tool', { state: 'hidden' });
    check(!(await item()).cutoutOk, 'closing must not change the photo');
    await edit();
    await page.click('#tReset');
    await page.waitForFunction(menuStill);
    const photo = await page.locator('.tool-stage > canvas').boundingBox();
    await page.mouse.click(photo.x + 20, photo.y + 20);
    await page.waitForSelector('.menu', { state: 'detached' });
    check(!(await page.locator('.busy:visible').count()) && await page.isDisabled('#tool [data-t="undo"]'), 'a tap beside the menu should only close it');
    await page.click('#tReset');
    check(await page.evaluate(() => window.__rePhotoroom.goBack()) && await page.isVisible('#tool'), 'Back should close only the menu');
    await page.waitForSelector('.menu', { state: 'detached' });
    await tap(0.85, 0.06);
    check(await page.isVisible('#tMore') && (await page.innerText('.tool-status')).startsWith('Erased.'), 'the size of the area should be on offer after a tap');
    await page.shot('tap-to-fix');
    await page.click('#tool [data-t="done"]');
    await page.waitForFunction(() => Object.values(window.__rePhotoroom.store.project.items)[0].cutoutOk);
    const alpha = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const i = Object.values(store.project.items)[0];
      const b = await createImageBitmap(store.getBlob(i.cutoutBlobId));
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1200;
      const x = c.getContext('2d');
      x.drawImage(b, 0, 0, 900, 1200);
      const at = (px, py) => x.getImageData(px, py, 1, 1).data[3];
      const d = x.getImageData(0, 0, 900, 1200).data;
      let soft = 0;
      for (let i = 3; i < d.length; i += 4) soft += d[i] > 5 && d[i] < 250;
      return { soft: soft / 1080000, floor: [at(890, 10), at(500, 20), at(860, 215)], product: [at(100, 60), at(400, 100), at(860, 280), at(450, 710), at(20, 1180), at(880, 1180)] };
    });
    check(alpha.floor.every((a) => a < 15) && alpha.product.every((a) => a > 240) && alpha.soft < 0.01, `one tap on the floor: ${JSON.stringify(alpha)}`);
    await page.idle();
    await page.click('#btnUndo');
    check(!(await item()).cutoutOk, 'undo should bring the whole photo back');
    await page.click('#btnRedo');
    check((await item()).cutoutOk && (await item()).cutoutMethod === 'manual', 'redo should cut it again');

    // The second time it is ready without a tap; a tap on the hole puts the floor back.
    await edit();
    await page.waitForFunction(() => document.querySelector('.tool-status').textContent.includes('to zoom'), null, { timeout: 60000 });
    check(!(await page.innerText('.tool-status')).includes('MB'), 'the model should be saved by now');
    /** How solid this spot is on screen: 1 is all there, less is erased. */
    const solid = (fx, fy) => page.evaluate(([x, y]) => { const c = document.querySelector('.tool-stage > canvas'); return c.getContext('2d').getImageData(c.width * x, c.height * y, 1, 1).data[3] / 255; }, [fx, fy]);
    await page.click('#tool [data-mode="restore"]');
    check(await solid(0.95, 0.03) < 0.5, 'the floor should still be gone');
    await tap(0.85, 0.06);
    check(await solid(0.95, 0.03) > 0.9, 'a tap should bring the floor back');
    await page.click('#tool [data-t="undo"]');
    check(!(await page.isVisible('#tMore')), 'undo should take the choice of area away');
    // Dragging paints instead, in both ways.
    const drag = async () => {
      const b = await page.locator('.tool-stage > canvas').boundingBox();
      await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.8);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.8, { steps: 8 });
      await page.mouse.up();
    };
    await page.click('#tool [data-mode="erase"]');
    await page.click('#tBrush');
    await drag();
    check(await solid(0.21, 0.8) < 0.5 && await solid(0.5, 0.8) < 0.5 && await solid(0.4, 0.9) > 0.9, 'dragging should erase along the way, from where it began');
    check(await page.isVisible('#tSize'), 'the brush should stay open while painting');
    await page.click('#tool [data-mode="restore"]');
    await drag();
    check(await solid(0.5, 0.8) > 0.9, 'dragging should paint it back');
    await page.click('#tool [data-t="cancel"]');
    return page;
  },

  /** The on-device models, in Batch, on photos without a plain backdrop. */
  async model() {
    const page = await open();
    const cut = (closeUp, how) => page.evaluate(async ([fill, ai]) => {
      const { computeCutout } = await import('./js/imageproc.js');
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1100;
      const x = c.getContext('2d');
      for (let i = 0; i < 12; i++) {
        x.fillStyle = `hsl(${28 + (i % 3) * 4} 45% ${48 + ((i * 7) % 5) * 5}%)`; // floor boards
        x.fillRect(0, i * 92, 900, 90);
        for (let k = 0; k < 40; k++) {
          x.fillStyle = `rgba(70,35,10,${0.04 + (k % 5) * 0.03})`;
          x.fillRect((k * 197) % 900, i * 92 + ((k * 31) % 88), 160, 2);
        }
      }
      x.fillStyle = '#1b1d2a';
      if (fill) x.fillRect(0, 0, 900, 1100);
      else {
        x.beginPath(); // a T-shirt
        [[330, 250], [570, 250], [780, 380], [710, 510], [620, 460], [620, 860], [280, 860], [280, 460], [190, 510], [120, 380]].forEach((p) => x.lineTo(...p));
        x.fill();
      }
      x.fillStyle = '#e8e8f0';
      x.font = '800 70px Arial';
      x.textAlign = 'center';
      x.fillText('STAR', 450, 560);
      const file = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92));
      const r = await computeCutout(file, { ai });
      const b = await createImageBitmap(r.blob);
      x.clearRect(0, 0, 900, 1100);
      x.drawImage(b, 0, 0);
      const at = (px, py) => x.getImageData(px, py, 1, 1).data[3];
      return { ok: r.ok, method: r.method, inside: [at(450, 700), at(450, 545), at(200, 430)], outside: [at(40, 40), at(860, 1060), at(450, 1000), at(200, 700)] };
    }, [closeUp, how]);
    const good = (r) => r.ok && r.method === 'model' && r.inside.every((a) => a > 240) && r.outside.every((a) => a < 15);
    const small = await cut(false, 'auto');
    check(good(small), `small model: ${JSON.stringify(small)}`);

    // The first use asks, and the answer is remembered.
    await page.evaluate(() => localStorage.setItem('re-photoroom.cutoutModel', ''));
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    const pending = cut(false, 'auto');
    await page.click('[data-m="best"]');
    const best = await pending;
    check(good(best), `best model: ${JSON.stringify(best)}`);
    const close = await cut(true, 'always');
    check(!close.ok && [...close.inside, ...close.outside].every((a) => a === 255), `a close-up must be kept whole: ${JSON.stringify(close)}`);
    check(await page.evaluate(() => localStorage['re-photoroom.cutoutModel'] === 'best' && !localStorage['re-photoroom.cutoutRunning']), 'the choice was not saved');

    // A page that was killed while the large model ran comes back with the small one.
    await page.addInitScript(() => { localStorage['re-photoroom.cutoutRunning'] = 'best'; });
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    check(await page.evaluate(() => localStorage['re-photoroom.cutoutModel']) === 'small', 'running out of memory should switch to the small model');
    return page;
  },

  /** Close-ups learn the floor from other photos of the shoot, and never lose product. */
  async closeUps() {
    const page = await open();
    const r = await page.evaluate(async () => {
      const { cutoutLikeOthers } = await import('./js/imageproc.js');
      const draw = (paint, floor) => {
        const c = document.createElement('canvas');
        c.width = c.height = 800;
        const x = c.getContext('2d');
        if (floor) for (let i = 0; i < 80; i++) {
          x.fillStyle = `hsl(${28 + (i % 4) * 3} 45% ${50 + ((i * 7) % 5) * 5}%)`;
          x.fillRect(0, i * 10, 800, 10);
        }
        paint(x);
        return new Promise((ok) => c.toBlob(ok));
      };
      const shirt = (x) => {
        x.fillStyle = '#1b1d2a';
        x.fillRect(200, 200, 400, 400);
        x.fillStyle = '#e4e4ea';
        x.fillRect(200, 200, 80, 400);
      };
      const refs = [{ source: await draw(shirt, true), cutout: await draw(shirt, false) }];
      // Dark fabric with a warm-lit white panel at the frame; the second one also shows some floor.
      const fabric = (x) => {
        x.fillStyle = '#26262c';
        x.fillRect(0, 0, 800, 800);
        x.fillStyle = '#ece8de';
        x.fillRect(0, 300, 200, 500);
      };
      const corner = (x) => {
        x.beginPath();
        [[0, 0], [300, 0], [800, 160], [800, 800], [0, 800]].forEach((p) => x.lineTo(...p));
        x.clip();
        fabric(x);
      };
      const whole = await cutoutLikeOthers(await draw(fabric, true), refs);
      const cut = await cutoutLikeOthers(await draw(corner, true), refs);
      const c = document.createElement('canvas');
      c.width = c.height = 800;
      const x = c.getContext('2d');
      x.drawImage(await createImageBitmap(cut.blob), 0, 0);
      const at = (px, py) => x.getImageData(px, py, 1, 1).data[3];
      return { whole: whole.ok, cut: cut.ok, floor: [at(780, 20), at(600, 30)], product: [at(100, 100), at(700, 220), at(50, 600), at(400, 780)] };
    });
    check(!r.whole, 'a close-up without floor must be kept whole');
    check(r.cut && r.floor.every((a) => a < 15) && r.product.every((a) => a > 240), `floor in the corner: ${JSON.stringify(r)}`);
    return page;
  },

  async offline() {
    const page = await open();
    // The test photos are not in the offline list, so load them once while online.
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.evaluate(() => import('/scripts/test-photos.js'));
    await page.context().setOffline(true);
    offline = true;
    try {
      await page.reload();
      await page.waitForSelector('body[data-ready]');
      await page.begin('remove', 1);
      check((await page.layer()).maskId, 'background remover should work offline');
      await batchOf(page, 2);
      check((await page.title()).includes('Batch'), 'Batch should open offline too');
      const f = await page.openIn(1);
      check(await f.locator('#photoCount').innerText() === '2 / 2', 'the photo editor should open in Batch offline');
    } finally {
      offline = false;
    }
    page.errors = page.errors.filter((m) => !/Failed to load resource|ERR_INTERNET|service worker/i.test(m));
    return page;
  },

  /** Home to Batch and back, saving on the way, and links from before the two pages were merged. */
  async batchLink() {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    const page = await open(pixel);
    const home = () => page.waitForSelector('body[data-ready][data-view="home"]');
    check(!(await page.locator('.mode-switch').count()), 'the Batch / Studio switch should be gone');
    await page.begin('remove', 0);
    await page.fill('#docName', 'Renamed on a phone');
    await page.tap('#btnHome');
    await home();
    const id = await page.evaluate(async () => {
      const [d] = await (await import('./js/studio/db.js')).sdb.all('designs');
      return d.doc.name === 'Renamed on a phone' && d.id;
    });
    check(id, 'the new name was not saved');

    await page.tap('#openBatch');
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.shot('phone-batch');
    await page.fill('#projectName', 'Saved on leaving');
    await page.tap('#btnHome');
    await home();
    // One list, with the newest first.
    const listed = () => page.locator('.project-card').evaluateAll((all) => all.map((c) => `${c.querySelector('.pc-name').textContent}: ${c.querySelector('.pc-meta').textContent.split(' · ').slice(0, 2).join(', ')}`));
    const names = await listed();
    check(names.length === 2 && names[0] === 'Saved on leaving: Batch, 0 photos' && /^Renamed on a phone: Design, \d+ × \d+$/.test(names[1]), `the home list is wrong: ${names}`);
    await page.locator('.projects-grid').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await page.shot('phone-home-list');
    const pid = await page.getAttribute('[data-bmenu]', 'data-bmenu');

    // A batch that nothing was done with is not kept.
    await page.tap('#openBatch');
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    check(!/projectId/.test(page.url()), 'an empty batch should not have a link yet');
    await page.tap('#btnHome');
    await home();
    check((await listed()).length === 2, 'an empty batch was kept');

    await page.tap('[data-bmenu]');
    await page.tap('.menu-item:has-text("Rename")');
    await page.fill('#askField', 'Named at home');
    await page.tap('#askOk');
    await page.waitForFunction(() => document.querySelector('.pc-name').textContent === 'Named at home');
    await page.tap('.project-card a');
    await page.waitForFunction(() => window.__rePhotoroom?.store.project?.name === 'Named at home');

    // Batch without a project used to list the batches.
    await page.goto(`${base}/batch.html`);
    await home();
    check(page.url() === `${base}/index.html`, `the old address of the batch list leads to ${page.url()}`);
    await page.goto(`${base}/batch.html?projectId=prj_gone`);
    await page.tap('.modal .btn:has-text("Go to home")');
    await home();

    await page.goto(`${base}/index.html?projectId=${pid}`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project?.name === 'Named at home');
    await page.goto(`${base}/studio.html?design=${id}`);
    await page.waitForSelector('body[data-ready][data-view="editor"]');
    check((await page.doc()).name === 'Renamed on a phone', 'an old design link should still open it');
    return page;
  },

  /** Cut-outs that were interrupted by leaving go on when the batch is opened again, but not after a crash. */
  async leaveWhileCutting() {
    const page = await open();
    const states = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => i.status));
    for (const crash of [false, true]) {
      await page.goto(`${base}/batch.html?new`);
      await page.waitForFunction(() => window.__rePhotoroom?.store.project);
      const pid = await page.evaluate(async () => {
        const { store } = window.__rePhotoroom;
        store._active = 99; // nothing starts
        await store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(4));
        await store.flush();
        return store.project.id;
      });
      check((await states()).join() === Array(4).fill('processing').join(), 'the photos should still wait');
      if (crash) {
        await page.goto(`${base}/`);
        await page.evaluate(() => localStorage.removeItem('re-photoroom.cutting')); // a crash sends no pagehide
      } else await page.click('#btnHome');
      await page.click(`.project-card a[href$="${pid}"]`);
      await page.waitForFunction(() => window.__rePhotoroom?.store.itemCount === 4 && window.__rePhotoroom.store.allItemsInOrder().every((i) => i.status !== 'processing'));
      check((await states()).join() === Array(4).fill(crash ? 'failed' : 'ready').join(), `after ${crash ? 'a crash' : 'leaving'}: ${await states()}`);
      check((await page.evaluate(() => localStorage.getItem('re-photoroom.cutting'))) === null, 'it should be remembered once');
    }
    return page;
  },

  /** A copy opened in the photo editor looks like it did in Batch, whatever its settings. */
  async sameLook() {
    const page = await open();
    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    const want = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const { renderItem } = await import('./js/render-item.js');
      const grey = { type: 'color', color: [200, 210, 220, 1] };
      const cases = {
        'soft shadow': {},
        'hard shadow, turned and flipped': { shadow: { type: 'hard', intensity: 60, blur: 20, dx: 50, dy: 30 }, placement: { type: 'center', insetPct: 12, rotation: 35, flipH: true } },
        'floating shadow': { shadow: { type: 'floating', intensity: 50, blur: 30, dx: 0, dy: 30 } },
        'original background': { background: { type: 'original' }, placement: { type: 'center', insetPct: 4, rotation: 20 } },
        'product only': { outputSize: { type: 'subjectBox' }, background: grey },
        'whole photo': { whole: true, background: grey, placement: { type: 'center', insetPct: 10, rotation: 30, flipH: true } },
        'framed as shot, filled': { background: grey, outputSize: { type: 'custom', width: 1200, height: 800 }, placement: { type: 'original', mode: 'fill', insetPct: 4, rotation: 15 } },
        'darker and blurred': { background: grey, adjust: { brightness: -25, contrast: 15, saturation: -30, blur: 6 } },
        'new photo': { fx: { shadow: { type: 'drop', intensity: 35, blur: 6.5, dx: 0, dy: 1.7 } } },
        'on the floor, matched': { background: { type: 'gradient', from: [255, 200, 120], to: [120, 60, 40], angle: 45 }, placement: { type: 'center', insetPct: 20, flipH: true }, fx: { match: true, shadow: { type: 'soft', dir: 'left', hardness: 15 } } },
        'many effects': { background: grey, opacity: 85, placement: { type: 'center', insetPct: 18, rotation: 10 }, fx: { adjust: { warmth: 40, shadows: 30, light: true }, filter: { name: 'fade' }, outline: { on: true, width: 40, color: '#ffffff' }, shadow: { type: 'floating' }, reflection: { on: true }, persp: { h: 20 } } },
        'original, filtered': { background: { type: 'original' }, fx: { filter: { name: 'chrome' }, adjust: { hue: 30 } } },
      };
      await store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(Object.keys(cases).length));
      while (store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
      const out = [];
      for (const [i, [name, { whole, ...look }]] of Object.entries(cases).entries()) {
        const item = store.allItemsInOrder()[i];
        if (whole) store.setManualCutout(item.id, { whole: true });
        delete item.doc.fx; // the older settings only count without it
        Object.assign(item.doc, look);
        const c = await renderItem(item, store.getBlob);
        const small = document.createElement('canvas');
        small.width = 240;
        small.height = Math.round((240 * c.height) / c.width);
        const x = small.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(c, 0, 0, small.width, small.height);
        out.push({ name, id: item.id, ratio: c.width / c.height, w: small.width, h: small.height, px: [...x.getImageData(0, 0, small.width, small.height).data] });
      }
      store.touch();
      await store.flush();
      return { pid: store.project.id, out };
    });
    const off = [];
    for (const { name, id, ratio, w, h, px } of want.out) {
      await page.goto(`${base}/index.html?batch=${want.pid}&item=${id}`);
      await page.waitForSelector('body[data-ready][data-view="editor"]');
      const got = await page.evaluate(async ([w, h, px]) => {
        const { renderDoc } = await import('./js/studio/render.js');
        const { doc } = window.__studio.ed;
        const c = await renderDoc(doc);
        const small = document.createElement('canvas');
        small.width = w;
        small.height = h;
        const x = small.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(c, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h).data;
        let differ = 0;
        for (let i = 0; i < d.length; i += 4) if ([0, 1, 2, 3].some((k) => Math.abs(d[i + k] - px[i + k]) > 12)) differ++;
        return { ratio: doc.w / doc.h, differ: (100 * differ) / (w * h) };
      }, [w, h, px]);
      await page.shot(`same-${name.replace(/\W+/g, '-')}`);
      off.push(`${name} ${got.differ.toFixed(1)}%`);
      // Blur in Batch lets the outermost pixels fade out, here they stay: a frame of about 3%.
      page.worst = Math.max(page.worst || 0, Math.abs(got.ratio / ratio - 1) > 0.01 ? 100 : got.differ - (/blurred/.test(name) ? 3 : 0));
    }
    console.log(`  batch and photo editor differ: ${off.join(', ')}`);
    check(page.worst < 2, `a copy looks different in the photo editor: ${off.join(', ')}`);
    return page;
  },

  /** Work saved before both editors shared their look settings must not change. SAVE_LOOKS=1 records the pictures again. */
  async oldLooks() {
    const page = await open();
    for (const kind of ['batch', 'design']) {
      const file = join('scripts', 'looks', `${kind}.png`);
      const save = process.env.SAVE_LOOKS === '1';
      const then = save ? null : `data:image/png;base64,${(await readFile(file)).toString('base64')}`;
      const r = await page.evaluate(async ([kind, then]) => {
        const old = await import('/scripts/old-looks.js');
        const now = kind === 'batch'
          ? await old.batchSheet((await import('./js/render-item.js')).renderItem)
          : await old.designSheet(await import('./js/studio/render.js'));
        return { url: now.url, cells: then && (await old.compareSheets(now, then)) };
      }, [kind, then]);
      const png = Buffer.from(r.url.split(',')[1], 'base64');
      if (SHOTS) await writeFile(join(SHOTS, `old-${kind}.png`), png);
      if (save) {
        await writeFile(file, png);
        continue;
      }
      const off = r.cells.filter((c) => c.most > 0).map((c) => `${c.name} ${c.differ.toFixed(1)}% (most ${c.most})`);
      console.log(`  old ${kind}: ${off.join(', ') || 'identical'}`);
      check(r.cells.every((c) => c.differ < 1.5), `saved work looks different: ${off.join(', ')}`);
    }
    return page;
  },

  async fromBatch() {
    const page = await open();
    await page.goto(`${base}/batch.html`);
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.evaluate(async () => window.__rePhotoroom.store.addFiles(await (await import('/scripts/test-photos.js')).makeDemoFiles(12)));
    await page.waitForFunction(() => {
      const items = Object.values(window.__rePhotoroom?.store.project?.items || {});
      return items.length === 12 && items.every((i) => i.status === 'ready');
    });
    await page.click('.tile');
    await page.click('[data-preset="pastelBlue"]');
    await page.click('[data-tab="layers"]');
    await page.click('[data-insp="add-text"]');
    await page.fill('#lyText', 'From batch');
    await page.locator('#lyText').blur();
    // Turned, flipped and pushed off centre by a crop: it must land in the same place.
    const want = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      store.setPlacement({ rotation: 20, flipH: true, insetPct: 10 });
      store.setLook('fx.adjust.light', true);
      const item = store.firstSelected;
      item.cutoutBox = { ...item.cutoutBox, x: 0, w: item.cutoutBox.x + item.cutoutBox.w }; // as if cut off on the left
      const { placeSubject } = await import('./js/imageproc.js');
      const { width: w, height: h } = item.sourceDims;
      const s = Math.min(1, 1400 / Math.max(w, h));
      const out = item.doc.outputSize;
      const at = placeSubject(item.cutoutBox, w * s, h * s, out.width, out.height, item.doc.placement);
      return { s: at.s * s, frame: { x: at.x, y: at.y }, w: out.width };
    });
    await page.waitForTimeout(1500);
    await page.locator('.tile-menu-btn').first().click();
    await page.click('.menu-item:has-text("Copy to your designs")');
    await page.waitForSelector('body[data-ready][data-view="editor"]');
    const d = await page.doc();
    check(d.bg.type === 'gradient' && d.layers[0].maskId && d.layers[1].text === 'From batch', 'the batch photo was not carried over');
    const l = d.layers[0];
    check(l.fx.adjust.light === true, 'Improve lighting was not carried over');
    const scale = l.w / l.crop.w / l.iw;
    const x = want.w - (want.frame.x + (l.crop.x + l.crop.w / 2) * l.iw * scale);
    const y = want.frame.y + (l.crop.y + l.crop.h / 2) * l.ih * scale;
    check(Math.abs(scale - want.s) < 0.01 && Math.abs(l.x - x) < 3 && Math.abs(l.y - y) < 3 && l.rot === 20 && l.flipH, `the photo moved on its way to the photo editor: ${JSON.stringify([scale, l.x, l.y, x, y, want])}`);
    await page.shot('from-batch');
    return page;
  },
};

const only = process.argv.slice(2);
let failed = false;
for (const [name, run] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  let page;
  try {
    page = await run();
    check(!page.errors.length, `console: ${[...new Set(page.errors)].join(' | ')}`);
    console.log(`ok    ${name}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
  await page?.context().close();
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
