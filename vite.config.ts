import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';

// The commit this build was made from, so a test can tell a fresh deploy from a stale one.
let build = process.env.GITHUB_SHA?.slice(0, 7) ?? '';
if (!build) {
  try {
    build = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    build = 'dev';
  }
}

// GitHub Pages serves the project at /wristcast/. Override with BASE=/ for other hosts.
export default defineConfig({
  base: process.env.BASE ?? '/wristcast/',
  define: { __BUILD__: JSON.stringify(build) },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
