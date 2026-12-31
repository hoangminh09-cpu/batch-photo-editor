# ReBatch

A product-photo editor for the web, Android and iOS, built as a clean-room study project. It opens on one home screen (`index.html`), which also lists your saved work, designs and batches together:

- **Choose photo**, **Take photo** or a tool behind the **ReBatch** button opens the photo editor: one design at a time, with retouching, templates, resizing, collage and video.
- **Batch edit** starts a new batch (`batch.html`): up to 250 photos at once.

In Batch you import a batch of photos, get automatic cut-outs, style one image and apply that look to the whole batch, then export everything. No server is involved, and the website needs no build step or dependencies.

**Everything runs on your device.** Images, edits and thumbnails stay on the device (IndexedDB); nothing is uploaded, unless you connect your own AI service in the photo editor (see below).

> Personal study project. Not affiliated with, endorsed by, or containing code/assets from Photoroom.

---

## Batch features

| Area | What it does |
| --- | --- |
| **Import** | Images (PNG, JPG, WebP, AVIF, GIF, BMP), whole folders (each folder becomes a section), and drag & drop of files or folders. Up to 250 images per batch. |
| **Auto cut-out** | Each image is processed in a 3-at-a-time queue. Plain studio backdrops are removed by colour, instantly. Any other background goes to a subject-detection model that runs on the device. For close-ups where the model finds no subject, the background colours are learned from neighbouring photos in the section and removed where they reach the photo's edge; otherwise the whole photo is kept. **Redo cut-out** (select photos, then *More*) runs the model again on existing photos. |
| **Fix cut-out** | In a photo's menu, or in the bar when one photo is selected: tap the floor that was left and it goes, or drag to paint over it. *Restore* brings a missing part back in the same two ways. *Smaller* / *Larger* change what a tap took, *Brush* has the size and the soft edge, and *Reset* goes back to the automatic cut-out or the whole photo. One undo step. |
| **Photo editor** | **Edit in photo editor** in a photo's menu, or *Photo editor* above the panel, opens the photo in the full editor on top of the batch: drag, crop, retouch, templates, text behind the product. Changes save into the batch by themselves, at the photo's full size. The arrows go to the next photo; *Back to batch* returns with the photo selected, ready for *Apply to all*. The whole visit to a photo is one undo step. *Copy to your designs* makes a separate design instead. |
| **Enhance** | In a photo's menu, or select photos, then *More*. One photo opens the same tool as in the photo editor, with its before / after view. Several run in the background, one after the other, while you go on editing: a bar shows the progress, pauses for cut-outs and exports, and offers to continue if the page was closed. Photos of 2048 px or more are left out unless you include them. *Quick look* compares with the original, and *Remove enhancement* goes back to it. |
| **Backgrounds** | 12 essential swatches (transparent, whites, neutrals, black), 8 studio gradients, custom colour picker, custom uploaded background image, or keep the original photo. Gradients have an angle and own colours; images can be zoomed, moved, blurred and recoloured. New photos start on white; use any other background as the default for new imports. |
| **AI backgrounds** | The same panel in both editors: prompt → 4 scenes + recent history. Works fully offline: scenes are painted in the browser from the prompt & seed (`js/ai.js`). With an AI service connected in the photo editor, that service makes them. |
| **Layout** | **Center** puts the product itself, not the photo, in the middle, inside the padding. *Ignore padding on cropped sides* (on by default) leaves out the padding where the photo cuts the product off, and sets it flush against that side unless the opposite side is cut off too. **Original** keeps the photo's framing. Also fit / fill, rotation and flip. **Resize** keeps each photo's own size, crops to the product, or sets a size you type or pick from the list of 57. New photos start centred with 4% padding at 1512 × 1512. |
| **Adjust & shadow** | The photo editor's effects, for every selected photo at once: *Improve lighting* (each photo is measured on its own), *Match background*, 8 colour sliders, filters, blurs, outline, reflection, perspective, blend modes, pattern, and soft, hard, floating and 2D shadows. They change the product, not the background. New photos start with a light 2D shadow. |
| **Layers** | Text, rectangle, ellipse, star and image layers with position, size, rotation, opacity, fonts, colours, alignment and z-order. |
| **Apply to all** | Copy the look (background, placement, output size, shadow, effects, layers) from one image to every other image, also over edits made by hand — or use *More → Copy look / Paste look* on a selection. One undo step reverts it. Retouching stays with its photo. |
| **Selection** | Click, Ctrl/Cmd-click to toggle, Shift-click for range, Ctrl+A for all, a whole section from its menu, duplicate (Ctrl+D), delete, rename, quick look. On phones, tap **Select** or long-press a photo; the bottom bar then changes to Edit, Fix cut-out, Apply to all and More. |
| **Saved batches** | Autosave to IndexedDB. The home screen lists them with your designs, newest first, and can rename and delete them. A new batch is saved with its first change, so empty ones do not pile up. Cut-outs that were interrupted by leaving go on when the batch is opened again. `?projectId=…` links open a batch directly. |
| **Export** | The same window as in the photo editor. PNG / JPG / WebP / auto format, quality, optional 2–4× upscale, export all / selected / one section, live progress with cancel, waits for cut-outs that are still being made, and a single `.zip` download (built in JS, no libraries). |

