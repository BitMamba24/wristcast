// Copies the MediaPipe Tasks Vision WASM runtime from node_modules into public/,
// so the runtime always matches the pinned npm version and is served from our own origin.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const dest = join(root, 'public/mediapipe/wasm');
if (!existsSync(src)) {
  console.error('MediaPipe wasm folder not found. Run npm install first.');
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log('Copied MediaPipe wasm to public/mediapipe/wasm');
