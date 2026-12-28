import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, proxy: { '/api': `http://127.0.0.1:${process.env.PORT || 3001}` } },
  test: { root: '.', include: ['server/tests/**/*.test.ts'] },
});
