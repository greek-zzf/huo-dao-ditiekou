import { defineConfig } from 'vite';
import { audioPreviewPlugin } from './scripts/audio-preview-plugin.mjs';

import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  base: './',
  plugins: [audioPreviewPlugin(), cloudflare()],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
});
