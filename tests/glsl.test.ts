import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// A shader that names a variable with a word GLSL ES keeps for itself does not compile, and
// the game only finds out in the browser ("useProgram: program not valid"). `half` did this
// once in the scorch decal. This reads every source file and refuses such a declaration.
const RESERVED = ['half', 'patch', 'sample', 'filter', 'input', 'output', 'common', 'partition', 'active', 'superp', 'fixed', 'unsigned', 'long', 'short', 'double', 'cast', 'namespace', 'using', 'inline', 'noinline', 'volatile', 'public', 'static', 'extern', 'external', 'interface', 'template', 'this', 'packed', 'resource', 'goto', 'enum', 'typedef', 'union', 'class', 'asm', 'sizeof', 'smooth', 'flat', 'centroid', 'layout', 'switch', 'default'];
const DECL = new RegExp(`\\b(?:float|int|bool|vec[234]|mat[234])\\s+(${RESERVED.join('|')})\\b\\s*[=;,)]`);

function sources(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('shaders', () => {
  it('declare no variable named with a word reserved by GLSL ES', () => {
    const bad: string[] = [];
    for (const file of sources(join(__dirname, '..', 'src'))) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const m = DECL.exec(line);
        if (m) bad.push(`${file}:${i + 1} "${m[1]}"`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('the check itself sees a bad declaration', () => {
    expect(DECL.test('float half = 0.5;')).toBe(true);
    expect(DECL.test('float wide = half_width;')).toBe(false);
    expect(DECL.test('const half = radius;')).toBe(false);
  });
});
