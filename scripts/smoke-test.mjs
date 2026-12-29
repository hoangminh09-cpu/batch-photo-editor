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
import { chromium, devices, webkit } from 'playwright-core';
import { topEdge } from './top-edge.js';

const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const PHOTOS = '/scripts/test-photos.js';
const serve = (root) =>
  new Promise((ok) => {
    const s = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      try {
        // The test photos are not part of the built apps.
        const file = path === PHOTOS ? join(resolve('.'), path) : join(resolve(root), path === '/' ? 'index.html' : path);
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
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
const phone = { ...devices['Pixel 7'], defaultBrowserType: undefined };
delete phone.defaultBrowserType;

const scenarios = {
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
    check((await size()) === 0 && (await bar()).join() === 'Projects,Add,Select,Export', 'the cross should end the selection');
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
      const moved = (await page.locator('.inspector').boundingBox()).y - sheet.y;
      await page.waitForTimeout(150); // held still, so not a flick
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
    await page.tap('[data-tabbar="projects"]');
    await page.waitForSelector('.project-card');
    await page.shot('6-projects');
    await page.noOverflow('projects');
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
              return 'Documents/rePhotoroom';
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
      await page.waitForSelector('#rdSave');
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
    // Back button: workspace -> projects -> home -> leave the app
    check((await page.evaluate(() => window.back())) !== false, 'back should be handled in the workspace');
    await page.waitForSelector('.project-card');
    await page.shot('9-projects');
    check((await page.evaluate(() => window.back())) !== false, 'back should be handled on the projects screen');
    await page.waitForSelector('body[data-ready][data-view="home"]');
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
    await b.evaluate(() => { const { store } = window.__rePhotoroom; return store.deleteProject(store.project.id); });
    await a.waitForFunction(() => !window.__rePhotoroom.store.project && window.__rePhotoroom.view === 'projects');
    await a.waitForTimeout(800);
    check(!(await saved()), 'a deleted batch came back');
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
      store.closeProject();
      await store.deleteProject(second);
      const left = await count();
      await store.openProject(first);
      const whole = store.allItemsInOrder().every((i) => store.getBlob(i.sourceBlobId)?.size && store.getBlob(i.cutoutBlobId)?.size);
      await store.deleteProject(first);
      return { one, two, left, whole, end: await count() };
    }, PHOTOS);
    check(result.two === result.one * 2 && result.left === result.one && result.whole && result.end === 0, `wrong photos left: ${JSON.stringify(result)}`);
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
      store.setShadow({ type: 'none' });
      store.applyBackground({ type: 'color', color: [0, 0, 0, 0], presetId: 'transparent' });
      const jpg = await run('jpg');
      const png = await run('png');
      store.setOutputSize({ type: 'subjectBox' });
      return { jpg, png, box: await run('png'), hint: subjectBoxSize(store.allItemsInOrder()[0]) };
    });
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
      const { renderItem, cutoutFromMask, defaultDoc, croppedSideNames } = await import('./js/imageproc.js');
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
      const { renderItem, defaultDoc } = await import('./js/imageproc.js');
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
        doc.adjust.light = light;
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
    const lights = () => page.evaluate(() => window.__rePhotoroom.store.allItemsInOrder().map((i) => !!i.doc.adjust.light));
    const box = page.locator('[data-insp="light"]');
    await page.locator('.switch-row').tap();
    check((await box.isChecked()) && (await lights())[0], 'the switch should turn on');
    check((await page.inputValue('#adjBrightness')) === '0', 'the sliders should not move');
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
    const { background, placement, outputSize, shadow } = r.doc;
    check(background.presetId === 'white' && r.old.presetId === 'white', `new photos should be on white: ${JSON.stringify(r)}`);
    check(r.chosen.presetId === 'transparent' && r.black.color.join() === '0,0,0,1', 'a chosen default background should be kept');
    check(placement.type === 'center' && placement.insetPct === 4 && outputSize.type === 'custom', `layout: ${JSON.stringify(r.doc)}`);
    check([shadow.type, shadow.intensity, shadow.blur, shadow.dx, shadow.dy].join() === 'soft,35,18,0,12', `shadow: ${JSON.stringify(shadow)}`);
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
      for (const [colorScheme, colour] of [['dark', 'rgb(28, 28, 28)'], ['light', 'rgb(255, 255, 255)']]) {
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
    const pixel = () => page.evaluate(() => document.querySelector('.stage-canvas canvas').getContext('2d').getImageData(3, 3, 1, 1).data[0]);
    await page.waitForTimeout(500);
    const before = await pixel();
    await page.locator('#adjBrightness').evaluate((el) => {
      el.value = -60;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(700);
    check((await pixel()) < before * 0.6, `brightness has no effect in WebKit (${before} -> ${await pixel()})`);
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
