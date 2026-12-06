# PhotoCircle Mix, desktop app

The same editor as [mix.kurolight.dev](https://mix.kurolight.dev), in a window of its own, with downloadable tools that run natively.

It is the website's own build inside [Electron](https://www.electronjs.org/). Nothing in the editor is forked: one check (`location.protocol === 'app:'`) switches the downloadable tools from the browser's storage and runtime to the app's.

## What differs from the website

|                          | Website                                  | Desktop app                                                     |
| ------------------------ | ---------------------------------------- | --------------------------------------------------------------- |
| Where tools run          | ONNX Runtime Web (WebGPU or WebAssembly) | Native ONNX Runtime, every processor core                       |
| Select subject           | 179 MB, about 12 s on one thread         | same model, about 1 to 2 s                                      |
| Smart fill               | 37 MB, weights squeezed to 4 and 8 bits  | 208 MB, full precision, about 2.5 to 7.5 s                      |
| Fine cut-out             | not offered (needs about 7 GB of memory) | 224 MB, about 10 to 14 s; the default once downloaded           |
| BEN3 cut-out             | not offered (about 110 s a photo)        | 434 MB, about 10 s, about 2.4 GB of memory; only when picked    |
| Where downloads are kept | the browser's storage                    | a folder on the computer (**Help › Open the downloads folder**) |
| Works offline            | after the first visit                    | always                                                          |

Times were measured on 4 processor threads without a graphics card. The lower figure is the model alone, the higher one inside the running app.

## Generative tools

Off until turned on in **Settings › Generative**. A model is a set of pinned files (`generative.json`) fetched from Hugging Face; a job is one run of [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)'s `sd-cli` (MIT), which the installer workflow builds for each system (Vulkan on Windows and Linux, Metal on Apple silicon) and ships beside the app in `runner/`.

|                                            | FLUX.2 klein 4B | Qwen-Image 2.1 Turbo  | Qwen-Image 2.1               | MOSS-Image |
| ------------------------------------------ | --------------- | --------------------- | ---------------------------- | ---------- |
| Default download                           | 4.9 GB          | 10.3 GB               | 10.3 GB (3.9 GB after Turbo) | 10.0 GB    |
| Steps                                      | 4               | 8                     | 20                           | 50         |
| New picture, change by words, fill, expand | yes             | yes                   | yes                          | yes        |
| Cut out by words                           | no              | yes                   | yes                          | no         |
| Licence                                    | Apache-2.0      | Qwen Research License | Qwen Research License        | Apache-2.0 |

- **Quick and High quality:** two slots, each a model of your choice. They start as FLUX.2 klein and Qwen-Image 2.1 Turbo.
- **Research licence:** the Qwen models may be used for research and evaluation only. The app says so and asks for a tick before downloading.
- **Memory:** by default one part of a model is on the graphics card at a time and the rest waits in system memory (`--offload-to-cpu --auto-fit on`), which is what lets a 6 GB card run them. Advanced can turn that off.
- **How a fill works:** the area is marked in red on a piece of the photo, the model is asked to change it, and only the marked pixels are taken from its answer. Cutting out by words asks Qwen-Image for a see-through background and uses only that transparency.
- **To try your own build of the runner:** start the app with `PCM_SD_BIN=<path to sd-cli>`.

`npm test` covers all of this with small stand-in files and a stand-in runner (`test/fake-runner.mjs`). Real models are run by the **Generative smoke** workflow, by hand, on GitHub's machines, which have no graphics card: it checks that the commands are right, not how fast they are.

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
| `src/generative.js`                      | Generative models on the disk (shared files, install, remove) and running a job with the runner                                             |
| `src/gen-command.js`                     | Turns a job, a model and the settings into the runner's command line                                                                        |
| `generative.json`                        | The generative models: files with addresses, sizes and hashes, and how each is run                                                          |
| `scripts/prepare.mjs`                    | Copies `../dist` to `web/` without the browser models and the service worker                                                                |
| `../src/photomix/main/extras/desktop.ts` | The editor's side of `/_native/`                                                                                                            |
| `../src/photomix/main/extras/packs.json` | The tools: addresses, sizes, hashes, licences. `desktop` lists what only the app has                                                        |

The engine is a separate process so that a model running out of memory cannot take the window, and unsaved work, down with it.

## Limits

- **Graphics card:** off by default. **Settings › Graphics card › Try it** (Advanced mode) uses DirectML on Windows and WebGPU elsewhere, and goes back to the processor if that fails. It has not been tested on real hardware.
- **Updates:** only when asked. **Settings › Check for updates** looks at this repository's published releases (drafts and pre-releases do not count), downloads the installer for the system into the Downloads folder, checks it against the size and SHA-256 GitHub lists, and starts it. The installers are not signed, so only Windows can finish by itself (the installer runs and the app closes); on macOS the disk image opens to drag from, on Linux the `.deb` opens in the system's installer, and an AppImage is saved to Downloads to run from then on. Mixes and downloads are kept.
- **Tested** on Linux only, plus a start-up check on Windows and macOS in the workflow.
