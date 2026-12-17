/**
 * The export page (openlap/export/canvas_export.py opens it in a hidden window): the gauge
 * renderers in drawing workers. Built to export_page/, which the backend
 * serves and the packaged backend bundles.
 */
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'ui'),
  base: './',
  publicDir: false,
  build: {
    outDir: path.resolve(import.meta.dirname, 'export_page'),
    emptyOutDir: true,
    target: ['es2022', 'chrome111', 'safari16.4'],
    rollupOptions: { input: path.resolve(import.meta.dirname, 'ui/export.html') },
  },
  worker: { format: 'es' },
});
