import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import { createReadStream, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

/**
 * Photo Mix is a page of its own at /photo. It runs MediaPipe's WebAssembly build, which is
 * served from /photomix/wasm/ straight out of node_modules (so it always matches the package),
 * and copied into the build. Each file stays well under Cloudflare's 25 MiB limit.
 */
const WASM_DIR = fileURLToPath(new URL('./node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url));
const WASM_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
function photoMix(): Plugin {
  const serve = (server: { middlewares: { use: (fn: (req: { url?: string }, res: import('node:http').ServerResponse, next: () => void) => void) => void } }): void => {
    server.middlewares.use((req, res, next) => {
      const path = req.url?.split('?')[0] ?? '';
      if (path === '/photo' || path === '/photo/') {
        req.url = '/photo.html' + (req.url?.slice(path.length) ?? '');
        return next();
      }
      const file = WASM_FILES.find((f) => path === `/photomix/wasm/${f}`);
      if (!file) return next();
      res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      createReadStream(WASM_DIR + file).pipe(res);
    });
  };
  return {
    name: 'photo-mix',
    configureServer: serve,
    configurePreviewServer: serve,
    generateBundle() {
      for (const f of WASM_FILES) this.emitFile({ type: 'asset', fileName: `photomix/wasm/${f}`, source: readFileSync(WASM_DIR + f) });
    },
  };
}

/**
 * The note each page shows when its own files do not load (src/boot-note.js), written into the
 * page itself: as a file of its own it would fail along with the rest.
 */
function bootNote(): Plugin {
  const code = (): string => readFileSync(fileURLToPath(new URL('./src/boot-note.js', import.meta.url)), 'utf8');
  return {
    name: 'boot-note',
    transformIndexHtml: (html) => html.replace(/<script data-boot-note([^>]*)><\/script>/, (_m, attrs: string) => `<script${attrs}>\n${code()}</script>`),
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    photoMix(),
    bootNote(),
    // Installable, and works offline after the first visit.
    VitePWA({
      registerType: 'autoUpdate',
      // Registered by LogoCircle's own page (src/main.tsx), not by a script put into every page:
      // PhotoCircle Mix must never register it, or on Mix's own address it would answer "/" with LogoCircle.
      injectRegister: false,
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'LogoCircle',
        short_name: 'LogoCircle',
        description: 'Draw simple outlines, tap to color, export a clean SVG logo.',
        display: 'standalone',
        orientation: 'any',
        background_color: '#ececef',
        theme_color: '#ececef',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // A new release takes over at once, and the page then reloads itself (registerSW in src/main.tsx).
        // With injectRegister off the plugin no longer sets these two, and without them a new release
        // waits until every LogoCircle page is closed: the old page goes on being handed out, asking
        // for files that release took away.
        skipWaiting: true,
        clientsClaim: true,
        // Reloads pages the release before left open, also when their own scripts never started.
        importScripts: ['sw-takeover.js'],
        // Fonts are fetched when first used, then kept for offline use.
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        // Photo Mix (its page, code, workers, WebAssembly and model) is only for those who open it.
        globIgnores: [
          'sw-takeover.js',
          'photomix/**',
          'photo.html',
          'bridge.html',
          'assets/bridge-*',
          'assets/photo-*',
          'assets/mixmain-*',
          'assets/a-*',
          'assets/b-*',
          'assets/vision_bundle-*',
          'assets/*.worker-*',
          'assets/extras-*',
        ],
        // The privacy page and Photo Mix are pages of their own, not routes of the app.
        navigateFallbackDenylist: [/^\/privacy/, /^\/photo/, /^\/bridge/],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/.*\.woff$/,
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 80 } },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        photo: fileURLToPath(new URL('./photo.html', import.meta.url)),
        // Not a page to visit: Mix loads it in a hidden frame to read LogoCircle's saved logos (src/bridge.ts).
        bridge: fileURLToPath(new URL('./bridge.html', import.meta.url)),
      },
      // Photo Mix extras (src/photomix/main/extras) get a chunk of their own, `assets/extras-*`, which the
      // offline cache leaves out (see globIgnores) however the editor imports them. Only those files:
      // left to itself the group also takes everything they import (React, the settings, the buttons),
      // and LogoCircle's page then needs a chunk its offline copy does not have.
      // scripts/check-offline.mjs fails the build if that happens again.
      output: { codeSplitting: { includeDependenciesRecursively: false, groups: [{ name: 'extras', test: /[\\/]src[\\/]photomix[\\/]main[\\/]extras[\\/]/ }] } },
    },
  },
  server: { host: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 30000,
  },
});