Keyboard shortcuts: `Ctrl/Cmd+Z` undo · `Ctrl/Cmd+Shift+Z` / `Ctrl+Y` redo · `Ctrl/Cmd+A` select all · `Ctrl/Cmd+D` duplicate · `Delete` delete selection · `Esc` clear selection / close dialogs.

---

## The cut-out model

The first photo without a plain backdrop asks which model to download:

| | Download | Memory | Result |
| --- | --- | --- | --- |
| **Best** (BiRefNet lite) | 107 MB, once | about 0.75 GB while running | Clean on clothes, floors and busy rooms |
| **Basic** (U²-Net small) | 19 MB, once | about 0.25 GB | Rougher; can miss parts of the product |

- Photos stay on the device. The files come from `models/` on this site and are kept for offline use.
- Photos run one at a time, taking a few seconds each. `sw.js` adds the headers that let the model use several processor threads, about five times as fast on a computer. This starts with the second page load, and not in the Android and iOS apps, which have no service worker.
- If a phone runs out of memory with Best, the page may reload; the app then switches to Basic. *Redo cut-out* lets you choose again.
- Licences are in `models/LICENSES.txt`. `scripts/slim-model.py` shows how the published model was changed to need a third of the memory with the same output.

**Taps in Fix cut-out** use SlimSAM-77 (14 MB, Apache-2.0), downloaded at the first tap. It looks at the photo once (several seconds), then each tap takes under a second. `scripts/slim-picker.py` shows how its memory was cut from 2.5 GB to about 0.23 GB. If it cannot run, taps select by colour.

**Enhance** uses Real-ESRGAN general v3 (5 MB, BSD 3-Clause), downloaded on first use. It runs on the graphics card (WebGPU) where there is one, about six times as fast on a computer, and needs a 29 MB runtime for that. If the card is missing, stops or calculates wrongly, the processor does the work. It uses the authors' gentler weights, because the normal ones turned mesh fabric into drawn lines; `scripts/blend-enhancer.mjs` shows how the file was made. Tones are matched to the photo, so only detail comes from the model.

---

## Photo editor features

| Area | What it does |
| --- | --- |
| **Start** | Choose or take a photo, or drag & drop. **Cut out on white** then removes the background and centres the product in one step. The first visit shows the three steps. The **ReBatch** button at the top opens the list of tools, and your saved work is below. *Copy to your designs* in a Batch photo's menu makes a design from it. |
| **Cut-out** | Background remover, plus an editor where you tap things to erase or restore them, with brushes for details. |
| **Retouch** | Paint over something and it is filled in from its surroundings. |
| **Photo tools** | Crop, replace, *Improve lighting* for dark photos, *Match background* (tints the photo like its background), and **Enhance** (sharpens, cleans up and enlarges small or blurry photos with AI on the device, with a before / after view). Also adjustments, filters, six blur types, outline, reflection, perspective, blend modes, pattern. |
| **Shadows** | Soft, hard, floating and 2D, with direction, spread, hardness and colour. |
| **Background** | Colours, gradients, own images, and scenes painted offline from a prompt. |
| **Add** | Photos, shapes, stickers, text styles, curved text, text backgrounds. |
| **Templates** (in *More*) | 15 templates, and you can save your own. |
| **Resize** | 57 marketplace and social sizes; fit, fill, or expand the photo's backdrop. |
| **Brand** (in *More*) | Colour palettes, logos and saved backgrounds. |
| **Collage and video** | Photo collages; seven motions exported as MP4 or WebM, whichever the browser can record. |
| **Editing** | Layers (hide, lock, reorder), pinch / drag / rotate, undo, autosave, and the same export window as Batch, with share and copy. |

