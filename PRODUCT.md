# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary:** people who sell clothes and other items online or resell them. They photograph their own items, often with a phone and often on a floor or in a room, and need clean listing photos quickly.

They may have one photo to fix or a whole batch to make consistent. They are sellers first, not trained photo editors.

## Product Purpose

re:Photoroom turns ordinary product photos into listing-ready images: it cuts out the product, replaces the background, corrects the light, sets the size and exports.

It is heading toward being a free web app that the public can use. Success means a stranger can open the site, understand it without help, trust it with their photos and leave with usable images. It started as a personal, clean-room study project.

## Positioning

The editing runs on the user's own device. Photos are not uploaded, there is no account, and it keeps working offline after the first load. The one exception is an AI service that the user chooses to connect.

## Operating Context

- **One photo:** the home screen (`index.html`) opens the photo editor through Choose photo, Take photo or a tool shortcut.
- **Many photos:** Batch (`batch.html`) takes up to 250 photos per batch. The user styles one, applies its look to the rest and exports a ZIP.
- **Between the two:** a Batch photo opens in the photo editor and saves back into the batch, or is copied to a design of its own. The home screen lists designs and batches together.
- **Where it runs:** phone and computer browsers, or installed to the home screen. Capacitor shells wrap the same code for Android and iOS.
- **Where images go next:** marketplaces and social sites. The size list has 57 ready-made sizes.

## Capabilities and Constraints

**Must not break (confirmed by the owner)**
- Photos stay on the device, except when the user connects their own AI service and uses it.
- No account, and the app works offline after the first load.
- Phone and computer are equal: every feature must work well with touch and with mouse and keyboard.

**Current facts (open to change)**
- The website is plain HTML, CSS and JavaScript modules with no build step, hosted as static files. Node tooling is used for the native shells, checks and icons.
- Designs and batches are saved in the browser's IndexedDB. Clearing site data deletes them, and there is no sync between devices.
- Photos without a plain backdrop need a one-time model download: Best (107 MB) or Basic (19 MB). Each photo then takes several seconds.
- The offline "AI backgrounds" are scenes painted from the prompt and a seed, not made by an image model.
- The optional AI service (virtual model, flat lay, described edits and similar) has only been tested against a stand-in server.

**Known limits to state honestly**
- Hair, fur, glass and products the same colour as their background can lose detail in a cut-out. Fix cut-out is the remedy.
- Enhance redraws detail, so logos, small text and fabric can come out wrong.
- Retouch and expand suit plain or repeating surfaces, not faces, text or complex scenes.

**Not included:** accounts, teams, comments, cloud sync, marketplace publishing, billing.

**Terminology:** Batch, photo editor, cut-out, Fix cut-out, Redo cut-out, look (Copy look, Apply to all), section, design.

**Undecided**
- Whether to keep the name re:Photoroom for a public release. It refers to Photoroom, an unrelated company.
- Whether to release in the app stores. That would need its own name, icon and app ID.

## Brand Commitments

- Current name: re:Photoroom, with the existing app icon in `icons/`. See the undecided name above.
- Not affiliated with or endorsed by Photoroom. Never imply otherwise, and never use its code, images or trademarks as this product's own.
- Existing interface copy is short and plain, and says what a feature does and where it falls short.

## Evidence on Hand

- The working app itself, its feature list and its documented limits in `README.md`.
- Browser checks in `scripts/smoke-test.mjs` and `scripts/studio-test.mjs`, with images supplied by `scripts/test-photos.js`.
- Model and font licences in `models/LICENSES.txt` and `fonts/LICENSE.txt`.
- The repository contains no testimonials, user numbers, reviews, press or benchmarks. Do not invent any.

## Product Principles

1. **Start from the seller's real photo.** Design for a phone picture taken on a floor or in a room, not only for studio shots.
2. **Keep the privacy promise literal.** If anything would leave the device, say so before it happens and let the user decide.
3. **Make it clear to a stranger.** Someone with no account, no training and no help should reach a finished image.
4. **Be honest about results.** Say what may go wrong, and keep the fix close at hand.
5. **Treat both devices as first-class.** A feature is unfinished until it works well on phone and computer.

## Accessibility & Inclusion

No formal standard has been chosen. The current code includes labelled controls, visible keyboard focus and reduced-motion support; keep these.
