import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, with no types
import { SOUNDS } from '../scripts/assets/sonniss.mjs';

// The Sonniss licence lets a game use the recordings and forbids passing them on as files.
// This repository is public, so neither the originals nor the cut files may ever be in it.
describe('Sonniss recordings', () => {
  it('are not tracked by git', () => {
    const tracked = execFileSync('git', ['ls-files', 'public/audio', 'assets-src/audio'], { encoding: 'utf8' }).split('\n');
    expect(tracked.filter((f) => /(^|\/)sn_|\/sonniss\/|sonniss\.json$/.test(f))).toEqual([]);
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
