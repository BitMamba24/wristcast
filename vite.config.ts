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

// Served from the root of its own domain (game.sulnius.com, see public/CNAME). Set
// BASE=/some/path/ to build for a sub-folder, such as a github.io project page.
export default defineConfig({
  base: process.env.BASE ?? '/',
  define: { __BUILD__: JSON.stringify(build) },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
