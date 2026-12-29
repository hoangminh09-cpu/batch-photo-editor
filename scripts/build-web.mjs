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
for (const path of ['js', 'models', 'icons', 'fonts', 'styles.css', 'studio.css', 'tool.css', 'manifest.webmanifest']) await cp(path, `${out}/${path}`, { recursive: true });
if (site) {
  for (const path of ['index.html', 'batch.html', 'studio.html', 'sw.js', '.nojekyll']) await cp(path, `site/${path}`);
  console.log('Built site/');
  process.exit();
}

await build({ entryPoints: ['native/bridge.js'], outfile: 'www/native.js', bundle: true, minify: true, format: 'iife', target: ['chrome107', 'safari16'] });

for (const [page, script] of [['index.html', 'studio/main.js'], ['batch.html', 'app.js']]) {
  const entry = `<script type="module" src="./js/${script}"></script>`;
  const html = await readFile(page, 'utf8');
  if (!html.includes(entry)) throw new Error(`${page}: ${script} script tag not found`);
  await writeFile(`www/${page}`, html.replace(entry, `<script src="./native.js"></script>\n    ${entry}`));
}
console.log('Built www/');
