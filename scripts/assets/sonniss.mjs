// Recordings for the first four spells, from the Sonniss #GameAudioGDC bundles.
//
// Their licence (https://sonniss.com/gdc-bundle-license/) lets anyone use them in a game,
// free, and does not let anyone pass the recordings on as files. So neither the originals
// nor the cut files are in this repository: .gitignore keeps them out, and this script gets
// them again from Sonniss's own mirror. A built game may contain them. Never commit them.
//
// Usage: node scripts/assets/sonniss.mjs            fetch what is missing, then cut
//        node scripts/assets/sonniss.mjs check      exit 1 when a cut file is missing
//        node scripts/assets/sonniss.mjs cut        cut again from originals already here
// Needs ffmpeg. Originals (about 305 MB) go to assets-src/audio/sonniss/, the cut files
// (about 1.5 MB) to public/audio/sn_*.m4a with their list in public/audio/sonniss.json.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const MIRROR = 'https://ftpmirror.your.org/pub/misc/sonniss';
const DF = 'Gregor Quendel ? Designed Fire';
const GW = 'Coll Anderson - Gentle Wind';

// name, bundle year, library folder, file, start (s), length (s; 0 = to the end), loop
export const SOUNDS = [
  ['boom', 2017, 'Gamemaster Audio -  Explosion Sound Pack', 'explosion_large_08.wav', 0, 0, false],
  ['deep', 2020, 'Stefano Cremona - Explosions', 'DeepExplosion02.wav', 0, 0, false],
  ['tail', 2020, 'Stefano Cremona - Explosions', 'BigExplosion02.wav', 0, 13, false],
  ['far', 2018, 'Lukas Tvrdon - Distant Blast', 'Distant Blast 38.wav', 0, 0, false],
  ['fireball', 2018, DF, 'Designed Fire - Impacts - Large, ignition 03.wav', 0, 10, false],
  ['swoosh', 2018, DF, 'Designed Fire - Swooshes - Burst, evolving 34.wav', 2.2, 2.4, false],
  ['slam', 2016, 'Game Audio Factory - GAFSFX01 - Dark Materials', 'GAF SFX01 - HORROR - Hammer Impact, huge.wav', 0, 1.4, false],
  ['dark', 2016, '3maze - High Impact', 'med_dark_001.wav', 0, 0, false],
  ['rubble', 2017, 'Mechanical Wave - Rock,Brick and Dirt - Part 02', 'Crumbling Rock Slide_RBDII 07.wav', 0, 0, false],
  ['bricks', 2020, 'PMSFX - Shattering Bricks', 'PM_SB_DESIGNED_IMPACT_116 Impact brick rock dirt gravel designed multi LFE.wav', 0, 0, false],
  ['dust', 2020, 'Bluezone - Tank - Explosion Sound Effects', 'Bluezone_BC0271_debris_falling_rock_dust_002.wav', 0, 0, false],
  ['quake', 2018, 'Olivier Girardot - Guns & Explosions', 'Earthquake 3 - Big.wav', 14, 10, true],
  ['stress', 2019, 'Rock The Speakerbox - Broken', 'BROKEN - DESIGNED - MINE SHAFT Wood Metal Stress Very Long 06.wav', 1, 12, true],
  ['grind', 2018, 'Gregor Quendel - Designed Rocks', 'Designed Rocks - EVO19 - Texture - Filtered 4.wav', 1.5, 12, true],
  ['gusts', 2018, 'Discover Oregon - Wind and Storms', 'Wind Gusts 2016 Lookout Snow - Biggest Gusts Long.wav', 118, 14, true],
  ['whistle', 2020, GW, 'EFX SD Wind Soft Whistling Gusts 04.wav', 20, 12, true],
  ['wind', 2020, GW, 'EFX SD Design Wind Swells 03.wav', 20, 14, true],
  ['stove', 2020, GW, 'EFX SD Fire in Metal Stove 03.wav', 10, 10, true],
  ['firetex', 2018, DF, 'Designed Fire - Textures - Rumbling, glitch.wav', 2, 12, true],
  ['firewind', 2018, DF, 'Designed Fire - Winds - Binaural, swoosh, waves 02.wav', 1, 10, true],
].map(([name, year, library, file, from, length, loop]) => ({ name, year, library, file, from, length, loop }));

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const srcDir = path.join(root, 'assets-src', 'audio', 'sonniss');
const outDir = path.join(root, 'public', 'audio');
const listFile = path.join(outDir, 'sonniss.json');
const original = (s) => path.join(srcDir, String(s.year), s.library.replace('?', '_'), s.file);
const cutFile = (s) => path.join(outDir, `sn_${s.name}.m4a`);
const url = (s) => `${MIRROR}${s.year}/individual/${encodeURIComponent(s.library)}/${encodeURIComponent(s.file)}`;

