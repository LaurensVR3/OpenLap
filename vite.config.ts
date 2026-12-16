/// <reference types="vitest/config" />
import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const LEGACY = resolve(ROOT, 'frontend');

/** The 0.x UI at /legacy/ (OPENLAP_LEGACY_UI=1), for side-by-side checks
 *  until the cutover: served from frontend/ in dev, copied into the build. */
function legacyUi(): Plugin {
  const types: Record<string, string> = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml',
  };
  return {
    name: 'openlap-legacy-ui',
    configureServer(server) {
      server.middlewares.use('/legacy', (req, res, next) => {
        const path = decodeURIComponent((req.url || '/').split('?')[0]);
        const file = join(LEGACY, path === '/' ? 'index.html' : path);
        if (!file.startsWith(LEGACY) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(LEGACY, resolve(ROOT, 'ui/dist/legacy'), {
        recursive: true,
        filter: src => !src.includes('tests') && !/\.index_v.*\.html$/.test(src),
      });
    },
  };
}

export default defineConfig({
  root: 'ui',
  plugins: [react(), tailwindcss(), legacyUi()],
  resolve: { alias: { '@': resolve(ROOT, 'ui/src') } },
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // WebView2 (Chromium), WKWebView (Safari 16.4+), WebKitGTK 2.40+
    target: ['es2022', 'chrome111', 'safari16.4'],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'ui',
          root: ROOT,
          environment: 'jsdom',
          globals: true,
          include: ['ui/src/**/*.test.{ts,tsx,js}'],
          setupFiles: ['ui/src/test/setup.ts'],
        },
      },
      {
        test: {
          name: 'legacy',
          root: ROOT,
          environment: 'jsdom',
          globals: true,
          include: ['frontend/tests/**/*.test.js'],
        },
      },
    ],
  },
});
