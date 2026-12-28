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

const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const serve = (root) =>
  new Promise((ok) => {
    const s = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      try {
        const file = join(resolve(root), path === '/' ? 'index.html' : path);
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

async function open(options, { init, url = web.url, engine = browser } = {}) {
  const context = await engine.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && page.errors.push(m.text()));
  if (init) await page.addInitScript(init);
  await page.goto(url);
  await page.waitForFunction(() => window.__rePhotoroom?.store.project);
  page.shot = async (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });
  page.noOverflow = async (where) =>
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${where}: page is wider than the screen`);
  return page;
}
const importDemo = async (page) => {
  await page.click('#emptyDemo');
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
    await page.shot('3-selected');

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
    check(calls[1][2].join() === '137,80,78,71', 'images should be real PNG files');
    check(calls[3][1].length === 1 && calls[3][2].join() === '80,75,3,4', 'expected one real ZIP file');
    // Back button: workspace -> projects -> leave the app
    check((await page.evaluate(() => window.back())) !== false, 'back should be handled in the workspace');
    await page.waitForSelector('.project-card');
    check((await page.evaluate(() => window.back())) === false, 'back on the projects screen should leave the app');
    app.close();
    return page;
  },

  async desktop() {
    const page = await open({ viewport: { width: 1366, height: 820 } });
    await importDemo(page);
    check(!(await page.isVisible('#tabbar')), 'desktop should not show the tab bar');
    check(await page.isVisible('#btnExport'), 'desktop should keep its export button');
    await page.click('.tile');
    await page.click('[data-preset="black"]');
    await page.waitForTimeout(400);
    await page.shot('10-desktop');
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

  /** The uploadable site in WebKit, the engine behind every iPhone browser. */
  async iphone() {
    if (!existsSync(webkit.executablePath())) return console.log('  iphone skipped: WebKit is not installed');
    const engine = await webkit.launch();
    const site = await serve('site');
    const { defaultBrowserType, ...iphone } = devices['iPhone 15'];
    const page = await open(iphone, {
      url: site.url,
      engine,
      init: () => {
        window.shared = [];
        navigator.canShare = () => true;
        navigator.share = async ({ files }) => void window.shared.push(files.map((f) => `${f.name}:${f.type}:${f.size > 0}`));
      },
    });
    check(await page.isVisible('#installHint'), 'the install hint should show in Safari');
    await page.shot('11-iphone');
    await page.noOverflow('iphone');
    await page.tap('#installHintClose');
    await importDemo(page);
    await page.locator('.tile').first().tap();
    await page.tap('[data-tabbar="edit"]');
    await page.waitForSelector('.stage-canvas canvas');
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
    check(!(await page.isVisible('#installHint')), 'a dismissed hint should stay hidden');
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