const ffmpeg = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'inherit', 'inherit'] });
function measure(file) {
  const err = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  return { peak: Number(/max_volume: (-?[\d.]+)/.exec(err)?.[1] ?? 0), mean: Number(/mean_volume: (-?[\d.]+)/.exec(err)?.[1] ?? 0) };
}
function seconds(file) {
  return Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout);
}

function missing() {
  if (!fs.existsSync(listFile)) return SOUNDS.map((s) => s.name);
  return SOUNDS.filter((s) => !fs.existsSync(cutFile(s))).map((s) => s.name);
}

async function fetchAll() {
  for (const s of SOUNDS) {
    const f = original(s);
    if (fs.existsSync(f)) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const r = await fetch(url(s));
    if (!r.ok || !r.body) throw new Error(`could not get ${s.name}: HTTP ${r.status} ${url(s)}`);
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(`${f}.part`));
    fs.renameSync(`${f}.part`, f);
    console.log(`got ${s.name} (${(fs.statSync(f).size / 1048576).toFixed(1)} MB)`);
  }
}

function cutAll() {
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wristcast-sn-'));
  const list = {};
  for (const s of SOUNDS) {
    const src = original(s);
    if (!fs.existsSync(src)) throw new Error(`original not here: ${s.name} (${src}). Run without "cut" to fetch it.`);
    const wav = path.join(tmp, 'a.wav');
    const window = [...(s.from ? ['-ss', String(s.from)] : []), ...(s.length ? ['-t', String(s.length)] : [])];
    // One-shots start at their first sound; loops keep their window as it is (crossfaded in code).
    const trim = s.loop ? '' : 'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.01,';
    ffmpeg(...window, '-i', src, '-af', `${trim}aresample=44100`, '-ac', '1', wav);
    const dur = seconds(wav);
    const fade = s.loop ? `afade=t=in:d=0.003,afade=t=out:st=${(dur - 0.003).toFixed(3)}:d=0.003` : `afade=t=in:d=0.002,afade=t=out:st=${Math.max(0, dur - 0.25).toFixed(3)}:d=0.25`;
    const target = s.loop ? -6 : -1.2;
    let gain = target - measure(wav).peak;
    const out = cutFile(s);
    // Normalised against the decoded AAC, as the other files were: encode, measure, correct once.
    for (let i = 0; i < 2; i++) {
      ffmpeg('-i', wav, '-af', `${fade},volume=${gain.toFixed(2)}dB`, '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-ar', '44100', '-movflags', '+faststart', out);
      gain += target - measure(out).peak;
    }
    const m = measure(out);
    list[`sn_${s.name}`] = { file: `sn_${s.name}.m4a`, duration: Number(seconds(out).toFixed(2)), loop: s.loop, channels: 1 };
    console.log(`sn_${s.name.padEnd(9)} ${seconds(out).toFixed(2).padStart(6)} s  peak ${m.peak.toFixed(1)} dBFS  mean ${m.mean.toFixed(1)} dB  ${Math.round(fs.statSync(out).size / 1024)} KB`);
  }
  fs.writeFileSync(listFile, JSON.stringify({ files: list }, null, 2));
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] ?? 'fetch';
  if (cmd === 'check') {
    const gone = missing();
    if (gone.length) {
      console.error(`Sonniss recordings missing (${gone.join(', ')}). The game plays without them, with plainer sound for spells 1 to 4.\nTo get them: node scripts/assets/sonniss.mjs`);
      process.exit(1);
    }
    console.log(`All ${SOUNDS.length} Sonniss recordings are here.`);
  } else if (cmd === 'cut') cutAll();
  else if (cmd === 'fetch') {
    await fetchAll();
    cutAll();
  } else throw new Error('fetch, cut or check');
}
