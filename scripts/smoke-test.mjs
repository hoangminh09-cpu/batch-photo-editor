/**
 * Drives the built app (www/) in installed Chrome: phone portrait, phone
 * landscape, native bridge (faked), desktop and offline. The scenarios are
 * independent and run in parallel. Usage: npm run build && npm run site && npm test
 * The iPhone scenario needs WebKit: npx playwright-core install webkit
 */
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium, devices, webkit } from 'playwright-core';
import { topEdge } from './top-edge.js';
import { createZip, uniqueNames } from '../js/zip.js';

const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const PHOTOS = '/scripts/test-photos.js';
const serve = (root, { headers = {}, change = (path, body) => body } = {}) =>
  new Promise((ok) => {
    const s = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      try {
        // The test photos are not part of the built apps.
        const file = path === PHOTOS ? join(resolve('.'), path) : join(resolve(root), path === '/' ? 'index.html' : path);
        const body = change(path, await readFile(file));
        res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', ...headers }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    }).listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${s.address().port}/`, close: () => { s.closeAllConnections(); s.close(); } }));
  });

const check = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const browser = await chromium.launch({ channel: 'chrome' });
const web = await serve('.');

async function open(options, { init, url = web.url, engine = browser, path = 'batch.html' } = {}) {
  const context = await engine.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && page.errors.push(m.text()));
  if (init) await page.addInitScript(init);
  await page.goto(url + path);
  await page.waitForFunction(() => window.__rePhotoroom?.store.project || document.body.dataset.ready);
  page.shot = async (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });
  page.noOverflow = async (where) =>
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${where}: page is wider than the screen`);
  return page;
}
const importDemo = async (page) => {
  await page.evaluate(async (photos) => window.__rePhotoroom.store.addFiles(await (await import(photos)).makeDemoFiles(12)), PHOTOS);
  await page.waitForFunction(() => {
    const items = Object.values(window.__rePhotoroom.store.project.items);
    return items.length === 12 && items.every((i) => i.status === 'ready');
  });
};
const slide = (page, path, v) => page.locator(`[data-p="${path}"]`).evaluate((el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, v);
/** Closes the database behind the app's back, as iPhones do. The next save must still work. */
const loseDatabase = (page) => page.evaluate(async () => {
  const { db } = await import('./js/db.js');
  const { transaction } = IDBDatabase.prototype;
  let conn;
  IDBDatabase.prototype.transaction = function (...args) { conn = this; return transaction.apply(this, args); };
  await db.listProjects();
  IDBDatabase.prototype.transaction = transaction;
  conn.close();
});
const phone = { ...devices['Pixel 7'], defaultBrowserType: undefined };
delete phone.defaultBrowserType;

const scenarios = {
  /** Names that already have a number, and more than the format can hold. */
  async zip() {
    const names = (list) => uniqueNames(list.map((name) => ({ name }))).map((f) => f.name);
    for (const list of [['a.jpg', 'a.jpg', 'a (2).jpg'], ['a (2).jpg', 'a.jpg', 'A.jpg', 'a.jpg'], ['a', 'a', '']]) {
      const got = names(list);
      check(new Set(got.map((n) => n.toLowerCase())).size === list.length, `two files with one name: ${got}`);
    }
    check(names(['a.jpg', 'a.jpg', 'b.jpg']).join() === 'a.jpg,a (2).jpg,b.jpg', 'plain copies should be numbered');
    const u8 = new Uint8Array(await (await createZip([{ name: 'x.txt', blob: new Blob(['one']) }, { name: 'x.txt', blob: new Blob(['three']) }])).arrayBuffer());
    const v = new DataView(u8.buffer);
    const text = (at, n) => new TextDecoder().decode(u8.subarray(at, at + n));
    let at = v.getUint32(u8.length - 6, true);
    const read = [];
    for (let i = v.getUint16(u8.length - 12, true); i > 0; i--) {
      const [size, len, local] = [v.getUint32(at + 24, true), v.getUint16(at + 28, true), v.getUint32(at + 42, true)];
      read.push(`${text(at + 46, len)}=${text(local + 30 + v.getUint16(local + 26, true), size)}`);
      at += 46 + len;
    }
    check(read.join() === 'x.txt=one,x (2).txt=three', `the ZIP holds ${read}`);
    const big = { name: 'big.png', blob: { size: 2.2e9, arrayBuffer: () => { throw new Error('should not start'); } } };
    const error = await createZip([big, big]).catch((e) => e.message);
    check(/4 GB/.test(error), `a ZIP over 4 GB: ${error}`);
    console.log('ok    zip');
  },

  /** A new version arrives while the browser still trusts its copies of the old files. */
  async update() {
    let release = 1;
    const site = await serve('.', { headers: { 'cache-control': 'max-age=600' }, change: (path, body) => (path === '/js/util.js' ? `${body}\nglobalThis.release = ${release};` : body) });
    const page = await open({}, { url: site.url });
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    release = 2;
    await page.reload();
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    const got = await page.evaluate(() => globalThis.release);
    site.close();
    check(got === 2, 'the new page runs with an old script');
    return page;
  },

  async portrait() {
    const page = await open(phone);
    await page.shot('1-empty');
    await page.noOverflow('empty state');
    check(!(await page.isVisible('#emptyImportFolder')), 'folder import should be hidden on touch');
    await importDemo(page);
    await page.waitForFunction(() => document.querySelectorAll('.tile.has-preview').length >= 4);
    await page.shot('2-grid');
    await page.noOverflow('grid');

    // long press selects, then taps toggle
    const box = await page.locator('.tile').nth(0).boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const at = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.locator('.tile').nth(1).tap();
    const size = () => page.evaluate(() => window.__rePhotoroom.store.selection.size);
    check((await size()) === 2, `long press + tap should select 2, got ${await size()}`);
    check((await page.innerText('#selTitle')) === '2 selected' && !(await page.isVisible('#selectionBar')), 'phones should show the count at the top and only one bar');
    const bar = () => page.locator('#tabbar button').allInnerTexts();
    check((await bar()).join() === 'Edit,Fix cut-out,Apply to all,More', `selection bar: ${await bar()}`);
    await page.tap('#btnSelClose');
    check((await size()) === 0 && (await bar()).join() === 'Add,Select,Export', 'the cross should end the selection');
    await page.tap('[data-tabbar="select"]');
    for (const i of [0, 1]) await page.locator('.tile').nth(i).tap();
    check((await size()) === 2, 'Select should let taps add up');
    await page.tap('[data-tabbar="more"]');
    await page.shot('3-more');
    await page.tap('.menu-item:has-text("Copy look")');
    check((await size()) === 2, 'the menu should keep the selection');
    await page.shot('3-selected');

    // The photos give a little past their end, and a pull never selects one.
    const list = await page.evaluate(() => { const g = document.querySelector('.grid-scroll'); g.scrollTop = 0; return g.scrollHeight - g.clientHeight; });
    const pulled = async () => page.evaluate(() => [...document.querySelector('.grid-scroll').children].map((c) => parseFloat(c.style.translate.split(' ')[1]) || 0));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at[0].x, y: at[0].y + i * 20 }] });
      await page.waitForTimeout(20);
    }
    await page.waitForTimeout(500);
    const by = await pulled();
    check(list > 0 && by.every((v) => v > 30 && v < 64), `the photo list was pulled ${by}`);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(700);
    check((await pulled()).every((v) => !v) && (await size()) === 2, 'the photo list should go back and keep the selection');

    // editor sheet with live preview
    await page.tap('[data-tabbar="edit"]');
    await page.waitForSelector('.stage-canvas canvas');
    await page.waitForTimeout(300);
    const pixel = () => page.evaluate(() => [...document.querySelector('.stage-canvas canvas').getContext('2d').getImageData(3, 3, 1, 1).data].join());
    const before = await pixel();
    await page.tap('[data-preset="pastelBlue"]');
    await page.waitForFunction((b) => {
      const c = document.querySelector('.stage-canvas canvas');
      return c && [...c.getContext('2d').getImageData(3, 3, 1, 1).data].join() !== b;
    }, before);
    await page.shot('4-editor');
    await page.noOverflow('editor');
    check(await page.evaluate(() => { const t = document.querySelector('.insp-tabs'); return t.scrollHeight <= t.clientHeight; }), 'editor tabs are clipped');
    const [stage, sheet] = await Promise.all(['.stage-canvas canvas', '.inspector'].map((s) => page.locator(s).boundingBox()));
    check(stage.y + stage.height <= sheet.y, 'the preview must not be covered by the sheet');
    // The sheet follows a finger on its header: a short drag returns, one past halfway closes.
    const touch = await page.context().newCDPSession(page);
    const drag = async (by) => {
      const send = (type, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 120, y }] });
      await send('touchStart', sheet.y + 24);
      for (let i = 1; i <= 8; i++) await send('touchMove', sheet.y + 24 + (by * i) / 8);
      await page.waitForTimeout(150); // held still, so the last move is drawn and it is not a flick
      const moved = (await page.locator('.inspector').boundingBox()).y - sheet.y;
      await send('touchEnd');
      return Math.round(moved);
    };
    const moved = await drag(80);
    check(moved === 80, `the sheet should follow the finger 80px, not ${moved}px`);
    await page.waitForTimeout(500);
    check(Math.abs((await page.locator('.inspector').boundingBox()).y - sheet.y) < 1, 'a short drag should let the sheet go back');
    // Upwards it gives a little, without a gap below it, and goes back.
    const up = await drag(-200);
    check(up === -36, `the sheet should give 36px, not ${-up}px`);
    await page.waitForTimeout(500);
    check(Math.abs((await page.locator('.inspector').boundingBox()).y - sheet.y) < 1, 'a sheet that was pulled up should go back');
    await drag(sheet.height * 0.6);
    await page.waitForSelector('.inspector', { state: 'hidden' });
    await page.tap('[data-tabbar="edit"]');
    await page.waitForTimeout(500);
    await page.tap('[data-tab="layers"]');
    await page.tap('[data-insp="add-text"]');
    await page.fill('#lyText', 'SALE');
    await page.shot('5-text');
    await page.evaluate(() => window.__rePhotoroom.goBack());
    await page.waitForSelector('.inspector', { state: 'hidden' });
    check(await page.evaluate(() => window.__rePhotoroom.store.firstSelected.doc.layers[0].text === 'SALE'), 'text edit was lost');
    check((await size()) === 2, 'back should keep the selection when it closes the editor');

    // survives being killed right after going to the background
    await page.evaluate(() => {
      window.__rePhotoroom.store.renameProject('Killed app');
      Object.defineProperty(document, 'hidden', { value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(150);
    await page.reload();
    await page.waitForFunction(() => window.__rePhotoroom?.store.project?.name === 'Killed app');
    await page.tap('#btnHome');
    await page.waitForSelector('.project-card');
    await page.shot('6-home');
    await page.noOverflow('home with a batch');
    return page;
  },

  async landscape() {
    const page = await open({ ...phone, viewport: { width: 839, height: 412 } });
    await importDemo(page);
    await page.locator('.tile').first().tap();
    await page.tap('[data-tabbar="edit"]');
    await page.waitForSelector('.stage-canvas canvas');
    await page.waitForTimeout(300);
    await page.shot('7-landscape');
    const [stage, sheet] = await Promise.all(['.stage-canvas canvas', '.inspector'].map((s) => page.locator(s).boundingBox()));
    check(stage.x + stage.width <= sheet.x && stage.height > 150, 'landscape: preview should sit beside the controls');
    await page.noOverflow('landscape');
    return page;
  },

  async nativeExport() {
    const app = await serve('www');
    const page = await open(phone, {
      url: app.url,
      init: () => {
        // Stand in for the real plugins; native.js itself is loaded and replaced.
        window.calls = [];
        let real;
        Object.defineProperty(window, 'NativeBridge', {
          get: () => real && {
            platform: 'android',
            haptic() {},
            onBack: (h) => (window.back = h),
            share: async (files) => (window.calls.push(['share', files.map((f) => f.name)]), true),
            save: async (files) => {
              const b = new Uint8Array(await files[0].blob.arrayBuffer());
              window.calls.push(['save', files.map((f) => f.name), [...b.slice(0, 4)]]);
              return 'Documents/ReBatch';
            },
          },
          set: (v) => (real = v),
        });
      },
    });
    await importDemo(page);
    const run = async (pack) => {
      await page.tap('[data-tabbar="export"]');
      if (pack === 'images') await page.shot('8-export');
      await page.selectOption('#exPack', pack);
      await page.tap('#exStart');
      const begun = Date.now(); // several seconds when other tests keep the computer busy
      await page.waitForSelector('#rdSave', { timeout: 45000 }).catch(async () => check(false, `the ${pack} export stopped at: ${await page.evaluate(() => [document.querySelector('.modal')?.innerText, document.querySelector('#toasts').innerText].join(' / '))}`));
      console.log(`  ${pack} export: ${Date.now() - begun} ms`);
      await page.tap('#rdShare');
      await page.waitForFunction(() => document.querySelector('#rdStatus').textContent === 'Shared.');
      await page.tap('#rdSave');
      await page.waitForFunction(() => document.querySelector('#rdStatus').textContent.startsWith('Saved to'));
      if (pack === 'images') await page.shot('9-ready');
      await page.tap('#rdDone');
    };
    await run('images');
    await run('zip');
    const calls = await page.evaluate(() => window.calls);
    check(calls[0][1].length === 12 && new Set(calls[0][1]).size === 12, 'expected 12 distinct image files');
    check(calls[1][2].slice(0, 3).join() === '255,216,255', 'images on white should be real JPG files');
    check(calls[3][1].length === 1 && calls[3][2].join() === '80,75,3,4', 'expected one real ZIP file');
    // Back button: batch -> home -> leave the app
    check((await page.evaluate(() => window.back())) !== false, 'back should be handled in a batch');
    await page.waitForSelector('body[data-ready][data-view="home"] .project-card');
    await page.shot('9-home');
    check((await page.evaluate(() => window.back())) === false, 'back on the home screen should leave the app');
    app.close();
    return page;
  },

  async desktop() {
    const page = await open({ viewport: { width: 1366, height: 820 } });
    await importDemo(page);
    check(!(await page.isVisible('#tabbar')), 'desktop should not show the tab bar');
    check(await page.isVisible('#btnExport'), 'desktop should keep its export button');
    await page.locator('.tile-menu-btn').first().press('Enter');
    check(await page.isVisible('.menu'), 'a tile menu should open from the keyboard');
    await page.keyboard.press('Escape');
    await page.click('.tile');
    await page.click('[data-preset="black"]');
    await page.waitForTimeout(400);
    await page.shot('10-desktop');
    await page.click('[data-sel="apply-all"]');
    check(await page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().every((i) => i.doc.background.presetId === 'black')), 'Apply to all did not reach every photo');
    await page.click('[data-action="section-more"]');
    await page.click('.menu-item:has-text("Select all here")');
    check(await page.evaluate(() => window.__rePhotoroom.store.selection.size === 12), 'the section menu should select its photos');
    await page.click('[data-sel="clear"]');
    await page.waitForSelector('#selectionBar', { state: 'hidden' });
    // Quick look pages inside one dialog, so the page behind it does not flash.
    await page.evaluate(() => window.__rePhotoroom.openFocusModal());
    await page.waitForSelector('#focusStage canvas');
    const look = await page.$('.modal-backdrop');
    const first = await page.innerText('#fkName');
    await page.click('#fkNext');
    await page.waitForFunction((name) => document.querySelector('#fkName').textContent !== name, first);
    check(await look.evaluate((el) => el.isConnected), 'Next should stay in the same dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.click('#btnExport');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exStart')]);
    check(download.suggestedFilename() === 'photoroom-batch.zip', `unexpected download ${download.suggestedFilename()}`);
    return page;
  },

  /** The iPhone pixel fallback must look like the browser's own filter. */
  async filterFallback() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    const diffs = await page.evaluate(async () => {
      const { applyAdjustInPlace } = await import('./js/imageproc.js');
      const draw = () => {
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 120;
        const x = c.getContext('2d');
        const g = x.createLinearGradient(0, 0, 160, 120);
        ['#e11', '#fd2', '#1a6', '#24f'].forEach((col, i) => g.addColorStop(i / 3, col));
        x.fillStyle = g;
        x.fillRect(20, 15, 120, 90);
        return c;
      };
      const cases = [
        [{ brightness: 30 }, 0], [{ brightness: -40 }, 0], [{ contrast: 50 }, 0], [{ contrast: -50 }, 0],
        [{ saturation: 60 }, 0], [{ saturation: -100 }, 0], [{ brightness: 20, contrast: 30, saturation: -40 }, 0], [{}, 2], [{}, 7],
      ];
      return cases.map(([a, blur]) => {
        const ref = document.createElement('canvas');
        ref.width = 160;
        ref.height = 120;
        const r = ref.getContext('2d');
        const f = (k) => 1 + (a[k] || 0) / 100;
        r.filter = `brightness(${f('brightness')}) contrast(${f('contrast')}) saturate(${f('saturation')}) blur(${blur}px)`;
        r.drawImage(draw(), 0, 0);
        const own = draw();
        applyAdjustInPlace(own, a, blur);
        const p = r.getImageData(0, 0, 160, 120).data;
        const q = own.getContext('2d').getImageData(0, 0, 160, 120).data;
        let sum = 0;
        for (let i = 0; i < p.length; i += 4) {
          sum += Math.abs(p[i + 3] - q[i + 3]);
          for (let k = 0; k < 3; k++) sum += Math.abs((p[i + k] * p[i + 3] - q[i + k] * q[i + 3]) / 255);
        }
        return +(sum / p.length).toFixed(2);
      });
    });
    console.log('  filter fallback, mean difference per case (0-255):', diffs.join(' '));
    check(diffs.every((d) => d < 2), 'fallback differs visibly from ctx.filter');
    return page;
  },

  /** 12 MP photos: decoded pixels must stay near the budget instead of piling up. */
  async memory() {
    const page = await open(phone);
    const stats = await page.evaluate(async () => {
      const files = [];
      for (let i = 0; i < 8; i++) {
        const c = document.createElement('canvas');
        c.width = 4000;
        c.height = 3000;
        const x = c.getContext('2d');
        x.fillStyle = '#fff';
        x.fillRect(0, 0, 4000, 3000);
        x.fillStyle = `hsl(${i * 45} 80% 45%)`;
        x.fillRect(1200, 800, 1600, 1400);
        files.push(new File([await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8))], `big ${i}.jpg`, { type: 'image/jpeg' }));
        c.width = 0;
      }
      const { store } = window.__rePhotoroom;
      const { imageCacheStats } = await import('./js/imageproc.js');
      await store.addFiles(files);
      let peak = 0;
      while (Object.values(store.project.items).some((i) => i.status === 'processing')) {
        peak = Math.max(peak, imageCacheStats().pixels);
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 1200));
      const items = Object.values(store.project.items);
      return { ...imageCacheStats(), peak, ok: items.every((i) => i.cutoutOk && i.sourceDims.width === 4000) };
    });
    console.log(`  8 x 12 MP photos: peak ${(stats.peak / 1e6).toFixed(0)} MP decoded, ${(stats.pixels / 1e6).toFixed(0)} MP after`);
    check(stats.ok, 'large photos were not cut out correctly');
    check(stats.pixels <= stats.budget, 'image cache is over budget');
    return page;
  },

  /** Two tabs on one batch keep each other's edits, and a deleted batch stays deleted. */
  async twoTabs() {
    const a = await open({ viewport: { width: 1200, height: 800 } });
    await importDemo(a);
    await a.waitForTimeout(1800); // thumbnail and autosave
    const b = await a.context().newPage();
    b.on('pageerror', (e) => a.errors.push(e.message));
    await b.goto(a.url());
    await b.waitForFunction(() => window.__rePhotoroom?.store.itemCount === 12);
    const saved = () => b.evaluate(async () => {
      const { db } = await import('./js/db.js');
      const p = (await db.listProjects())[0];
      return p && { rev: p.rev, names: p.state.sections.flatMap((s) => s.itemIds).map((id) => p.state.items[id].name) };
    });

    await loseDatabase(b);
    // An idle tab must not write its old copy.
    await b.evaluate(() => { const { store } = window.__rePhotoroom; store.renameItem(store.allItemsInOrder()[0].id, 'FROM B'); return store.flush(); });
    await a.evaluate(() => window.__rePhotoroom.store.flush());
    check((await saved()).names[0] === 'FROM B', 'an idle tab overwrote newer edits');
    await a.waitForFunction(() => window.__rePhotoroom.store.allItemsInOrder()[0].name === 'FROM B');

    // Both tabs edit before either has saved.
    const names = await Promise.all([[a, 1, 'A1'], [b, 2, 'B2']].map(([page, i, name]) => page.evaluate(([i, name]) => {
      const { store } = window.__rePhotoroom;
      const id = store.allItemsInOrder()[i].id;
      store.renameItem(id, name);
      if (name === 'A1') store.deleteItems([store.allItemsInOrder()[11].id]);
      else store.duplicateItem(store.allItemsInOrder()[5].id);
      return name;
    }, [i, name])));
    const settled = async (page) => page.waitForFunction(() => {
      const { store } = window.__rePhotoroom;
      const n = store.allItemsInOrder().map((i) => i.name);
      return n[1] === 'A1' && n[2] === 'B2' && n.length === 12 && Object.keys(store.project.items).length === 12;
    });
    await Promise.all([settled(a), settled(b)]);
    await a.waitForTimeout(2500);
    const one = await saved();
    check(names.every((n) => one.names.includes(n)) && one.names.length === 12, `edits from both tabs should be saved: ${one.names}`);
    await a.waitForTimeout(1500);
    check((await saved()).rev === one.rev, 'the tabs keep saving in turns');

    // Deleting it in one tab closes it in the other instead of bringing it back.
    await b.click('#btnHome');
    await b.click('[data-bmenu]');
    await b.click('.menu-item.danger');
    await b.click('#askOk');
    await a.waitForFunction(() => !window.__rePhotoroom.store.project && /deleted in another tab/.test(document.querySelector('.modal')?.innerText));
    await a.waitForTimeout(800);
    check(!(await saved()), 'a deleted batch came back');
    await a.click('.modal .btn');
    await a.waitForSelector('body[data-ready][data-view="home"]');
    check(!(await a.locator('.project-card').count()), 'the deleted batch is still listed');
    return a;
  },

  /** Undo, redo and duplicate while photos are still being cut out. */
  async undoWhileCutting() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    const all = (n) => page.waitForFunction((n) => {
      const items = Object.values(window.__rePhotoroom.store.project.items);
      return items.length === n && items.every((i) => i.status === 'ready' && i.cutoutBlobId);
    }, n);
    await page.evaluate(async (photos) => {
      const { store } = window.__rePhotoroom;
      store.addFiles(await (await import(photos)).makeDemoFiles(12));
      while (!store.itemCount) await new Promise((r) => setTimeout(r, 1));
      store.duplicateItem(store.allItemsInOrder()[11].id); // still waiting for its cut-out
      store.addSection('Later');
    }, PHOTOS);
    await all(13);
    await page.evaluate(() => window.__rePhotoroom.store.undo()); // to when nothing was cut out yet
    await all(13);
    await page.evaluate(() => {
      const { store } = window.__rePhotoroom;
      store.undo();
      store.undo();
      if (store.itemCount) throw new Error('undo should take back the import');
      store.redo();
    });
    await all(12);

    // Redo cut-out stays one undo step, during and after the work.
    const cutouts = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => i.cutoutBlobId).join());
    const before = await cutouts();
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.redoCutouts([store.allItemsInOrder()[0].id]); store.undo(); });
    await all(12);
    await page.waitForTimeout(3000);
    check((await cutouts()) === before, 'undoing "Redo cut-out" should bring the old cut-out back');
    return page;
  },

  /** Deleting a batch frees its photos and nobody else's. */
  async deleteFreesPhotos() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    await importDemo(page);
    const result = await page.evaluate(async (photos) => {
      const { store } = window.__rePhotoroom;
      const count = () => new Promise((ok) => {
        const o = indexedDB.open('re-photoroom');
        o.onsuccess = () => (o.result.transaction('blobs').objectStore('blobs').count().onsuccess = (e) => { ok(e.target.result); o.result.close(); });
      });
      const first = store.project.id;
      await store.flush();
      const one = await count();
      await store.createProject('Second');
      store.addFiles(await (await import(photos)).makeDemoFiles(12));
      while (store.itemCount !== 12 || store.allItemsInOrder().some((i) => i.status !== 'ready')) await new Promise((r) => setTimeout(r, 50));
      store.deleteItems([store.allItemsInOrder()[0].id]); // only undo still needs this photo
      await store.flush();
      const two = await count();
      const second = store.project.id;
      return { one, two, first, second };
    }, PHOTOS);
    /** From the home screen, where no batch is open. Resolves to how many images are left. */
    const remove = async (id) => {
      await page.goto(`${web.url}index.html`);
      await page.click(`[data-bmenu="${id}"]`);
      await page.click('.menu-item.danger');
      await page.click('#askOk');
      await page.waitForFunction((id) => !document.querySelector(`[data-bmenu="${id}"]`), id);
      return page.evaluate(() => new Promise((ok) => {
        const o = indexedDB.open('re-photoroom');
        o.onsuccess = () => (o.result.transaction('blobs').objectStore('blobs').count().onsuccess = (e) => { ok(e.target.result); o.result.close(); });
      }));
    };
    result.left = await remove(result.second);
    await page.goto(`${web.url}batch.html?projectId=${result.first}`);
    result.whole = await page.waitForFunction(() => {
      const { store } = window.__rePhotoroom || {};
      return store?.itemCount === 12 && store.allItemsInOrder().every((i) => store.getBlob(i.sourceBlobId)?.size && store.getBlob(i.cutoutBlobId)?.size);
    }).then(() => true, () => false);
    result.end = await remove(result.first);
    check(result.two === result.one * 2 && result.left === result.one && result.whole && result.end === 0, `wrong photos left: ${JSON.stringify(result)}`);
    return page;
  },

  /** Enhance on several photos: in the background, one undo step, resumable, and back to the original. */
  async enhance() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    await page.evaluate(async (photos) => {
      const { store } = window.__rePhotoroom;
      const { acquireImage, canvasToBlob } = await import('./js/imageproc.js');
      const files = await (await import(photos)).makeDemoFiles(4);
      window.shrunk = async (file, side, name) => {
        const img = await acquireImage(file);
        const c = document.createElement('canvas');
        c.width = c.height = side;
        c.getContext('2d').drawImage(img.src, 0, 0, side, side);
        img.release();
        return new File([await canvasToBlob(c)], `${name}.png`, { type: 'image/png' });
      };
      await store.addFiles(await Promise.all(files.map((f, i) => window.shrunk(f, i === 3 ? 2100 : 260, `photo ${i}`))));
    }, PHOTOS);
    const ready = () => page.waitForFunction(() => Object.values(window.__rePhotoroom.store.project.items).every((i) => i.status === 'ready' && i.cutoutBlobId));
    await ready();
    const items = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => ({ state: i.enhance?.state, w: i.sourceDims.width, src: i.sourceBlobId, cut: i.cutoutBlobId, box: i.cutoutBox, method: i.cutoutMethod })));
    const idle = (timeout = 60000) => page.waitForFunction(() => !window.__rePhotoroom.store.enhancing, null, { timeout });
    const before = await items();
    const look = () => page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const { renderItem } = await import('./js/render-item.js');
      const c = await renderItem(store.allItemsInOrder()[0], store.getBlob, { maxDim: 300 });
      return [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data];
    });
    const plain = await look();

    // Through the interface: the large photo is left out unless asked for.
    await page.keyboard.press('Control+a');
    await page.click('[data-sel="more"]');
    await page.click('.menu-item:has-text("Enhance")');
    check((await page.innerText('#ehStart')) === 'Enhance 3 photos', 'the large photo should be left out at first');
    await page.shot('enhance-dialog');
    await page.click('#ehLarge');
    check((await page.innerText('#ehStart')) === 'Enhance 4 photos', 'the large photo should be offered');
    await page.click('#ehLarge');
    await page.click('#ehStart');
    await page.waitForFunction(() => /Enhancing 1 of 3/.test(document.querySelector('#enhanceBar').innerText), null, { timeout: 30000 });
    await page.shot('enhance-running');
    // The rest of the batch stays editable, also through undo, and photos that come in meanwhile are cut out.
    await page.evaluate(() => window.__rePhotoroom.store.applyBackground({ type: 'color', color: [250, 240, 230, 1] }));
    await page.evaluate(async (photos) => window.__rePhotoroom.store.addFiles(await (await import(photos)).makeDemoFiles(1)), PHOTOS);
    await idle();
    const after = await items();
    check(after.length === 5 && after.slice(0, 3).every((i, n) => i.state === 'done' && i.w === 520 && i.src !== before[n].src && i.method === before[n].method), `not enhanced: ${JSON.stringify(after)}`);
    check(after[3].state === undefined && after[3].src === before[3].src, 'the large photo should not have changed');
    check(after.slice(0, 3).every((i, n) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(i.box[k] - before[n].box[k] * 2) <= 4)), `the cut-out moved: ${JSON.stringify([before[0].box, after[0].box])}`);
    check(/Enhanced 3 photos/.test(await page.innerText('#toasts')), 'the end should be announced');
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.undo(); store.undo(); }); // the import and the background
    check((await items()).slice(0, 3).every((i) => i.state === 'done'), 'undoing a later edit should keep the enhanced photos');
    const sharp = await look();
    const diff = sharp.reduce((n, v, i) => n + Math.abs(v - plain[i]), 0) / sharp.length;
    check(diff > 0.05 && diff < 6, `the enhanced photo should look the same but sharper (${diff.toFixed(2)})`);
    await page.evaluate(() => window.__rePhotoroom.store.undo());
    check(JSON.stringify(await items()) === JSON.stringify(before), 'one more undo should bring the original photos back');
    await page.evaluate(() => window.__rePhotoroom.store.redo());
    check((await items()).slice(0, 3).every((i) => i.state === 'done'), 'redo should bring the enhanced photos back');

    // Quick look compares, and the originals survive a reload.
    await page.evaluate(() => window.__rePhotoroom.store.flush());
    await page.reload();
    await page.waitForFunction(() => window.__rePhotoroom?.store.itemCount === 4);
    await page.locator('.tile').first().dblclick();
    const shown = () => page.evaluate(() => document.querySelector('#focusStage canvas')?.toDataURL());
    await page.waitForSelector('#focusStage canvas');
    const now = await shown();
    await page.click('#fkBefore');
    await page.waitForFunction((now) => document.querySelector('#focusStage canvas').toDataURL() !== now, now);
    await page.shot('enhance-quick-look');
    await page.keyboard.press('Escape');

    // A cut-out fixed after enhancing is kept when the enhancement goes.
    await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const { cutoutFromMask } = await import('./js/imageproc.js');
      const [a, b] = store.allItemsInOrder();
      const m = document.createElement('canvas');
      m.width = m.height = 520;
      m.getContext('2d').fillRect(100, 100, 200, 300);
      store.setManualCutout(a.id, await cutoutFromMask(store.getBlob(a.sourceBlobId), m), a.sourceBlobId);
      await store.revertEnhance([a.id, b.id]);
    });
    const back = await items();
    check(back[0].src === before[0].src && back[0].w === 260 && back[0].method === 'manual' && Math.abs(back[0].box.x - 50) <= 2 && Math.abs(back[0].box.w - 100) <= 4, `the fixed cut-out was lost: ${JSON.stringify(back[0])}`);
    check(back[1].src === before[1].src && back[1].cut === before[1].cut, 'the original should be back as it was');

    // Closed in the middle: it waits for the user, then goes on. Cancel leaves nothing behind.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.enhanceItems(store.allItemsInOrder().slice(0, 2).map((i) => i.id)); return store.flush(); });
    await page.reload();
    await page.waitForFunction(() => /2 photos still to enhance/.test(document.querySelector('#enhanceBar').innerText));
    await page.shot('enhance-waiting');
    await page.click('[data-enhance="continue"]');
    await idle();
    check((await items()).slice(0, 3).every((i) => i.state === 'done'), 'it should go on after a reload');
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.enhanceItems([store.allItemsInOrder()[3].id], { large: true }); });
    await page.waitForFunction(() => window.__rePhotoroom.store.enhancingId);
    await page.click('[data-enhance="cancel"]');
    await page.waitForTimeout(500);
    check((await items())[3].state === undefined && (await items())[3].src === before[3].src && !(await page.isVisible('#enhanceBar')), 'cancel should leave the photo alone');

    // One photo opens the tool with its before / after view, always on the original.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.selectItem(store.allItemsInOrder()[0].id); });
    await page.click('[data-sel="more"]');
    await page.click('.menu-item:has-text("Enhance")');
    await page.waitForSelector('.enhance-result:not(.hidden)', { timeout: 60000 });
    await page.click('#tool [data-t="done"]');
    await page.waitForFunction(() => /Photo updated/.test(document.querySelector('#toasts').innerText));
    const one = (await items())[0];
    check(one.state === 'done' && one.w === 520 && one.src !== after[0].src, `enhancing by hand went wrong: ${JSON.stringify(one)}`);
    await page.waitForFunction(() => !document.querySelector('.tile .handoff'));
    await page.shot('enhance-done');
    return page;
  },

  /** On a phone, Enhance makes room for the photo tools and exports, then goes on by itself. */
  async enhancePhone() {
    const page = await open(phone);
    await page.evaluate(async () => {
      const files = await Promise.all(['#a33', '#36a'].map(async (color, n) => {
        const c = document.createElement('canvas');
        c.width = c.height = 200;
        const x = c.getContext('2d');
        x.fillStyle = '#fff';
        x.fillRect(0, 0, 200, 200);
        x.fillStyle = color;
        x.fillRect(50, 40, 100, 120);
        return new File([await new Promise((r) => c.toBlob(r))], `small ${n}.png`, { type: 'image/png' });
      }));
      await window.__rePhotoroom.store.addFiles(files);
    });
    await page.waitForFunction(() => document.querySelectorAll('.tile.has-preview').length === 2);
    await page.tap('[data-tabbar="select"]');
    await page.tap('#btnSelAll');
    await page.tap('[data-tabbar="more"]');
    await page.waitForTimeout(400);
    await page.shot('enhance-phone-menu');
    await page.tap('.menu-item:has-text("Enhance")');
    await page.waitForTimeout(400);
    await page.shot('enhance-phone-dialog');
    await page.tap('#ehStart');
    await page.waitForFunction(() => window.__rePhotoroom.store.enhancingId);
    await page.waitForSelector('.tile .handoff');
    await page.waitForTimeout(400);
    await page.shot('enhance-phone-running');
    await page.noOverflow('enhance bar');
    const names = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const { files } = await store.exportItems({ pack: 'images' }); // the bar must survive it
      store.holdEnhance(true);
      await new Promise((r) => setTimeout(r, 300));
      const held = [store.enhancingId, document.querySelector('#enhanceBar').innerText.split('\n')[0], document.querySelectorAll('.tile .handoff:not(.leaving)').length];
      store.holdEnhance(false);
      return [files.length, ...held];
    });
    check(names[0] === 2 && names[1] === null && /paused/.test(names[2]) && names[3] === 0, `Enhance did not pause: ${names}`);
    await page.waitForFunction(() => Object.values(window.__rePhotoroom.store.project.items).every((i) => i.enhance?.state === 'done' && i.sourceDims.width === 400), null, { timeout: 60000 });
    check(!(await page.isVisible('#enhanceBar')), 'the bar should go when Enhance is done');
    return page;
  },

  /** What is not finished or cannot be saved is said out loud. */
  async honest() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    // Busy backgrounds need a model. "Not now" counts for all of them, until the user tries again.
    await page.evaluate(async () => {
      const files = await Promise.all([0, 1, 2, 3].map(async (n) => {
        const c = document.createElement('canvas');
        c.width = c.height = 300;
        const x = c.getContext('2d');
        for (let i = 0; i < 900; i++) {
          x.fillStyle = `hsl(${(i * 47 + n * 30) % 360} 70% ${30 + (i % 5) * 10}%)`;
          x.fillRect((i * 37) % 300, (i * 61) % 300, 40, 40);
        }
        return new File([await new Promise((r) => c.toBlob(r))], `busy ${n}.png`, { type: 'image/png' });
      }));
      window.asked = 0;
      new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => n.matches?.('.matte-ask') && window.asked++))).observe(document.body, { childList: true });
      window.__rePhotoroom.store.addFiles(files);
    });
    const failed = () => page.waitForFunction(() => { const i = Object.values(window.__rePhotoroom.store.project.items); return i.length === 4 && i.every((x) => x.status === 'failed'); });
    await page.click('.matte-ask [data-m=""]');
    await failed();
    check((await page.evaluate(() => window.asked)) === 1, 'the model question should come once, not for each photo');
    await page.locator('[data-action="tile-retry"]').first().click();
    await page.click('.matte-ask [data-m=""]');
    await failed();
    check((await page.evaluate(() => window.asked)) === 2, 'trying again should ask once more, for all photos together');
    await page.click('#btnExport');
    check(/4 photos could not be cut out/.test(await page.innerText('#exNote')), 'the export should mention failed cut-outs');
    await page.click('#exCancel');

    // An export waits for cut-outs that are still being made.
    const waited = await page.evaluate(async (photos) => {
      const { store } = window.__rePhotoroom;
      store.selectAll();
      store.deleteItems();
      await store.addFiles(await (await import(photos)).makeDemoFiles(3));
      window.__rePhotoroom.openExportModal();
      const note = document.querySelector('#exNote').textContent;
      const steps = [];
      const { files } = await store.exportItems({ pack: 'images' }, (p) => steps.push(p.state));
      return { note, waited: steps.includes('waiting'), files: files.length, cut: store.allItemsInOrder().every((i) => i.cutoutBlobId) };
    }, PHOTOS);
    check(/still being cut out/.test(waited.note) && waited.waited && waited.files === 3 && waited.cut, `the export did not wait: ${JSON.stringify(waited)}`);
    await page.waitForFunction(() => !document.querySelector('#exNote').textContent);
    await page.click('#exCancel');

    // A batch that cannot be saved must not claim to be.
    await page.waitForTimeout(1800);
    await page.evaluate(() => {
      window.realPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); };
      const { store } = window.__rePhotoroom;
      store.renameItem(store.allItemsInOrder()[0].id, 'Lost');
    });
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Not saved' && /could not be saved/.test(document.querySelector('#toasts').innerText));
    // Enhance keeps the photo it had, and what is left waits.
    const kept = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const item = store.allItemsInOrder()[0];
      const was = item.sourceBlobId;
      try {
        await store.setEnhanced(item.id, { blob: new Blob(['x']), dims: { width: 1, height: 1 }, cut: null }, item);
        return 'no error';
      } catch (e) {
        return e.unsaved && store.allItemsInOrder()[0].sourceBlobId === was;
      }
    });
    check(kept === true, `a photo that could not be saved replaced the old one (${kept})`);
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = window.realPut;
      const { store } = window.__rePhotoroom;
      store.renameItem(store.allItemsInOrder()[0].id, 'Kept');
    });
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'Saved');
    return page;
  },

  /** Exported pixels: white behind JPGs, and full resolution for big photos. */
  async exportPixels() {
    const page = await open({ viewport: { width: 1200, height: 800 } });
    const r = await page.evaluate(async () => {
      const { store } = window.__rePhotoroom;
      const c = document.createElement('canvas');
      c.width = 4000;
      c.height = 3000;
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 4000, 3000);
      x.fillStyle = '#a33';
      x.fillRect(800, 600, 2400, 1800);
      x.fillStyle = '#033';
      for (let i = 1000; i < 3000; i += 4) x.fillRect(i, 1000, 2, 1000); // 2 px stripes blur away at 1400 px
      await store.addFiles([new File([await new Promise((ok) => c.toBlob(ok))], 'big.png', { type: 'image/png' })]);
      while (store.allItemsInOrder()[0].status !== 'ready') await new Promise((ok) => setTimeout(ok, 20));
      store.selectAll();
      const run = async (format) => {
        const { files } = await store.exportItems({ format, pack: 'images' });
        const b = await createImageBitmap(files[0].blob);
        const o = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true });
        o.drawImage(b, 0, 0);
        const row = o.getImageData(0, b.height >> 1, b.width, 1).data;
        const reds = [];
        for (let i = (b.width >> 1) - 50; i < (b.width >> 1) + 50; i++) reds.push(row[i * 4]);
        return { type: files[0].blob.type, size: [b.width, b.height], corner: [...o.getImageData(3, 3, 1, 1).data], stripes: reds.filter((v, i) => i && reds[i - 1] < 85 !== v < 85).length };
      };
      const { subjectBoxSize } = await import('./js/imageproc.js');
      store.setPlacement?.({ type: 'original' });
      store.setOutputSize({ type: 'original' });
      store.setLook('fx.shadow.type', 'none');
      store.applyBackground({ type: 'color', color: [0, 0, 0, 0], presetId: 'transparent' });
      const jpg = await run('jpg');
      const png = await run('png');
      store.setOutputSize({ type: 'subjectBox' });
      const box = await run('png');
      // Without its cut-out or background the photo would come out wrong, so it must count as failed.
      const item = store.allItemsInOrder()[0];
      const broken = [];
      const attempt = async (name) => broken.push(`${name}: ${await store.exportItems({ pack: 'images' }).then(() => 'exported', () => 'failed')}`);
      const cut = store.getBlob(item.cutoutBlobId);
      store.blobs.set(item.cutoutBlobId, new Blob(['broken'], { type: 'image/png' }));
      await attempt('broken cut-out');
      store.blobs.delete(item.cutoutBlobId);
      await attempt('missing cut-out');
      store.blobs.set(item.cutoutBlobId, cut);
      store.applyBackground({ type: 'image', blobId: 'blob_gone' });
      await attempt('missing background');
      return { jpg, png, box, broken: broken.join(), hint: subjectBoxSize(item) };
    });
    check(r.broken === 'broken cut-out: failed,missing cut-out: failed,missing background: failed', r.broken);
    check(r.jpg.type === 'image/jpeg' && r.jpg.corner.join() === '255,255,255,255', `JPG background should be white: ${r.jpg.corner}`);
    check(r.png.corner[3] === 0, 'PNG background should stay transparent');
    check(r.png.size.join() === '4000,3000' && r.png.stripes > 45, `fine detail was lost in the export: ${JSON.stringify(r.png)}`);
    check(Math.abs(r.box.size[0] - 2400) < 12 && Math.abs(r.box.size[1] - 1800) < 12 && r.box.stripes > 45, `subject box should be full size: ${JSON.stringify(r.box)}`);
    check(r.box.size.join() === [r.hint.width, r.hint.height].join(), `size shown ${JSON.stringify(r.hint)}, exported ${r.box.size}`);
    return page;
  },

  /** Center places the product, not the photo, and treats sides where it is cut off like Photoroom does. */
  async center() {
    const page = await open(phone);
    const r = await page.evaluate(async () => {
      const { cutoutFromMask, defaultDoc, croppedSideNames } = await import('./js/imageproc.js');
      const { renderItem } = await import('./js/render-item.js');
      const toBlob = (c) => new Promise((ok) => c.toBlob(ok));
      const draw = (w, h, rects) => {
        const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const x = c.getContext('2d');
        for (const [colour, ...rect] of rects) {
          x.fillStyle = colour;
          x.fillRect(...rect);
        }
        return c;
      };
      const [W, H] = [900, 1200];
      /** Gaps around the product on a 1000 x 1000 canvas, in percent: left, right, top, bottom. */
      const gaps = async (rect, placement = {}, { specks = [], maxDim } = {}) => {
        const photo = await toBlob(draw(W, H, [['#c96', 0, 0, W, H], ['#111', ...rect]]));
        const cut = await cutoutFromMask(photo, draw(W, H, [['#000', ...rect], ...specks.map((s) => ['#000', ...s])]));
        const doc = defaultDoc();
        doc.placement = { ...doc.placement, ...placement };
        doc.outputSize = { type: 'custom', width: 1000, height: 1000 };
        const item = { sourceBlobId: 'photo', cutoutBlobId: 'cut', cutoutBox: cut.box, sourceDims: { width: W, height: H }, doc };
        const c = await renderItem(item, (id) => (id === 'photo' ? photo : cut.blob), { maxDim });
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let [x0, y0, x1, y1] = [c.width, c.height, -1, -1];
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
          const p = (y * c.width + x) * 4;
          if (d[p + 3] < 128 || d[p] > 80) continue;
          [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
        }
        const pc = (v, of) => Math.round((v / of) * 1000) / 10;
        return { gaps: [pc(x0, c.width), pc(c.width - 1 - x1, c.width), pc(y0, c.height), pc(c.height - 1 - y1, c.height)], sides: croppedSideNames(item).join() };
      };
      const jersey = [0, 200, 900, 1000]; // cut off left, right and at the bottom, like a close-up of a shirt
      const whole = [100, 500, 400, 600]; // low and to the left, not cut off
      return {
        whole: await gaps(whole),
        jersey: await gaps(jersey),
        preview: await gaps(jersey, {}, { maxDim: 400 }),
        off: await gaps(jersey, { ignoreCropped: false }),
        fill: await gaps(jersey, { mode: 'fill' }),
        original: await gaps(jersey, { type: 'original' }),
        left: await gaps([0, 300, 500, 500]),
        leftFlipped: await gaps([0, 300, 500, 500], { flipH: true }),
        corner: await gaps([0, 0, 500, 500]),
        opposite: await gaps([0, 300, 900, 400]),
        turned: await gaps(whole, { rotation: 90 }),
        speck: await gaps(whole, {}, { specks: [[850, 10, 12, 12]] }),
        pair: await gaps([100, 500, 200, 600], {}, { specks: [[600, 500, 60, 60]] }),
      };
    });
    const like = (name, want, sides) => {
      const { gaps, sides: got } = r[name];
      check(gaps.every((g, i) => Math.abs(g - want[i]) <= 0.7), `${name}: gaps are ${gaps}, expected ${want}`);
      if (sides !== undefined) check(got === sides, `${name}: cut off at "${got}", expected "${sides}"`);
    };
    like('whole', [19.3, 19.3, 4, 4], '');
    like('jersey', [6.8, 6.8, 4, 0], 'left,right,bottom');
    like('preview', [6.8, 6.8, 4, 0]);
    like('off', [8.6, 8.6, 4, 4]);
    like('fill', [4, 4, 0, 0]);
    like('original', [12.5, 12.5, 16.7, 0]);
    like('left', [0, 8, 4, 4], 'left');
    like('leftFlipped', [8, 0, 4, 4]);
    like('corner', [0, 4, 0, 4], 'left,top');
    like('opposite', [0, 0, 27.8, 27.8], 'left,right');
    like('turned', [4, 4, 19.3, 19.3]);
    like('speck', [19.3, 19.3, 4, 4], '');
    check(r.pair.gaps[1] > 15, `a small second piece should count: ${r.pair.gaps}`);

    // The switch: Fit / Fill only without it, and turning it back on ends Fill.
    await importDemo(page);
    await page.locator('.tile').first().tap();
    await page.tap('[data-tabbar="edit"]');
    await page.tap('[data-tab="layout"]');
    const placement = () => page.evaluate(() => window.__rePhotoroom.store.firstSelected.doc.placement);
    const box = page.locator('[data-insp="ignore-cropped"]');
    check(await box.isChecked() && !(await page.isVisible('[data-insp="placement-fill"]')), 'the switch should be on, without Fit / Fill');
    await page.shot('13-center');
    await page.locator('.check:has([data-insp="ignore-cropped"])').tap();
    check((await placement()).ignoreCropped === false && !(await box.isChecked()), 'the switch should turn off');
    await page.tap('[data-insp="placement-fill"]');
    await page.shot('14-center-off');
    await page.locator('.check:has([data-insp="ignore-cropped"])').tap();
    const p = await placement();
    check(p.ignoreCropped === true && p.mode === 'fit', `turning the switch on should end Fill: ${JSON.stringify(p)}`);
    await page.tap('[data-insp="placement-original"]');
    check((await box.count()) === 0 && (await page.isVisible('[data-insp="placement-fill"]')), 'Original has no padding to ignore');
    await page.noOverflow('layout tab');
    return page;
  },

  /** Improve lighting: the tones, only the product, the same in previews and exports, and the switch. */
  async lighting() {
    const page = await open(phone);
    const r = await page.evaluate(async () => {
      const { measureLight, applyLight } = await import('./js/light.js');
      const { defaultDoc } = await import('./js/imageproc.js');
      const { renderItem } = await import('./js/render-item.js');
      const canvas = (w, h, rects) => {
        const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const x = c.getContext('2d');
        for (const [colour, ...rect] of rects) {
          x.fillStyle = colour;
          x.fillRect(...rect);
        }
        return c;
      };
      /** Brightens a picture of equal stripes and returns the new colours. */
      const tones = (...colours) => {
        const c = canvas(400, 1200, colours.map((v, i) => [`rgb(${v})`, (i * 400) / colours.length, 0, 400 / colours.length, 1200]));
        const gain = measureLight(c, 400, 1200);
        applyLight(c, gain);
        return { gain, out: colours.map((_, i) => [...c.getContext('2d').getImageData(((i + 0.5) * 400) / colours.length, 1100, 1, 1).data.slice(0, 3)]) };
      };
      const ramp = tones(...Array.from({ length: 40 }, (_, i) => Array(3).fill(i * 5)));

      const blob = (c) => new Promise((ok) => c.toBlob(ok));
      const shapes = [['rgb(20,20,30)', 200, 300, 500, 600], ['rgb(206,207,212)', 300, 400, 200, 200]];
      const photo = await blob(canvas(900, 1200, [['rgb(120,90,60)', 0, 0, 900, 1200], ...shapes]));
      const cut = await blob(canvas(900, 1200, shapes));
      /** Colours of the backdrop, the black and the white part. */
      const draw = async (light, background, { maxDim, cutout = true } = {}) => {
        const doc = { ...defaultDoc(), background, outputSize: { type: 'original' } };
        doc.placement.type = 'original';
        doc.placement.insetPct = 0;
        doc.fx.adjust = { light };
        const item = { sourceBlobId: 'photo', cutoutBlobId: cutout ? 'cut' : null, cutoutBox: { x: 200, y: 300, w: 500, h: 600 }, sourceDims: { width: 900, height: 1200 }, doc };
        const c = await renderItem(item, (id) => (id === 'photo' ? photo : cut), { maxDim });
        return [[60, 60], [250, 800], [400, 500]].map(([x, y]) => c.getContext('2d').getImageData((x * c.width) / 900, (y * c.height) / 1200, 1, 1).data[0]);
      };
      const grey = { type: 'color', color: [200, 200, 200, 1] };
      return {
        jersey: tones([19, 20, 32], [23, 23, 36], [205, 3, 34], [206, 207, 219]),
        bright: tones([30, 30, 30], [252, 252, 252]),
        black: tones([14, 14, 16], [30, 30, 32], [44, 44, 46]),
        ramp: ramp.out.map((v) => v[0]),
        off: await draw(false, grey),
        on: await draw(true, grey),
        preview: await draw(true, grey, { maxDim: 400 }),
        whole: await draw(true, { type: 'original' }),
        uncut: await draw(true, grey, { cutout: false }),
      };
    });
    const text = JSON.stringify(r);
    const [black, , red, white] = r.jersey.out;
    // Photoroom takes this jersey's black to about 22, its red to 244 and its white to 236.
    check(black[0] <= 28 && red[0] >= 228 && white[0] >= 232 && white[0] < 253, `jersey tones: ${text}`);
    check(r.bright.gain === 1 && r.bright.out[0][0] === 30, `a bright photo should not change: ${text}`);
    check(r.black.out[1][0] <= 38, `a black product should stay black: ${text}`);
    check(r.ramp.every((v, i) => !i || v > r.ramp[i - 1]), `tones should keep their order: ${text}`);
    check(r.off.join() === '200,20,206', `off should change nothing: ${text}`);
    check(r.on[0] === 200 && r.on[2] > 230, `only the product should change: ${text}`);
    check(r.on.every((v, i) => Math.abs(v - r.preview[i]) <= 1), `preview and export should match: ${text}`);
    check(r.whole[0] > 125 && r.whole[2] > 225, `a photo with its own background should change as a whole: ${text}`);
    check(r.uncut[2] > 225, `a photo without a cut-out should change too: ${text}`);

    await importDemo(page);
    await page.locator('.tile').first().tap();
    await page.tap('[data-tabbar="edit"]');
    await page.tap('[data-tab="adjust"]');
    const lights = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => !!i.doc.fx.adjust?.light));
    const box = page.locator('[data-p="L.fx.adjust.light"]');
    await page.locator('.switch-row:has([data-p="L.fx.adjust.light"])').tap();
    check((await box.isChecked()) && (await lights())[0], 'the switch should turn on');
    check((await page.inputValue('[data-p="L.fx.adjust.brightness"]')) === '0', 'the sliders should not move');
    await page.waitForTimeout(400);
    await page.shot('15-lighting');
    await page.noOverflow('adjust tab');
    await page.evaluate(() => window.__rePhotoroom.goBack());
    await page.tap('[data-tabbar="apply-all"]');
    check((await lights()).every(Boolean), 'Apply to all should copy the switch');
    await page.tap('#btnUndo');
    await page.tap('#btnUndo');
    check(!(await lights()).some(Boolean), 'undo should turn it off again');
    return page;
  },

  /** The photo editor's effects in Batch, and what happens to the settings of older batches. */
  async effects() {
    const page = await open(phone);
    await importDemo(page);
    // As saved in December 2026: a shadow in pixels, and colours for the whole picture.
    await page.evaluate(() => {
      const { store } = window.__rePhotoroom;
      for (const { doc } of store.allItemsInOrder()) {
        delete doc.fx;
        Object.assign(doc, { shadow: { type: 'floating', intensity: 50, blur: 24, dx: 6, dy: 20 }, adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 0 }, background: { type: 'color', color: [220, 220, 225, 1] } });
      }
      store.allItemsInOrder()[1].doc.adjust.brightness = -20;
      store.touch();
    });
    const docs = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => JSON.parse(JSON.stringify(i.doc))));
    /** How much of the first photo's picture changes visibly, in percent. */
    const change = async (action) => {
      const draw = () => page.evaluate(async () => {
        const { store } = window.__rePhotoroom;
        const { renderItem } = await import('./js/render-item.js');
        const c = await renderItem(store.allItemsInOrder()[0], store.getBlob, { maxDim: 300 });
        return [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data];
      });
      const a = await draw();
      await action();
      const b = await draw();
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some((k) => Math.abs(a[i + k] - b[i + k]) > 8)) n++;
      return (400 * n) / a.length;
    };
    const effective = async (name, action, least = 0.5) => {
      const by = await change(action);
      check(by > least, `${name} changed only ${by.toFixed(2)}% of the picture`);
    };

    await page.evaluate(() => { const { store } = window.__rePhotoroom; for (const i of store.allItemsInOrder().slice(0, 2)) store.selectItem(i.id, { toggle: true }); });
    await page.tap('[data-tabbar="edit"]');
    await page.tap('.insp-tab[data-tab="shadow"]');
    check((await page.innerText('.insp-body .seg .active')) === '2D' && (await docs())[0].shadow.type === 'floating', 'an older shadow should show as a 2D one, still unchanged');
    const same = await change(() => slide(page, 'L.fx.shadow.intensity', 50));
    let d = await docs();
    check(same < 1 && !d[0].shadow && d[0].fx.shadow.type === 'drop' && d[1].fx.shadow.type === 'drop' && d[2].shadow, `converting a shadow changed ${same.toFixed(2)}% of the picture: ${JSON.stringify(d[0])}`);
    await effective('Soft', () => page.tap('[data-set="L.fx.shadow.type"]:has-text("Soft")'));
    d = await docs();
    check(d[1].fx.shadow.type === 'soft' && d[1].fx.shadow.hardness === 15, `both photos should get the soft shadow: ${JSON.stringify(d[1].fx)}`);
    await page.waitForTimeout(400);
    await page.shot('18-shadow');
    await page.noOverflow('shadow tab');
    await page.evaluate(() => window.__rePhotoroom.store.undo());
    d = await docs();
    check(d[1].fx.shadow.type === 'drop' && d[1].fx.shadow.hardness === 20, 'one undo should take back the choice and what came with it');
    await page.tap('[data-resetlook="shadow"]');
    check((await docs())[0].fx.shadow.blur === 6.5, 'Reset should bring back the shadow of new photos');

    await page.tap('.insp-tab[data-tab="adjust"]');
    check(!(await page.isVisible('[data-group="Whole picture"]')), 'the first photo has no settings for the whole picture');
    await effective('Warmth', () => slide(page, 'L.fx.adjust.warmth', 80), 5);
    check((await docs())[1].adjust.brightness === -20, 'settings for the whole picture should stay');
    const group = async (name) => page.tap(`[data-group="${name}"] summary`);
    await group('Filter');
    await effective('Mono', () => page.tap('[data-set="L.fx.filter.name"]:has-text("Mono")'), 5);
    await group('Outline');
    await effective('Outline', () => page.locator('.check:has([data-p="L.fx.outline.on"])').tap());
    await group('Reflection');
    await page.evaluate(() => window.__rePhotoroom.store.setPlacement({ insetPct: 20 }));
    await effective('Reflection', () => page.locator('.check:has([data-p="L.fx.reflection.on"])').tap());
    await group('Blend and pattern');
    await effective('Opacity', () => slide(page, 'L.opacity', 50), 5);
    await page.evaluate(() => window.__rePhotoroom.store.undo());
    await effective('Match background', () => page.evaluate(() => {
      const { store } = window.__rePhotoroom;
      store.applyBackground({ type: 'color', color: [200, 60, 40, 1] });
      store.setLook('fx.match', true);
    }), 5);
    await page.waitForTimeout(400);
    await page.shot('19-effects');
    await page.noOverflow('adjust tab');

    // Older settings of the whole picture can be removed.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.selectItem(store.allItemsInOrder()[1].id); });
    await page.tap('[data-resetlook="whole"]');
    check(!(await docs())[1].adjust && (await docs())[1].fx.filter.name === 'mono' && !(await page.isVisible('[data-group="Whole picture"]')), 'the settings for the whole picture should be gone, the rest kept');

    // Gradients and pictures.
    await page.evaluate(() => { const { store } = window.__rePhotoroom; store.selectItem(store.allItemsInOrder()[0].id); });
    await page.tap('.insp-tab[data-tab="background"]');
    await page.tap('[data-preset="pastelBlue"]');
    await effective('Angle', () => slide(page, 'D.bg.angle', 90), 5);
    await effective('From', () => slide(page, 'D.bg.from', '#ff0000'), 5);
    check((await docs())[0].background.from.join() === '255,0,0', 'colours should be stored as before');
    await page.tap('.insp-tab[data-tab="ai"]');
    await page.tap('[data-prompt="wooden table"]');
    await page.waitForSelector('[data-scene="3"]');
    await effective('AI background', () => page.tap('[data-scene="1"]'), 5);
    await page.waitForSelector('[data-recent="0"]');
    await page.tap('.insp-tab[data-tab="background"]');
    await effective('Background blur', () => slide(page, 'D.bg.blur', 70));
    await effective('Background zoom', () => slide(page, 'D.bg.zoom', 220), 5);
    await page.waitForTimeout(400);
    await page.shot('20-background');
    await page.noOverflow('background tab');

    // Apply to all copies everything, over older settings too.
    await page.evaluate(() => window.__rePhotoroom.goBack());
    await page.tap('[data-tabbar="apply-all"]');
    d = await docs();
    check(d.every((x) => JSON.stringify(x) === JSON.stringify(d[0])) && d[5].fx.outline.on && !d[5].shadow, `Apply to all should copy every effect: ${JSON.stringify(d[5])}`);
    await page.evaluate(() => { document.querySelector('.grid-scroll').scrollTop = 0; });
    await page.waitForTimeout(1200);
    await page.shot('21-all');
    return page;
  },

  /** New photos start on a white square with a soft shadow, also in batches saved before that was the default. */
  async newPhotoLook() {
    const page = await open(phone);
    const r = await page.evaluate(async (photos) => {
      const { store } = window.__rePhotoroom;
      const { makeDemoFiles } = await import(photos);
      const add = async (background) => {
        await store.createProject('Look');
        if (background !== undefined) store.project.defaultBackground = background;
        await store.addFiles((await makeDemoFiles(12)).slice(0, 1));
        while (store.allItemsInOrder()[0].status !== 'ready') await new Promise((ok) => setTimeout(ok, 20));
        return store.allItemsInOrder()[0].doc;
      };
      const old = await add({ type: 'color', color: [0, 0, 0, 0] });
      const chosen = await add({ type: 'color', color: [0, 0, 0, 0], presetId: 'transparent' });
      const black = await add({ type: 'color', color: [0, 0, 0, 1] });
      const doc = await add();
      store.selectAll();
      const { files } = await store.exportItems({ format: 'png', pack: 'images' });
      const b = await createImageBitmap(files[0].blob);
      const x = new OffscreenCanvas(b.width, b.height).getContext('2d');
      x.drawImage(b, 0, 0);
      return { doc, old: old.background, chosen: chosen.background, black: black.background, size: [b.width, b.height], corner: [...x.getImageData(3, 3, 1, 1).data] };
    }, PHOTOS);
    const { background, placement, outputSize, fx: { shadow } } = r.doc;
    check(background.presetId === 'white' && r.old.presetId === 'white', `new photos should be on white: ${JSON.stringify(r)}`);
    check(r.chosen.presetId === 'transparent' && r.black.color.join() === '0,0,0,1', 'a chosen default background should be kept');
    check(placement.type === 'center' && placement.insetPct === 4 && outputSize.type === 'custom', `layout: ${JSON.stringify(r.doc)}`);
    check([shadow.type, shadow.intensity, shadow.blur, shadow.dx, shadow.dy].join() === 'drop,35,6.5,0,1.7', `shadow: ${JSON.stringify(shadow)}`);
    check(r.size.join() === '1512,1512' && r.corner.join() === '255,255,255,255', `export: ${r.size} ${r.corner}`);
    return page;
  },

  /** Batch shares the photo editor's list of sizes. */
  async resize() {
    const page = await open(phone);
    await importDemo(page);
    await page.tap('[data-tabbar="select"]');
    for (const i of [0, 1]) await page.locator('.tile').nth(i).tap();
    await page.tap('[data-tabbar="edit"]');
    await page.tap('[data-tab="layout"]');
    await page.shot('16-resize');
    await page.tap('[data-insp="size-list"]');
    check((await page.locator('.size-row').count()) === 57, `expected 57 sizes, got ${await page.locator('.size-row').count()}`);
    await page.shot('17-sizes');
    await page.noOverflow('size list');
    await page.fill('#sizeSearch', 'amaz');
    check((await page.locator('.size-row').count()) === 1, 'the search should narrow the list');
    await page.tap('.size-row');
    check(!(await page.locator('.modal-backdrop:not(.leaving)').count()), 'choosing a size should close the list');
    const sizes = await page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().slice(0, 3).map(({ doc: { outputSize: o } }) => (o.type === 'custom' ? `${o.width}x${o.height}` : o.type)));
    check(sizes.join() === '2000x2000,2000x2000,1512x1512', `sizes: ${sizes}`);
    check((await page.inputValue('#outW')) === '2000', 'the chosen size should show under Custom');
    await page.fill('#outW', '8192');
    await page.locator('#outW').blur();
    check((await page.inputValue('#outW')) === '4096', 'a size should not go past what the export delivers');
    await page.fill('#outW', '2000');
    await page.locator('#outW').blur();
    await page.tap('[data-insp="size-list"]');
    check((await page.locator('.size-row.active').innerText()).startsWith('Amazon'), 'the current size should be marked');
    await page.evaluate(() => window.__rePhotoroom.goBack());
    check(!(await page.locator('.modal-backdrop:not(.leaving)').count()), 'back should close the list');
    await page.tap('[data-insp="size-original"]');
    check(await page.evaluate(() => window.__rePhotoroom.store.firstSelected.doc.outputSize.type === 'original'), 'Original should still work');
    return page;
  },

  /** The uploadable site in WebKit, the engine behind every iPhone browser. */
  async iphone() {
    if (!existsSync(webkit.executablePath())) return console.log('  iphone skipped: WebKit is not installed');
    const engine = await webkit.launch();
    const site = await serve('site');
    const { defaultBrowserType, ...iphone } = devices['iPhone 15'];
    const page = await open(iphone, {
      url: site.url,
      path: '',
      engine,
      init: () => {
        window.shared = [];
        navigator.canShare = () => true;
        navigator.share = async ({ files }) => void window.shared.push(files.map((f) => `${f.name}:${f.type}:${f.size > 0}`));
      },
    });
    check(await page.isVisible('#installHint'), 'the install hint should show in Safari');
    await page.shot('11-iphone');
    await page.noOverflow('iphone home');
    const top = async (where) => {
      for (const [colorScheme, colour] of [['dark', 'rgb(18, 18, 18)'], ['light', 'rgb(240, 240, 240)']]) {
        await page.emulateMedia({ colorScheme });
        const got = await page.evaluate(topEdge);
        check(got === colour, `${where}, ${colorScheme}: ${got}`);
      }
    };
    await top('home');
    await page.tap('#installHintHow');
    await page.tap('#howOk');
    await page.tap('#installHintClose');
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    check(!(await page.isVisible('#installHint')), 'a dismissed hint should stay hidden');
    const [take, batch] = await Promise.all(['[data-home="camera"]', '#openBatch'].map((s) => page.locator(s).boundingBox()));
    check(batch.y >= take.y + take.height && batch.width === take.width && batch.height >= 44, 'Batch edit should sit below Take photo, just as wide');
    await page.tap('#openBatch');
    await page.waitForFunction(() => window.__rePhotoroom?.store.project);
    await page.shot('11-iphone-batch');
    await page.noOverflow('iphone');
    await top('empty batch');
    await importDemo(page);
    await page.locator('.tile').first().tap();
    await top('photo selected');
    await page.tap('[data-tabbar="edit"]');
    await page.waitForSelector('.stage-canvas canvas');
    await top('editing');
    await page.tap('[data-preset="pastelBlue"]');
    await page.tap('[data-tab="adjust"]');
    /** Corner and middle: the background and the product. */
    const pixels = () => page.evaluate(() => {
      const c = document.querySelector('.stage-canvas canvas');
      return [3, c.width / 2].map((v) => c.getContext('2d').getImageData(v, v, 1, 1).data.slice(0, 3).reduce((a, b) => a + b));
    });
    await page.waitForTimeout(500);
    const before = await pixels();
    await slide(page, 'L.fx.adjust.brightness', -60);
    await page.waitForTimeout(700);
    const dark = await pixels();
    check(dark[0] === before[0] && dark[1] < before[1] * 0.6, `brightness should change the product only (${before} -> ${dark})`);
    // Settings of older batches, for the whole picture.
    await page.evaluate(() => window.__rePhotoroom.store.setLook('adjust.brightness', -60));
    await page.waitForTimeout(700);
    check((await pixels())[0] < before[0] * 0.6, `older brightness has no effect in WebKit (${before} -> ${await pixels()})`);
    await page.evaluate(() => window.__rePhotoroom.store.resetLook('whole'));
    await page.shot('12-iphone-adjust');
    await page.tap('[data-insp="close-inspector"]');
    await page.waitForSelector('.inspector', { state: 'hidden' });
    await page.tap('#btnSelClose');
    await page.tap('[data-tabbar="export"]');
    await page.tap('#exStart');
    await page.waitForSelector('#rdShare');
    check(!(await page.isVisible('#rdSave')), 'iPhone should only offer the share sheet');
    await page.tap('#rdShare');
    await page.waitForFunction(() => window.shared.length === 1);
    const shared = await page.evaluate(() => window.shared[0]);
    check(shared.length === 12 && shared.every((s) => /\.(png|jpg):image\/(png|jpeg):true$/.test(s)), `bad shared files: ${shared[0]}`);
    await page.tap('#rdDone');
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForFunction(() => window.__rePhotoroom?.store.itemCount === 12);
    await page.waitForSelector('.tile.has-preview');
    const errors = page.errors;
    await engine.close();
    site.close();
    return { errors };
  },

  /** With the headers for threads, Safari blocks model workers that start at the same time. */
  async safariEnhance() {
    if (!existsSync(webkit.executablePath())) return console.log('  safariEnhance skipped: WebKit is not installed');
    const engine = await webkit.launch();
    const page = await open({}, { engine });
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    const last = await page.evaluate(async () => {
      const { enhancePhoto } = await import('./js/studio/enhance.js');
      const [src, out] = [300, 600].map((side) => Object.assign(document.createElement('canvas'), { width: side, height: side }));
      src.getContext('2d').fillRect(50, 50, 200, 200);
      let step;
      await enhancePhoto(src, out, (p) => (step = p), new AbortController().signal);
      return { ...step, isolated: self.crossOriginIsolated };
    });
    check(last.isolated && last.done === last.total, `Enhance did not finish with threads: ${JSON.stringify(last)}`);
    const errors = page.errors;
    await engine.close();
    return { errors };
  },

  /** Exports in the folder with the app's old name move to the new one. The plugin's web version stands in for a phone. */
  async oldExports() {
    const app = await serve('www');
    const page = await open(phone, { url: app.url, path: 'index.html' });
    const { outputFiles } = await build({ stdin: { contents: "export * from '@capacitor/filesystem'", resolveDir: '.' }, bundle: true, write: false, format: 'iife', globalName: 'files' });
    const plugin = () => page.addScriptTag({ content: outputFiles[0].text });
    await plugin();
    await page.evaluate(async () => {
      const { Directory, Filesystem } = window.files;
      for (const path of ['rePhotoroom/Shoes 1/a.txt', 'rePhotoroom/Shoes 1/b.txt', 'rePhotoroom/Bags 2/c.txt', 'ReBatch/Hats 3/d.txt']) await Filesystem.writeFile({ directory: Directory.Documents, path, data: btoa(path), recursive: true });
    });
    await page.reload();
    await page.waitForSelector('body[data-ready]');
    await plugin();
    const names = (path) => page.evaluate((path) => window.files.Filesystem.readdir({ directory: window.files.Directory.Documents, path }).then((r) => r.files.map((f) => f.name).sort().join(), () => 'none'), path);
    for (let i = 0; i < 50 && await names('rePhotoroom') !== 'none'; i++) await page.waitForTimeout(100);
    check(await names('rePhotoroom') === 'none', 'the old folder should be gone');
    check(await names('ReBatch') === 'Bags 2,Hats 3,Shoes 1' && await names('ReBatch/Shoes 1') === 'a.txt,b.txt', `exports were lost: ${await names('ReBatch')} / ${await names('ReBatch/Shoes 1')}`);
    const text = await page.evaluate(async () => (await window.files.Filesystem.readFile({ directory: window.files.Directory.Documents, path: 'ReBatch/Bags 2/c.txt' })).data);
    check(text === btoa('rePhotoroom/Bags 2/c.txt'), 'a moved file changed');
    app.close();
    return page;
  },

  async offline() {
    const site = await serve('.');
    const page = await open(phone, { url: site.url });
    await page.evaluate(() => navigator.serviceWorker.ready);
    site.close();
    await page.goto(site.url);
    await page.waitForSelector('body[data-ready]');
    await page.click('#openBatch');
    await page.waitForFunction(() => window.__rePhotoroom);
    page.errors = [];
    return page;
  },
};

const only = process.argv.slice(2);
const results = await Promise.all(
  Object.entries(scenarios).filter(([n]) => !only.length || only.includes(n)).map(async ([name, run]) => {
    try {
      const page = await run();
      if (!page) return true;
      check(!page.errors.length, `console errors: ${page.errors.join(' | ')}`);
      console.log(`ok    ${name}`);
      return true;
    } catch (e) {
      console.log(`FAIL  ${name}: ${e.message}`);
      return false;
    }
  }),
);
await browser.close();
web.close();
process.exit(results.every(Boolean) ? 0 : 1);
