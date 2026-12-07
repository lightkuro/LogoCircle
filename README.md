# LogoCircle

Make a logo by drawing simple outlines and coloring in the areas between them. Runs entirely in the browser, on desktop and phone, and exports clean SVG.

## How it works

1. **Outlines.** Add circles, shapes, lines and curves. They are construction guides: overlap them freely, and trace over a reference photo if you like.
2. **Color.** Tap a color, then tap or drag across the areas the outlines enclose. Neighbouring areas of the same color merge into one shape. Or select an outline and tap a color to color it directly; give it thickness first and it colors as a ring or a stroke.
3. **Refine.** Under Cut: tap a piece of an outline between two crossings to remove it, drag a line across shapes to slice them, or Erase areas. Show cut lines shows removed pieces as dots; tap one to bring it back. A fill follows its outlines when they are moved or reshaped. Words work the same way: put an outline over a letter, then erase or recolor what it cuts.
4. **Export.** Hide the outlines to see the logo, adjust the frame size, then download SVG or PNG.

Repeat (in the selection bar) copies again with the same spacing, or sets up a Pattern: a row (count, distance, angle), a circle (count, radius) or a grid (across, down, distance), shown live and kept as one undo step. Right-click where two straight outlines cross or meet to round it off (Round this crossing): an arc joins them and lines are cut back to it. Thick lines can have round or flat ends, and lines have a knob to turn them. Move, in the right-click menu, leaves a small thing with only moving and turning. Select › Move › Move points puts corners and points before resizing (a square's corner then moves on its own and the square becomes four free points); right-click a covered corner for Move corner. The small dots that add a point can be switched off in Settings. Text can have a border (width and color, drawn behind the letters so they keep their weight) or be hollow, from the text panel or the selection bar's Border, which works on any colored shape.

Right-click (or press and hold) anything for what can be done with it, with related choices (Color, Repeat, Flip, Order) grouped beside the menu: round a single corner, add a point to a polygon's side, edit a word, change the order, group. Every such menu has Paste here, which pastes where the menu was opened. A small label under the top bar says what is selected (an outline and which, a colored shape and its color, text, a photo, a group, or a mix) and any mode that changes what a tap does (Selecting, One at a time, Move points, Move only); tapping the mode ends it. On phones, the selection's Options keep the flips under Flip and the stacking under Order. Sticky points, under More, makes corners and points stick to nearby corners, points and edges while moving or reshaping. Mirror copy, also under More (key M), copies the selection across a line: tap any straight line or side, one of the frame's centre lines, or drag to draw one; mirror again across the other way for four. Select, One at a time picks single pieces, even inside a group, and each tap adds to the selection or takes away, like Shift-click.

On a desktop the bar of tools can be opened out with the tab at its end (click, or drag to open one group at a time): Cut and Erase, the shapes, then the lines get buttons of their own, as many as fit. Right-click any tool to pin it to the bar or unpin it; Settings has the same list. With a mouse, lists show the moment the pointer is over them. Side panels (Guide, Settings, text) drag wider by their inner edge. Text shows live on the canvas while you type; clicking off puts it down, X cancels. Font settings, next to Your font, offers the weights and italic a font has, and its own features (Paper Mono: ligatures, single-story a, slashed zero, and more), applied by a small OpenType substitution engine (`src/text/gsub.ts`).

Phones get their own layout: upright, one bar of tools along the bottom, colors down the side and panels on the lower half of the screen; turned on their side, the tools run down the left edge and Select and zoom down the right, so the canvas keeps the full height. Phones get touch wording only; desktops get mouse and keyboard wording. Settings, in the LogoCircle menu, can force either layout, switch between light and dark, swap what the left and right mouse buttons do on empty canvas, turn on hold and drag (press a tool button, slide onto a choice in its list and let go), and change any keyboard shortcut.

Two modes share one document:

- **Classic** (default): up to four linked colors, one reference photo, and only the essentials.
- **Advanced**: unlimited colors, layers, strokes, opacity, boolean operations, pen, point editing, alignment, numeric sizes, grid, SVG import, more export formats, project files.

**PhotoCircle Mix (experimental)** is a page of its own at `/photo` (`photo.html`, `src/photomix/`), reached from the LogoCircle menu. It does what Photoshop Mix did: cut things out of photos (Smart brush and Smart lasso, which run on the device, or a brush by hand), stack them as layers with blend modes, looks and adjustments (everywhere or brushed on), Fill to remove objects (no AI: patch-based filling in a worker), crop, save as PNG or JPG, and put LogoCircle logos in as layers. Mixes autosave in the browser. It has Standard and Advanced modes (Advanced adds Review first, Snap, softness, brushed-on looks, Expand, project files and method choices), text and shape layers in LogoCircle's fonts, a one-click Auto cut-out, Clarity, Match colors and Straighten. **Main** (`src/photomix/main`) is the version that carries on; the two independent first builds it came from, **A** (`src/photomix/a`) and **B** (`src/photomix/b`), are kept to compare at `?v=a` and `?v=b`, linked from Settings in Advanced. Main is built on B's code with what was liked in A. The smart cut-out is Google's MagicTouch model, and Auto finds its subject with Google's DeepLab v3 (both MediaPipe, Apache-2.0) in `public/photomix/models/`, run with MediaPipe's WebAssembly, which the build copies from `node_modules/@mediapipe/tasks-vision` to `/photomix/wasm/`; both are fetched only when the cut-out is first used, and every file stays under Cloudflare's 25 MiB limit. Better tools can be downloaded from its Settings (`src/photomix/main/extras/`): Select subject (IS-Net) and Smart fill (LaMa), both Apache-2.0, run with ONNX Runtime Web (MIT). Their files are not in git: `scripts/fetch-extras.mjs` runs before `dev` and `build`, downloads the pinned files listed in `extras/packs.json`, checks them and writes them in parts under `public/photomix/extras/`; if that fails the build still passes and the app fetches them from their source instead. `node e2e/photomix-main.mjs` (and `photomix-a.mjs`, `photomix-b.mjs`) test each version in a browser, on a desktop and a phone viewport; `E2E_ONLY=extras node e2e/photomix-main.mjs` and `node e2e/photomix-extras.mjs` test the downloads (slow).

**PhotoCircle Mix also runs as a desktop app** (`desktop/`, Windows, macOS and Linux). It is this same build in an Electron window; the downloadable tools then run natively (`onnxruntime-node`, MIT) instead of in the browser's runtime, which makes them several times faster and allows a third one, Fine cut-out (BiRefNet lite, MIT), that needs more memory than a browser gives, and a fourth, BEN3 (MIT, with an image encoder under Meta's DINOv3 License), too slow for a browser. It also has generative tools, off until turned on in its Settings: make a picture, change a layer, fill, expand and cut out by words, with models the user downloads (FLUX.2 klein 4B and MOSS-Image, Apache-2.0; Qwen-Image 2.1 and its Turbo version, research licence, behind a warning), run by stable-diffusion.cpp (MIT). The **Desktop app** workflow builds the installers into a draft release. See `desktop/README.md`.

