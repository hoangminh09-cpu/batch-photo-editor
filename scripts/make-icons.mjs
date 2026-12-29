/** Draws every app icon and splash screen from the logo below, using installed Chrome. */
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright-core';

// Interface colors from styles.css: near-black ground, light grey squares, clay for the square being edited.
const DARK = '#262626', LIGHT = '#ebebeb', CLAY = '#eaad98', CLAY_ON_WHITE = '#99533b';
const logoSvg = (ink, mark) => `<g fill="${ink}"><rect x="14" y="14" width="15" height="15" rx="3"/><rect x="35" y="14" width="15" height="15" rx="3"/><rect x="14" y="35" width="15" height="15" rx="3"/><rect x="37" y="37" width="11" height="11" rx="2" fill="none" stroke="${mark}" stroke-width="4"/></g>`;
// logo: share of the image the 64-unit logo box takes up
const svg = (w, h, { bg = DARK, ink = LIGHT, mark = CLAY, logo = 1, radius = 0 }) => {
  const s = (Math.min(w, h) * logo) / 64;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${bg ? `<rect width="${w}" height="${h}" rx="${radius * w}" fill="${bg}"/>` : ''}<g transform="translate(${w / 2 - 32 * s} ${h / 2 - 32 * s}) scale(${s})">${logoSvg(ink, mark)}</g></svg>`;
};

const jobs = [
  ['icons/icon-192.png', 192, 192, { radius: 0.22 }],
  ['icons/icon-512.png', 512, 512, { radius: 0.22 }],
  ['icons/maskable-512.png', 512, 512, { logo: 0.85 }],
  ['icons/apple-touch-icon.png', 180, 180, {}],
];
const res = 'android/app/src/main/res';
if (existsSync(res)) {
  for (const [name, k] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    jobs.push([`${res}/mipmap-${name}/ic_launcher.png`, 48 * k, 48 * k, { radius: 0.22 }]);
    jobs.push([`${res}/mipmap-${name}/ic_launcher_round.png`, 48 * k, 48 * k, { radius: 0.5, logo: 0.85 }]);
    jobs.push([`${res}/mipmap-${name}/ic_launcher_foreground.png`, 108 * k, 108 * k, { bg: null, logo: 0.62 }]);
    jobs.push([`${res}/drawable-port-${name}/splash.png`, 320 * k, 480 * k, { bg: '#ffffff', ink: DARK, mark: CLAY_ON_WHITE, logo: 0.4 }]);
    jobs.push([`${res}/drawable-land-${name}/splash.png`, 480 * k, 320 * k, { bg: '#ffffff', ink: DARK, mark: CLAY_ON_WHITE, logo: 0.4 }]);
  }
  jobs.push([`${res}/drawable/splash.png`, 480, 320, { bg: '#ffffff', ink: DARK, mark: CLAY_ON_WHITE, logo: 0.4 }]);
}
const assets = 'ios/App/App/Assets.xcassets';
if (existsSync(assets)) {
  jobs.push([`${assets}/AppIcon.appiconset/AppIcon-512@2x.png`, 1024, 1024, { opaque: true }]);
  for (const f of readdirSync(`${assets}/Splash.imageset`)) {
    if (f.endsWith('.png')) jobs.push([`${assets}/Splash.imageset/${f}`, 2732, 2732, { bg: '#ffffff', ink: DARK, mark: CLAY_ON_WHITE, logo: 0.14, opaque: true }]);
  }
}

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [path, w, h, opts] of jobs) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg(w, h, opts)}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, await page.screenshot({ omitBackground: !opts.opaque }));
}
await browser.close();
console.log(`Wrote ${jobs.length} images`);
