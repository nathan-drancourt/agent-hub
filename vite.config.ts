import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const HUB = '127.0.0.1:8787';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    proxy: {
      '/api': `http://${HUB}`,
      '/ws': { target: `ws://${HUB}`, ws: true },
    },
  },
});
