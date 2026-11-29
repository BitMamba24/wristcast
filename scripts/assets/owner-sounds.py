#!/usr/bin/env python3
"""Cuts the game owner's own sound effects (generated with ElevenLabs) into the layers the
four newest spells use, in the same form as the rest of public/audio: mono, trimmed, faded,
peak-normalised, AAC-LC .m4a. Updates manifest.json, SOURCES.json and CREDITS.txt.

Usage: python3 scripts/assets/owner-sounds.py   (needs ffmpeg; originals in
assets-src/audio/owner-elevenlabs/)"""
import json, os, re, subprocess, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'assets-src/audio/owner-elevenlabs')
OUT = os.path.join(ROOT, 'public/audio')
CREDIT = 'Sound effects generated with ElevenLabs by the game owner'

# name, source, start, end, fade in (ms), fade out (ms), peak target (dBFS), loop, kbps
CUTS = [
    ('vortex_orb', 'vortex-orb.mp3', 0.45, 5.25, 20, 250, -1.2, False, 96),
    ('vortex_orb_loop', 'vortex-orb.mp3', 1.50, 3.30, 3, 3, -6.0, True, 64),
    ('storm_edge_loop', 'storm-edge.mp3', 0.20, 3.20, 3, 3, -6.0, True, 96),
    ('storm_edge_strike', 'storm-edge.mp3', 1.60, 4.60, 4, 500, -1.2, False, 96),
    ('sunlance_charge', 'sunlance.mp3', 0.40, 6.60, 30, 250, -1.2, False, 96),
    ('sunlance_beam', 'sunlance.mp3', 6.60, 11.84, 10, 600, -1.2, False, 96),
    ('gathering_star', 'gathering-star.mp3', 0.00, 4.70, 10, 400, -1.2, False, 96),
]


def run(*a):
    return subprocess.run(a, check=True, capture_output=True, text=True)


def levels(path):
    err = run('ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'volumedetect', '-f', 'null', '-').stderr
    peak = float(re.search(r'max_volume: (-?[\d.]+)', err).group(1))
    mean = float(re.search(r'mean_volume: (-?[\d.]+)', err).group(1))
    err = run('ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128', '-f', 'null', '-').stderr
    lufs = float(re.findall(r'I:\s+(-?[\d.]+) LUFS', err)[-1])
    return peak, mean, lufs


manifest = json.load(open(os.path.join(OUT, 'manifest.json')))
sources = json.load(open(os.path.join(ROOT, 'assets-src/audio/SOURCES.json')))
credit_lines = []
for name, src, t0, t1, fin, fout, target, loop, kbps in CUTS:
    dur = round(t1 - t0, 2)
    cut = f'atrim={t0}:{t1},asetpts=PTS-STARTPTS,pan=mono|c0=0.5*c0+0.5*c1,afade=t=in:d={fin / 1000},afade=t=out:st={dur - fout / 1000}:d={fout / 1000}'
    out = os.path.join(OUT, f'{name}.m4a')
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, 'a.wav')
        run('ffmpeg', '-y', '-v', 'error', '-i', os.path.join(SRC, src), '-af', cut, '-ar', '44100', wav)
        gain = target - levels(wav)[0]
        # Normalise against the decoded AAC, as the other files were: encode, measure, correct once.
        for _ in range(2):
            run('ffmpeg', '-y', '-v', 'error', '-i', wav, '-af', f'volume={gain}dB', '-c:a', 'aac', '-b:a', f'{kbps}k', '-ac', '1', '-ar', '44100', '-movflags', '+faststart', out)
            gain += target - levels(out)[0]
    peak, mean, lufs = levels(out)
    real = float(run('ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out).stdout)
    processing = (
        f'mono downmix; {"steady" if loop else "segment"} {t0:.2f}-{t1:.2f} s of source; '
        + (f'{fin} ms edge fades only (crossfade in code); ' if loop else f'{fin} ms fade-in, {fout} ms fade-out; ')
        + f'peak-normalised to {target} dBFS (measured on decoded file); AAC-LC {kbps} kbps mono 44.1 kHz .m4a'
    )
    manifest['files'][name] = {'file': f'{name}.m4a', 'duration': round(real, 2), 'loop': loop, 'channels': 1}
    sources[name] = {
        'file': f'{name}.m4a', 'kind': 'loop' if loop else 'shot', 'loop': loop, 'title': src, 'author': 'the game owner (generated with ElevenLabs)',
        'url': '', 'licence': f'{CREDIT}; used here with the owner\'s permission', 'origin': 'supplied by the game owner',
        'original': f'assets-src/audio/owner-elevenlabs/{src}', 'remix_sources': [], 'processing': processing, 'duration': round(real, 2), 'channels': 1,
        'size': os.path.getsize(out), 'peak_db': round(peak, 2), 'mean_db': round(mean, 1), 'lufs': lufs,
    }
    credit_lines.append(f'{name}.m4a | {src} | the game owner | (no public page) | {CREDIT} | {processing}')
    print(f'{name:20s} {real:5.2f} s  peak {peak:6.2f} dBFS  mean {mean:6.1f} dB  {lufs:6.1f} LUFS  {os.path.getsize(out) // 1024} KB')

json.dump(manifest, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=2)
json.dump(sources, open(os.path.join(ROOT, 'assets-src/audio/SOURCES.json'), 'w'), indent=2)
path = os.path.join(OUT, 'CREDITS.txt')
text = open(path).read()
marker = '\n# Owner-made sounds\n'
text = text.split(marker)[0].rstrip('\n') + '\n' + marker + f'{CREDIT}. These are not CC0: they belong to the game owner.\n' + '\n'.join(credit_lines) + '\n'
open(path, 'w').write(text)
