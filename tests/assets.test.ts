import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, with no types
import { SOUNDS } from '../scripts/assets/sonniss.mjs';

const tracked = (...paths: string[]) => execFileSync('git', ['ls-files', ...paths], { encoding: 'utf8' }).split('\n').filter(Boolean);

// The Sonniss licence lets a game use the recordings and forbids passing them on as files.
// This repository is public, so neither the originals nor the cut files may ever be in it.
describe('Sonniss recordings', () => {
  it('are not tracked by git', () => {
    expect(tracked('public/audio', 'assets-src/audio').filter((f) => /(^|\/)sn_|\/sonniss\/|sonniss\.json$/.test(f))).toEqual([]);
  });
  it('are kept out by .gitignore', () => {
    const ignored = (f: string) => {
      try {
        execFileSync('git', ['check-ignore', '-q', f]);
        return true;
      } catch {
        return false;
      }
    };
    for (const s of SOUNDS as { name: string }[]) expect(ignored(`public/audio/sn_${s.name}.m4a`), s.name).toBe(true);
    expect(ignored('public/audio/sonniss.json')).toBe(true);
    expect(ignored('assets-src/audio/sonniss/2020/x/y.wav')).toBe(true);
  });
});

// The game waits for every file in the manifest before it starts the ambience, and the
// end-to-end run waits for the same. One entry without its file stops both.
describe('the sound manifest', () => {
  const manifest = JSON.parse(readFileSync('public/audio/manifest.json', 'utf8')) as { files: Record<string, { file: string; duration: number; loop?: boolean }> };
  const sources = JSON.parse(readFileSync('assets-src/audio/SOURCES.json', 'utf8')) as Record<string, { file: string; licence: string; size: number }>;
  const credits = readFileSync('public/audio/CREDITS.txt', 'utf8');
  const names = Object.keys(manifest.files);
  const committed = tracked('public/audio').filter((f) => f.endsWith('.m4a')).map((f) => f.replace('public/audio/', ''));

  it('lists only files that are on disk, are committed and are not empty', () => {
    expect(names.length).toBeGreaterThanOrEqual(60);
    for (const name of names) {
      const e = manifest.files[name];
      expect(e.file, name).toBe(`${name}.m4a`);
      expect(existsSync(`public/audio/${e.file}`), `${e.file} is on disk`).toBe(true);
      expect(statSync(`public/audio/${e.file}`).size, `${e.file} has content`).toBeGreaterThan(1000);
      expect(committed, `${e.file} is committed`).toContain(e.file);
      expect(e.duration, name).toBeGreaterThan(0);
    }
  });
  it('lists every committed sound file', () => {
    expect(committed.filter((f) => !manifest.files[f.replace(/\.m4a$/, '')])).toEqual([]);
  });
  it('holds no Sonniss recording', () => {
    expect(names.filter((n) => n.startsWith('sn_'))).toEqual([]);
  });
  it('has a source record and a credit for every file', () => {
    for (const name of names) {
      expect(sources[name]?.file, `${name} in SOURCES.json`).toBe(`${name}.m4a`);
      expect(sources[name].licence.length, `${name} has a licence`).toBeGreaterThan(8);
      // Recordings are credited one by one; the sounds made in code share one paragraph.
      expect(name.startsWith('accent_') ? credits.includes('accent_*.m4a') : credits.includes(`${name}.m4a |`), `${name} in CREDITS.txt`).toBe(true);
    }
  });
  it('names the sounds of Almighty Push and of movement, made in code', () => {
    for (const name of ['accent_push_gather', 'accent_push_release', 'accent_push_wave', 'accent_push_tail', 'accent_move_dash', 'accent_move_hop']) {
      expect(manifest.files[name], name).toBeDefined();
      expect(sources[name].licence, name).toMatch(/Original to Wristcast/);
      expect(credits, name).toContain(name);
    }
  });
});
