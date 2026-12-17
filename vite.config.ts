/// <reference types="vitest/config" />
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: 'ui',
  plugins: [react(), tailwindcss()],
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
    root: ROOT,
    environment: 'jsdom',
    globals: true,
    include: ['ui/src/**/*.test.{ts,tsx,js}'],
    setupFiles: ['ui/src/test/setup.ts'],
  },
});