### Optional AI service

Studio shot, virtual model, ghost mannequin, flat lay, new angle, described edits and new images need a large image model, which cannot run in this app. They stay off until you open **More → AI studio → Connect** and enter the address and key of an OpenAI-style image API. Then:

- the photo and prompt you use are **sent to that service**, and it may charge you;
- the key is kept only until the tab closes, unless you tick *Remember*. Do not tick it on a shared computer;
- the address must use `https` and the service must allow calls from a browser.

This has only been tested against a stand-in server, not a real service.

### Not included

Accounts, teams, comments, cloud sync, the developer API dashboard, Shopify / marketplace publishing, billing, and a dedicated Product Fixer.

---

## Run locally

The app uses native ES modules, so open it over HTTP (opening `index.html` directly from disk will not work in most browsers):

```bash
# from the re-photoroom folder — any static server works
python -m http.server 8080
# then open http://localhost:8080
```

or `npx serve .`, or VS Code's Live Server extension.

### Quick test

**Photo editor:** open the app, choose a photo, then try *Cut-out*, *Shadow*, *Templates* and *Resize*.

**Batch:**

1. On the home screen, press **Batch edit**. On first run an empty batch is created automatically.
2. Add a few product photos. They are cut out automatically and placed on a white square with a soft shadow.
3. Click a tile, then in the right-hand panel:
   - **Background** → pick a swatch or a custom colour.
   - **Layers** → *Text*, edit the wording / colour / position.
   - **AI** → click a prompt chip, then click one of the two generated backgrounds.
4. Press **Apply to all** in the floating bar at the bottom — the look is applied to every photo.
5. Click **Export** → *Export ZIP* → the browser downloads a ZIP with all the rendered images.
6. Reload the page: the project reopens from IndexedDB. Click **Projects** to see all saved projects, or the house to go home.

---

## Mobile apps (Android and iOS)

