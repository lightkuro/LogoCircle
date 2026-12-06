PhotoCircle Mix as a desktop app: the same editor as [mix.kurolight.dev](https://mix.kurolight.dev), with downloadable tools that run natively on your computer.

## Download

| System                              | File                                      |
| ----------------------------------- | ----------------------------------------- |
| Windows 10 or 11 (64-bit)           | `PhotoCircle-Mix-…-win-x64.exe`           |
| macOS, Apple silicon (M1 and later) | `PhotoCircle-Mix-…-mac-arm64.dmg`         |
| macOS, Intel                        | `PhotoCircle-Mix-…-mac-x64.dmg`           |
| Linux (64-bit), any distribution    | `PhotoCircle-Mix-…-linux-x86_64.AppImage` |
| Debian, Ubuntu, Mint                | `PhotoCircle-Mix-…-linux-amd64.deb`       |

## The first start

The installers are not signed with a paid developer certificate, so each system asks once.

- **Windows:** on "Windows protected your PC", click **More info**, then **Run anyway**.
- **macOS:** open the app once, close the warning, then go to **System Settings › Privacy & Security** and click **Open Anyway**.
- **Linux, AppImage:** make the file executable (`chmod +x`), then run it. If it does not start on Ubuntu 24.04 or later, install the `.deb` instead.

## What the app adds

- **Select subject** and **Smart fill** run natively, several times faster than in a browser.
- **Smart fill** uses the full-precision model (208 MB).
- **Fine cut-out** is a third way to cut out: cleaner edges on hair, fur and thin parts. Once it is downloaded, Auto cut-out uses it unless another way is picked in Settings. It needs about 7 GB of free memory while it runs.
- **BEN3** is an optional fourth way to cut out, used only when picked under Auto cut-out: it keeps thin parts like spokes, wires and stray hair, and needs about 3 GB of free memory. The model is MIT; the image encoder inside it is under Meta's DINOv3 License, which forbids some uses (weapons and military uses among them). Built with DINOv3.

Download the tools under **Menu › Settings › Extra tools**. Photos never leave your computer.

## Generative tools

Turn them on under **Menu › Settings › Generative**, then download a model (5 to 10 GB). They add **Generate** to the tools (a new picture from words, or a layer changed by words), a **Generative** switch to Fill and Expand, and cutting out by words to Cut out.

| Model                | Good for                                                          | Licence                                             |
| -------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| FLUX.2 klein 4B      | Quick work: 4 steps                                               | Apache-2.0                                          |
| Qwen-Image 2.1 Turbo | The best results, in 8 steps; the only one that cuts out by words | Qwen Research License: research and evaluation only |
| Qwen-Image 2.1       | The same model at full length                                     | Qwen Research License                               |
| MOSS-Image           | Pictures and edits; made for 50 steps, so the slowest             | Apache-2.0                                          |

By default a model is run so that it fits a graphics card with 6 GB. **Advanced** has the rest: no offloading, larger precisions, steps and guidance per model.

Not in the Intel Mac build. On Linux they need a recent system (Ubuntu 24.04 or newer).

## Updating

**Menu › Settings › Check for updates** finds a newer version, downloads it and starts its installer. Mixes and downloaded tools are kept.