The version number at the foot of the LogoCircle menu opens What's new, kept in `src/changelog.ts` (features people can see or use only; add an entry, newest first, with each release and keep `package.json` in step).

Everything is stored on your device (IndexedDB). Nothing is uploaded. The privacy and terms page is `public/privacy.html`, served at `/privacy`.

## Logo recipes (for agents and scripts)

A logo can be described as a short JSON recipe (outlines, the spots to color, words) and built into a project file with the app's own engine:

```bash
npm run -s logo -- path/to/recipe.json
```

It writes `<name>.logocircle.json` (drag it onto the canvas, or LogoCircle menu › Open project file), the exported `<name>.svg`, and PNG previews with and without the outlines (with Playwright installed), and prints any warnings, such as a color spot that landed in no area. `npm run -s logo -- --fonts` lists the fonts; recipes may have comments. The recipe format, a workflow and design notes are in the agent skill at `.claude/skills/logocircle-logo/SKILL.md`, with examples beside it; the builder is `src/recipe/`.

## Develop

Requires Node 22 or newer.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build
```

`npm test` runs the region engine's unit and property tests. `npm run e2e` (after a build) drives the built app in a real browser on a desktop and a phone viewport and rebuilds the three kinds of logo the app was designed around; it needs Playwright (`npm i -D playwright && npx playwright install chromium`). `E2E_ONLY=touch,mirrorAndPicking npm run e2e` runs just the named flows.

## Deploy to Cloudflare (free)

The app is a static site served by Cloudflare Workers static assets, with one small Worker in front (`worker/index.js`) that runs for `/` and `/photo`, where it sends each address the site answers to on to the right app, and for anything that is not a file of the site: an address with no page leads to the app, and a missing file is answered as missing (404, not to be kept). Every file that is there is served without it, and those requests are free and unlimited.

**Two addresses.** LogoCircle is at `logo.kurolight.dev` and PhotoCircle Mix at `mix.kurolight.dev` (its page is the root there). `logocircle.`, `photo.`, `photos.` and `photocircle.kurolight.dev` lead to them, and so does `logo.kurolight.dev/photo`. The rules are in `src/sites.ts`, shared by the Worker and the pages. A browser keeps each address's saved work apart, so each app has exactly one real address; Mix reads the logos saved in LogoCircle through a hidden frame (`bridge.html`, `src/bridge.ts`), and the look (light or dark, layout) is shared in a cookie. On any other address (a preview, localhost, the desktop app) there is no split: Mix is at `/photo` as before. Each name has to be added to the Worker once, in the dashboard under *Settings → Domains & Routes → Add → Custom domain*; Cloudflare makes the DNS record and certificate. `npm run e2e:split` (after a build) tests all of this against the Worker run locally by `wrangler dev`, on `logo.kuro.localhost` and `mix.kuro.localhost`.

**Releases and the offline copy.** Every release gives the scripts and stylesheets new names and takes the old ones away at once. LogoCircle keeps a copy of itself for offline use (a service worker; Mix has none), so three things have to hold, or a browser that had an earlier release shows an empty page: the copy holds every file LogoCircle's page starts with (`scripts/check-offline.mjs` fails the build otherwise), a new release takes over at once and reloads the pages left open (`skipWaiting`, `clientsClaim` and `public/sw-takeover.js`), and a file that is gone is a 404, never the page in its place. `npm run e2e:update` (after a build) plays several releases against the Worker run locally and checks all three, and that a browser left with a broken copy comes right by itself.

**From Git (recommended).** In the Cloudflare dashboard go to *Workers & Pages → Create → Import a repository*, pick this repo, and set:

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`

