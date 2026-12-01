# PhotoCircle Mix, desktop app

The same editor as [logo.kurolight.dev/photo](https://logo.kurolight.dev/photo), in a window of its own, with downloadable tools that run natively.

It is the website's own build inside [Electron](https://www.electronjs.org/). Nothing in the editor is forked: one check (`location.protocol === 'app:'`) switches the downloadable tools from the browser's storage and runtime to the app's.

## What differs from the website

|                          | Website                                  | Desktop app                                                     |
| ------------------------ | ---------------------------------------- | --------------------------------------------------------------- |
| Where tools run          | ONNX Runtime Web (WebGPU or WebAssembly) | Native ONNX Runtime, every processor core                       |
| Select subject           | 179 MB, about 12 s on one thread         | same model, about 1 to 2 s                                      |
| Smart fill               | 37 MB, weights squeezed to 4 and 8 bits  | 208 MB, full precision, about 2.5 to 7.5 s                      |
| Fine cut-out             | not offered (needs about 7 GB of memory) | 224 MB, about 10 to 14 s                                        |
| Where downloads are kept | the browser's storage                    | a folder on the computer (**Help › Open the downloads folder**) |
| Works offline            | after the first visit                    | always                                                          |

Times were measured on 4 processor threads without a graphics card. The lower figure is the model alone, the higher one inside the running app.

## Run it from the source

Node 22 or later.

1. In the repository's root, build the site:
   ```bash
   npm ci
   ```
   ```bash
   npm run build
   ```
2. In `desktop/`, install and start:
   ```bash
   npm ci
   ```
   ```bash
   npm start
   ```

## Build an installer

```bash
npm run dist
```

This builds the installer for the system it runs on, into `desktop/release/`. The **Desktop app** workflow on GitHub builds all of them (Windows `.exe`, macOS `.dmg` for Apple silicon and Intel, Linux `.AppImage` and `.deb`) and puts them in a draft release.

The installers are not signed. Windows and macOS warn on the first start; `RELEASE_NOTES.md` says how to get past that.

## Test it

```bash
npm test
```

Runs the update rules' unit tests, then starts the app and checks updating (against a stand-in for GitHub), downloads (stop, carry on, a damaged file), each tool on a picture, a restart and Remove. On Linux without a display, put `xvfb-run -a` in front. The first run fetches the three models (about 610 MB) into `node_modules/.cache/models`.

- `DESKTOP_QUICK=1` stops after the checks that need no model.
- `DESKTOP_APP=<program>` tests a built app instead of the source.

## How it is put together

| File                                     | What it does                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.js`                            | The window; serves the site from `web/` under `app://mix/`; answers the editor under `app://mix/_native/`                                   |
| `src/models.js`                          | Downloads a tool's model from its pinned address, carries on a stopped download, and keeps the file only if its size and SHA-256 match      |
| `src/engine-host.js`                     | Starts the engine when a tool is first used, stops it after 3 idle minutes, and falls back to the processor if the graphics card crashes it |
| `src/engine.js`                          | A separate process that runs the models with `onnxruntime-node`                                                                             |
| `src/updates.js`                         | Check for updates: finds the newest published release, downloads and checks its installer, starts it                                        |
| `scripts/prepare.mjs`                    | Copies `../dist` to `web/` without the browser models and the service worker                                                                |
| `../src/photomix/main/extras/desktop.ts` | The editor's side of `/_native/`                                                                                                            |
| `../src/photomix/main/extras/packs.json` | The tools: addresses, sizes, hashes, licences. `desktop` lists what only the app has                                                        |

The engine is a separate process so that a model running out of memory cannot take the window, and unsaved work, down with it.

## Limits

- **Graphics card:** off by default. **Settings › Graphics card › Try it** (Advanced mode) uses DirectML on Windows and WebGPU elsewhere, and goes back to the processor if that fails. It has not been tested on real hardware.
- **Updates:** only when asked. **Settings › Check for updates** looks at this repository's published releases (drafts and pre-releases do not count), downloads the installer for the system into the Downloads folder, checks it against the size and SHA-256 GitHub lists, and starts it. The installers are not signed, so only Windows can finish by itself (the installer runs and the app closes); on macOS the disk image opens to drag from, on Linux the `.deb` opens in the system's installer, and an AppImage is saved to Downloads to run from then on. Mixes and downloads are kept.
- **Tested** on Linux only, plus a start-up check on Windows and macOS in the workflow.
