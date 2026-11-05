import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 1000, // the Firebase SDK alone is ~700 kB minified (~220 kB gzipped)
  },
  server: {
    port: 5173,
  },
});
