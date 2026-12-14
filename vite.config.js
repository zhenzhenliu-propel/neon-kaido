import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  build: { outDir: 'docs', emptyOutDir: true, chunkSizeWarningLimit: 4000, target: 'es2022' },
  server: { port: 5188, host: '127.0.0.1' },
});
