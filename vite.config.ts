import { defineConfig } from 'vite';

// GitHub Pages serves the project at /wristcast/. Override with BASE=/ for other hosts.
export default defineConfig({
  base: process.env.BASE ?? '/wristcast/',
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
