/**
 * Default: copies the static web app to www/ and adds the native bridge for Capacitor.
 * --site:  copies it to site/ as a plain website, ready to upload to any HTTPS host.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const site = process.argv.includes('--site');
const out = site ? 'site' : 'www';
await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const path of ['js', 'icons', 'styles.css', 'manifest.webmanifest']) await cp(path, `${out}/${path}`, { recursive: true });
if (site) {
  for (const path of ['index.html', 'sw.js', '.nojekyll']) await cp(path, `site/${path}`);
  console.log('Built site/');
  process.exit();
}

await build({ entryPoints: ['native/bridge.js'], outfile: 'www/native.js', bundle: true, minify: true, format: 'iife', target: ['chrome107', 'safari16'] });

const entry = '<script type="module" src="./js/app.js"></script>';
const html = await readFile('index.html', 'utf8');
if (!html.includes(entry)) throw new Error('index.html: app.js script tag not found');
await writeFile('www/index.html', html.replace(entry, `<script src="./native.js"></script>\n    ${entry}`));
console.log('Built www/');