Every push to `main` then builds and deploys. The settings live in `wrangler.jsonc`; long-lived caching for hashed assets is in `public/_headers`.

**From your machine.**

```bash
npx wrangler login
```

```bash
npm run deploy
```

## Project layout

```
src/
  geom/      exact curves (lines, ellipse arcs, cubic beziers), transforms, SVG path data
  engine/    the region engine: divides the canvas into areas and turns areas back into exact curves
  model/     the document, its operations, and painting
  store/     app state (undo/redo), UI state, autosave
  canvas/    the SVG stage, gestures, selection handles, snapping
  text/      bundled fonts and text-to-shapes
  export/    SVG and image export
  advanced/  Advanced-mode commands and tools
  examples/  starter logos, built with the same tools a person uses
  ui/        top bar, dock, sheets, panels
  photomix/  PhotoCircle Mix (the page at /photo)
desktop/     PhotoCircle Mix as a desktop app (Electron); has its own package.json and README
```

The region engine is the core. Each outline keeps its exact curve, so a shape colored in between two circles exports as true SVG arcs rather than a many-pointed polygon. Its tests live in `src/engine/__tests__`.

## Fonts

69 fonts are bundled and fetched only when used: 68 through [Fontsource](https://fontsource.org), and Paper Mono from [its own repository](https://github.com/paper-design/paper-mono) (in `src/text/vendor`, with its licence). They are licensed under the SIL Open Font License, except Luckiest Guy, Roboto Slab and Yellowtail, which are Apache 2.0. You can also load your own TTF, OTF or WOFF file; it stays on your device.

The color sets (Soft, Coffee, Pear and so on) are just colors in the spirit of familiar brands: no names, logos or other brand assets are used.

## License

GPL-3.0-or-later. See `LICENSE`.