The apps are the same code in a [Capacitor](https://capacitorjs.com) shell. `npm run build` copies the site to `www/` and bundles `native/bridge.js` (saving, sharing, back button, haptics) into it. After changing web code, run the platform command again.

On phones the UI switches to a bottom bar and an editor sheet with a live preview. Exports can be shared or saved: on Android to `Documents/ReBatch`, on iOS to the Files app.

**Setup (once):** Node 24+, then `npm install`.

**Android** needs [Android Studio](https://developer.android.com/studio) (it includes the SDK and JDK):

```bash
npm run android     # builds, syncs and opens Android Studio; press Run
npm run apk         # Windows: debug APK in android/app/build/outputs/apk/debug/
```

**iOS** needs a Mac with Xcode:

```bash
npm run ios         # builds, syncs and opens Xcode; choose your signing team, press Run
```

The iOS project was generated on Windows, where Capacitor cannot finish `cap sync ios` without symlink rights (Developer Mode). Running `npm run ios` on the Mac completes it.

**Without an app store (iPhone and Android):** put the site on any HTTPS host, either GitHub Pages (below) or by running `npm run site` and uploading the `site/` folder. Then open it on the phone:

- iPhone: Safari → *Share* → *Add to Home Screen* → *Add*.
- Android: Chrome → menu → *Add to Home screen*.

It opens full screen and works offline after the first launch. On iPhone the installed app has its own storage, so projects made in Safari do not appear in it; deleting the app deletes its projects.

**Before publishing to a store:** choose your own name, icon and `appId` (in `capacitor.config.json` and both native projects; the ID cannot change after release), set up signing, and add the [privacy manifest](https://capacitorjs.com/docs/ios/privacy-manifest) Apple requires for the Filesystem plugin.

Other commands: `npm test` (after `npm run build` and `npm run site`; drives Batch in installed Chrome), `npm run test:studio` (the same for the home screen and photo editor) and `npm run icons` (redraws all icons, splash screens and the pictures on the home screen).

---

## Host on GitHub Pages

The folder is already a ready-to-publish static site (relative paths only, `.nojekyll` included).

### Option A — deploy from a branch (simplest)

1. Create a new repository on GitHub, e.g. `re-photoroom`.
2. Push the **contents of this folder** to the repository root:

   ```bash
   cd re-photoroom
   git init
   git add .
   git commit -m "ReBatch static app"
   git branch -M main
   git remote add origin https://github.com/hoangminh09-cpu/batch-photo-editor.git
   git push -u origin main
   ```

3. In the repository: **Settings → Pages → Build and deployment**
   - Source: **Deploy from a branch**
   - Branch: **main**, folder **/ (root)** → **Save**.
4. After a minute the site is live at:

   ```
   https://hoangminh09-cpu.github.io/batch-photo-editor/
   ```

Every later `git push` to `main` redeploys automatically.

### Option B — GitHub Actions

Create `.github/workflows/pages.yml` in the repo:

```yaml
name: Deploy static app to Pages
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: true
jobs:
  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: .
      - id: deployment
        uses: actions/deploy-pages@v4
```

Then set **Settings → Pages → Source** to **GitHub Actions**.

### Notes for GitHub Pages

- No build step and nothing loaded from other sites. Text uses the device's own system font, such as San Francisco, Segoe UI or Roboto. `sw.js` makes it work offline after the first load. `package.json` is only for the mobile apps.
- All links are relative (`./styles.css`, `./js/app.js`, …), so the app works under `https://<user>.github.io/<repo>/` as well as a custom domain.
- The app writes only to browser-local storage (IndexedDB + a little `localStorage`), so each visitor has their own private projects.
- The `?projectId=` deep link is a query string on `batch.html`, so no SPA 404 fallback is needed.
- Old addresses keep working: `index.html?projectId=…` opens the batch, `studio.html` the design, and `batch.html` alone, which used to list the batches, leads to the home screen if there are any.

---

## Project structure

```
re-photoroom/
├── index.html, studio.css   Home screen and photo editor (loads ./js/studio/main.js)
├── batch.html          Batch (loads ./js/app.js)
├── studio.html         Sends old links to index.html
├── styles.css          Colours, the glass controls, and Batch layout, incl. phones
├── tool.css            Full-screen photo tools, used by both pages
├── manifest.webmanifest, sw.js, icons/   Installable, offline web app
├── native/bridge.js    Native features for the mobile apps
├── capacitor.config.json, android/, ios/   Native app projects
├── scripts/            Web build, icons, browser tests and their photos
├── models/             Cut-out models and ONNX Runtime Web, with licences
├── .nojekyll           Tells GitHub Pages to serve files untouched
├── README.md
└── js/
    ├── app.js          Batch: grid, inspector tabs, modals, import, drag & drop
    ├── export.js       Export window, for Batch and the photo editor
    ├── batches.js      Renames and deletes saved batches, for the home screen
    ├── store.js        BatchStore: the open batch, sections, queue, undo/redo, commands, ZIP export
    ├── look.js         The look settings of a batch photo, and how older batches translate to them
    ├── look-controls.js   Effect and background controls, for both editors
    ├── layers.js       Draws text and shapes, and stores layers of the photo editor in a batch
    ├── host.js         Tells the photo editor whether Batch shows it on top of itself
    ├── draw.js         Draws effects, shadows and backgrounds, for both editors
    ├── render-item.js  Draws a batch photo
    ├── backdrops.js    AI backgrounds panel, for both editors
    ├── merge.js        Combines edits made to one batch in two tabs
    ├── imageproc.js    Image cache, cut-out, placement, presets, layer defaults
    ├── light.js        Improve lighting
    ├── sizes.js        Ready-made sizes, for Batch and the photo editor
    ├── matte*.js       On-device cut-out model: choice, download, worker
    ├── enhance-photos.js   AI clean-up for Batch, one photo or many
    ├── fix-cutout.js   Opens the cut-out editor from Batch
    ├── model-loader.js   Downloads and starts models, for the workers
    ├── ai.js           Offline procedural background generator (+ swap point for a real API)
    ├── glass.js        Lens of the glass controls (Chromium only), and the tab bar that shrinks on scroll
    ├── platform.js     Web / phone / native differences: save, share, haptics
    ├── zip.js          Minimal ZIP writer (store mode, CRC32) — no dependencies
    ├── db.js           IndexedDB wrapper (projects + binary blobs)
    ├── util.js         Icons, formatting and DOM helpers
    └── studio/
        ├── main.js     Start-up, home screen, tool shortcuts, hand-over from Batch
        ├── in-batch.js Turns a batch photo into a design and back
        ├── editor.js   Canvas interaction, undo, saving, photo operations, export
        ├── panels.js, ui.js   Side panels and shared controls
        ├── tools.js    Full-screen cut-out, retouch and crop
        ├── model.js    Layers, templates, text styles
        ├── render.js   Draws a design: text, shapes, layers and their caches
        ├── fx.js, inpaint-worker.js   Pixel effects and retouch fill
        ├── enhance.js, enhance-worker.js   AI clean-up
        ├── picker.js, picker-worker.js   Finds what was tapped
        ├── video.js    Motions and recording
        ├── ai-service.js   Optional AI service
        └── db.js       Its own IndexedDB, separate from Batch
```

### Data model (per image)

```js
item = {
  id, name, status: 'processing' | 'ready' | 'failed',
  sourceBlobId, cutoutBlobId, sourceDims, cutoutBox, cutoutOk,
  doc: {
    background: { type: 'transparent' | 'color' | 'gradient' | 'image' | 'original', ... },
    placement:  { type: 'center' | 'original', insetPct, ignoreCropped, mode: 'fit' | 'fill', rotation, flipH },
    outputSize: { type: 'original' | 'subjectBox' | 'custom', width?, height? },
    fx:         { adjust, filter, blur, outline, shadow, reflection, persp, tile, match }, // only what was changed, see js/look.js
    opacity, blend,
    photo:      { x, y, s, stretch, crop, whole, flipV, hidden, locked, shadow }, // only after the photo editor, as shares of the picture
    // batches from before December 2026: shadow in pixels, adjust for the whole picture
    layers:     [ { type: 'text' | 'shape' | 'image', x, y, rot, opacity, ... } ], // design: from the photo editor; below: behind the photo
  },
}
```

Edits are stored as JSON per image; `document.layers` is drawn over the cut-out subject in order, except layers with `below`. Undo/redo keeps up to 60 document snapshots.

---

## Swapping in a real AI background service

The AI tab is intentionally isolated so the offline generator can be replaced without touching the rest of the app. `js/ai.js` exports:

```js
generateScenes(prompt, count = 2) // → [{ id, prompt, seed, blob, dataUrl }]
```

Point it at your own backend / image-generation API, return the same shape, and the AI tab, "AI applied to selection", recents and undo all keep working. The same applies to the other approximations:

| Demo implementation | Production swap |
| --- | --- |
| Procedural seeded scenes (`generateScenes` in `js/ai.js`) | Text-to-image API |
| Canvas shadows (`layerShadow` in `js/draw.js`) | Depth-aware shadow model using the same `fx.shadow` fields |
| High-quality resampling for 2–4× upscale | AI upscaler behind the same export option |

---

## Known limits of the browser demo

- **Cut-outs are not perfect.** Hair, fur, glass and products the same colour as their background can lose detail. Fix them with *Fix cut-out*, in Batch and in the photo editor.
- **Everything is client-side,** so very large batches (200+ high-resolution photos) take a while on a phone; export renders sequentially and can be cancelled.
- **The photo editor removes the photo's own floor shadow** from cut-outs, but a grey product on a white background may keep some of it. Use *Fix cut-out* to erase the rest.
- **Retouch and expand copy nearby texture.** They work on plain or repeating surfaces, not on faces, text or complex scenes.
- **Retouching an enhanced photo in Batch makes the enhancement permanent.** Undo still takes it back; *Remove enhancement* does not.
- **Enhance redraws detail.** Logos, small text and fabric can come out wrong, so compare before using it. It takes seconds to minutes per photo, so a large batch can take hours. In Batch, each enhanced photo is saved beside its original and needs more storage. Without a graphics card, large photos are reduced to 0.8 megapixels for the model, which can garble small text. With one, they keep as many pixels as it can do in about 20 seconds.
- **Larger sizes in Batch export are resampled,** not AI super-resolution; the export dialog says so.
- **Data lives in this browser only.** Clearing site data removes projects; there is no cloud sync or account.

## License / attribution

Original clean-room code written for personal study of batch photo-editing workflows. No Photoroom code, WASM, images or trademarks are bundled. Do not publish it as Photoroom or imply affiliation.
