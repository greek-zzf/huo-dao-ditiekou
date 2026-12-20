import { defineConfig } from 'vite';
import { audioPreviewPlugin } from './scripts/audio-preview-plugin.mjs';

export default defineConfig({
  base: './',
  plugins: [audioPreviewPlugin()],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
});
