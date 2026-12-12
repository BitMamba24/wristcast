"""Render the game's original spell accents with Python and FFmpeg. No source recordings.

Usage: python3 scripts/assets/spell-accents.py [name ...]
  With names (push_gather move_dash ...) only those are rendered, so the other files are not
  encoded again. With --record nothing is rendered: the files on disk are measured and their
  entries in assets-src/audio/SOURCES.json are written. Needs only the standard library
  and ffmpeg."""
from array import array
import json
from math import cos, exp, log, pi, sin, sqrt, tanh, tau
from pathlib import Path
from random import Random
import re
import subprocess
import sys

RATE = 44100
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "public" / "audio"
SOURCES = ROOT / "assets-src" / "audio" / "SOURCES.json"


class Accent:
    def __init__(self, duration):
        self.samples = array('f', [0]) * round(duration * RATE)
        self.random = Random(1733)

    def layer(self, at, duration, attack, decay, level, render, release=.012):
        first = round(at * RATE)
        count = min(round(duration * RATE), len(self.samples) - first)
        for i in range(count):
            t = i / RATE
            # A half-cosine at both edges avoids a click, even for the short electric arcs.
            fade = (1 - cos(pi * min(1, t / attack))) / 2
            fade *= min(1, (count - i) / (RATE * release))
            self.samples[first + i] += level * fade * exp(-t / decay) * render(t)

    def tone(self, at, duration, start, end, gain, decay, attack=.004, vibrato=0, tremolo=0, release=.012, drive=0):
        slope = log(end / start) / duration
        def wave(t):
            phase = start * (exp(slope * t) - 1) / slope if slope else start * t
            trill = 1 - .38 * (1 - cos(tau * tremolo * t)) if tremolo else 1
            sample = sin(tau * phase + vibrato * sin(tau * 8 * t))
            # Driven, the sine grows overtones: a sub-bass blow that small speakers still show.
            return trill * (tanh(drive * sample) / tanh(drive) if drive else sample)
        self.layer(at, duration, attack, decay, gain, wave, release)

    def rumble(self, at, duration, start, end, gain, attack, decay, flutter=0, release=.012):
        # Noise through two one-pole low-passes whose corner moves: the body of a roar, with no pitch of its own.
        slope = log(end / start) / duration
        a = b = 0.
        def roar(t):
            nonlocal a, b
            k = 1 - exp(-tau * start * exp(slope * t) / RATE)
            a += k * (self.random.uniform(-1, 1) - a)
            b += k * (a - b)
            pulse = .62 + .38 * cos(tau * flutter * t) if flutter else 1
            return 1.7 * pulse * b / sqrt(k)
        self.layer(at, duration, attack, decay, gain, roar, release)

    def air(self, at, duration, start, end, gain, attack, decay, flutter=0, release=.012):
        # A two-pole resonator follows a moving band of wind through the spectrum.
        slope = log(end / start) / duration
        radius = exp(-pi * 260 / RATE)
        a = b = 0.
        def wind(t):
            nonlocal a, b
            hz = start * exp(slope * t)
            sample = (2 * radius * cos(tau * hz / RATE) * a - radius * radius * b
                      + (1 - radius) * sin(tau * hz / RATE) * self.random.uniform(-1, 1))
            b, a = a, sample
            pulse = .62 + .38 * cos(tau * flutter * t) if flutter else 1
            return 15 * pulse * sample
        self.layer(at, duration, attack, decay, gain, wind, release)


def fireball(s):
    # A flint strike followed by hot air passing the caster.
    s.air(0, .07, 6600, 2600, .55, .002, .018)
    s.tone(.018, .19, 315, 74, .55, .043)
    s.air(.037, .49, 2600, 430, 1.0, .035, .19, 26)


def meteor(s):
    # The ringing splinters arrive after the initial stone impact.
    for i, pitch in enumerate([580, 930, 1435, 1940]):
        s.tone(.04 + i * .027, .88, pitch, pitch * .86, .36 / sqrt(i + 1), .32 - .04 * i)
    s.air(.15, .95, 2200, 700, .9, .06, .31)
    s.tone(.26, .85, 144, 49, .85, .24)


def singularity(s):
    # Four inharmonic bands fold down toward a single low pitch.
    for i, pitch in enumerate([147, 352, 635, 1108]):
        s.tone(i * .012, .74, pitch, 52 + i * 4, .45 / sqrt(i + 1), .37, .032, .15)
    s.air(0, .39, 3900, 350, .78, .008, .20)


def tornado(s):
    # Stagger the gusts so three separate rotations gather speed.
    for i, at in enumerate([0, .25, .43]):
        s.air(at, .32, 620 + 230 * i, 2600 + 420 * i, .6 + .2 * i, .074, .2, 8)
        s.tone(at + .05, .29, 250 + 44 * i, 570 + 80 * i, .18, .16, .055, .5)


def rasengan(s):
    # The rotor slides down past the caster with two beating harmonics.
    s.air(0, .71, 2400, 580, .8, .025, .32, 31)
    s.tone(0, .73, 570, 107, .52, .33, .013, 1.4, 33)
    s.tone(.026, .62, 851, 165, .20, .29, .017, .8, 29)


def chidori(s):
    for i, at in enumerate([0, .034, .094]):
        s.air(at, .084, 5900 - i * 410, 1800, .9, .001, .034)
        s.tone(at, .088, 3100 - 480 * i, 320 + 150 * i, .39, .027, .0015)
    s.air(.12, .38, 2900, 620, .65, .012, .12, 42)


def kamehameha(s):
    # Two notes converge on an octave as the beam leaves the hands.
    s.air(0, .65, 900, 4800, .95, .026, .19)
    s.tone(0, .60, 780, 330, .45, .27, .014, .3)
    s.tone(.018, .74, 226, 165, .65, .34, .018, .32, 18)
    s.tone(.04, .50, 970, 660, .15, .20, .022)


def spirit_bomb(s):
    # A slow bell chord emerges through the blast while the valley settles.
    for at, pitch, gain in [(0, 147, .72), (.09, 220, .42), (.16, 369.99, .32), (.23, 554.37, .19)]:
        s.tone(at, 2.45, pitch * 1.026, pitch, gain, .83, .13, .21)
        s.tone(at, 1.5, pitch * 2.72, pitch * 2.71, gain * .22, .39, .035)
    s.air(.06, 1.4, 2700, 680, .55, .15, .41)



def skyrend_call(s):
    # The filament pulls taut. Two glass harmonics converge just before the cut.
    s.air(0, .14, 5100, 900, .62, .002, .033)
    for partial, gain in [(1, .52), (2, .28), (3, .19), (5, .12)]:
        s.tone(.018, .78, 312 * partial, 586 * partial, gain, 1.1, .14, .31)
        s.tone(.029, .78, 344 * partial, 587 * partial, gain * .46, .95, .18, .24)
    s.air(.08, .68, 900, 6000, .84, .30, .65)


def skyrend_cut(s):
    # A fast metallic tear with a widening split in pitch, then the weight of the shear.
    for at, pitch, gain in [(0, 1880, 1.0), (.024, 1150, .68), (.073, 815, .42)]:
        s.air(at, .32, 7400, 650, gain, .002, .094)
        s.tone(at, .65, pitch, pitch * .21, gain * .63, .18, .003, .42)
        s.tone(at, .42, pitch * .57, pitch * 1.68, gain * .19, .10, .002)
    s.tone(.105, .87, 181, 41, 1.3, .28, .012)
    s.air(.16, 1.55, 1800, 115, .95, .055, .55, 17)
    # Fragments ring, answering the initial tear at increasing distances.
    for i, t in enumerate([.35, .59, .93]):
        s.tone(t, 1.05, 1410 / (1 + i*.27), 999 / (1 + i*.31), .20 / (i+1), .35, .013, .42)


def eclipse_charge(s):
    # Clock teeth tick faster as a bowed fifth climbs underneath.
    for freq, gain in [(73.42, .62), (110, .40), (220, .16), (331, .12)]:
        s.tone(0, 2.55, freq * .9, freq * 2, gain, 3.2, .37, .42)
    for i, at in enumerate([.06, .55, .97, 1.32, 1.61, 1.85, 2.05, 2.20, 2.32]):
        pitch = 1060 + i * 92
        s.tone(at, .11, pitch, pitch * .37, .68, .017, .001)
        s.air(at + .012, .075, 5000, 1900, .6, .001, .021)


def eclipse_open(s):
    # A suspended bell chord grows over the ridge while the light goes out.
    for i, freq in enumerate([73.42, 110, 164.81, 233.08]):
        at = .12 * i
        s.tone(at, 2.84, freq*1.013, freq, .60 / sqrt(i+1), 2.3, .09 + .08*i, .4)
        s.tone(at, 1.8, freq*2.72, freq*2.70, .31 / sqrt(i+1), .77, .032)
        s.tone(at, 1.5, freq*4.11, freq*4.08, .14 / sqrt(i+1), .48, .016)
    s.air(.02, 2.9, 440, 2900, 1.0, .70, 2.0, 5)
    s.tone(2.2, .52, 690, 1040, .24, .65, .21, .22)


def eclipse_fall(s):
    # The disk shuts with one dry blow; the ground answers a fraction of a second later.
    s.air(0, .22, 7000, 1100, 1.15, .001, .058)
    s.tone(0, .35, 760, 144, .70, .105, .002)
    s.tone(.11, 1.6, 116, 35, .96, .53, .014)
    s.air(.14, 2.5, 1200, 74, 1.52, .035, .74, 9)
    for i, freq in enumerate([73.42, 110, 146.83, 220]):
        s.tone(.18+i*.06, 2.85, freq*1.018, freq, .48 / sqrt(i+1), 1.08, .09, .3)
    for i, at in enumerate([.45, .68, 1.04, 1.57]):
        s.air(at, .33, 1900-200*i, 270, .76/(1+.38*i), .008, .098)

def sunfall_grab(s):
    # A thin thread catches overhead. It stretches into a broad downward shear as the sun falls.
    for i, pitch in enumerate([478, 715, 1082, 1660]):
        s.tone(i * .037, 1.25, pitch, pitch * .21, .5 / sqrt(i + 1), .80, .16 + .035 * i, .6)
    s.air(0, .86, 540, 4700, 1.15, .41, .56)
    s.air(.49, .85, 4800, 360, .98, .04, .30, 11)
    s.tone(.67, .67, 185, 49, .96, .24, .025)


def sunfall_hold(s):
    # A slow pair of beating partials under a ring of turbulent hot air.
    for pitch, gain in [(73, .63), (75, .32), (146, .25), (220, .22), (365, .09)]:
        s.tone(0, 3.2, pitch, pitch, gain, 24, .12, .29)
    s.air(0, 3.2, 920, 1430, .65, .25, 16, 5)
    s.air(0, 3.2, 1920, 1250, .36, .34, 15, 3)


def sunfall_throw(s):
    # The pitch rises with the arm, then drops through the listener as the sphere leaves.
    s.tone(0, .17, 162, 550, .68, .18, .043)
    s.air(0, .22, 730, 5800, 1.15, .072, .13)
    for i, pitch in enumerate([520, 780, 1030]):
        s.tone(.10 + .012 * i, .72, pitch, pitch * .135, .58 / sqrt(i + 1), .22, .009, .6)
    s.air(.10, 1.0, 5700, 260, 1.26, .018, .34, 25)


def sunfall_impact(s):
    # A short ion crack, two expanding pressure fronts and falling semitones in their wake.
    s.air(0, .16, 8200, 1300, 1.6, .001, .037)
    s.tone(.008, .29, 715, 126, .68, .069, .003)
    s.tone(.035, 1.55, 144, 31, 1.65, .46, .009)
    s.air(.06, 1.75, 2350, 110, 1.60, .027, .53, 14)
    s.tone(.22, 1.75, 90, 38, .86, .65, .047)
    s.air(.39, 2.85, 1190, 88, 1.46, .15, .90)
    for i, freq in enumerate([155.56, 233.08, 293.66, 369.99]):
        at = .44 + i * .12
        s.tone(at, 3.52, freq * 1.05946, freq, .60 / sqrt(i + 1), 1.29, .20, .36)
        s.tone(at, 2.42, freq * 2.021, freq * 2, .22 / sqrt(i + 1), .86, .28)
    for i, at in enumerate([.79, 1.18, 1.70, 2.32]):
        s.air(at, .70, 2200 / (1 + i*.27), 230, .85 / (1 + i*.30), .065, .19)



def push_gather(s):
    # Air is drawn in toward the caster: wind climbs and tightens while a pressure tone
    # under it rises an octave. In the last half second all of it lets go but one thread.
    s.air(0, 3.3, 210, 1500, 1.0, 2.5, 30, 2.5, release=.55)
    s.air(.35, 2.95, 560, 4600, .6, 2.3, 30, release=.5)
    s.rumble(0, 3.3, 90, 520, .8, 2.6, 30, release=.6)
    for pitch, gain in [(36.7, 1.0), (55, .62), (73.4, .40), (110, .22), (146.8, .12)]:
        s.tone(0, 3.3, pitch, pitch * 2, gain, 30, 2.6, .22, release=.6)
    s.tone(0, 3.3, 37.9, 77.0, .5, 30, 2.6, release=.6)
    s.tone(2.45, 1.05, 2960, 3136, .06, 30, .5, .1, release=.4)


def push_release(s):
    # A crack of pressure, over in a twentieth of a second, and under it one dry blow that
    # falls from 82 Hz to below 30. No ring: the air has nothing left to ring in.
    s.air(0, .045, 9500, 3000, 1.3, .0004, .009)
    s.air(.002, .11, 5200, 700, 1.0, .0008, .026)
    s.tone(0, .05, 3100, 240, .8, .010, .0004)
    s.tone(0, 1.45, 82, 27, 2.4, .40, .003, drive=2.2)
    s.tone(.004, .9, 123, 41, .9, .17, .003)
    s.tone(0, .22, 210, 55, .9, .05, .0015)
    s.rumble(.01, .5, 900, 60, .9, .003, .09)


def piece(s, at, size):
    # One piece of stone coming down: a knock with a pitch of its own, a second partial out
    # of tune with it (stone, not a bell) and the grit it throws.
    pitch = (170 + 1100 * s.random.random() ** 2) / (.55 + size)
    s.tone(at, .09 + .1 * size, pitch, pitch * .9, .5 * size, .016 + .03 * size, .001)
    s.tone(at, .06, pitch * 2.7, pitch * 2.5, .2 * size, .008, .0008)
    band = 1800 + 3500 * s.random.random()
    s.air(at, .05 + .06 * size, band, band * .7, .42 * size, .0008, .008 + .016 * size)


def push_wave(s):
    # A wall of wind and stone. It rises in a third of a second, passes over, and falls in
    # pitch as it goes away across the valley.
    s.rumble(0, 4.6, 1500, 70, 1.6, .32, 1.15, 9, release=1.2)
    s.rumble(.05, 3.6, 5200, 300, .7, .28, .7, 23, release=.8)
    s.air(0, 3.2, 1500, 170, 1.2, .3, .95, 13, release=.6)
    s.air(.08, 2.6, 3100, 380, .7, .26, .65, 19, release=.5)
    s.air(.12, 4.2, 520, 80, 1.3, .4, 1.3, 6, release=1)
    # Stone grinding on stone under the wind: low growls that slide down as the wall leaves.
    for i, pitch in enumerate([61.7, 82.4, 110, 155.6]):
        s.tone(.03 * i, 3.8, pitch * 1.42, pitch * .6, .8 / sqrt(i + 1), 1.2, .3, .9, 23 + 5 * i, release=.8)
    s.tone(0, 3.5, 58, 29, 1.3, 1.1, .25, release=.6)
    # What it knocks loose on the way.
    for i in range(30):
        piece(s, .3 + 3.9 * (i / 30) ** 1.25 + s.random.uniform(-.05, .05), s.random.uniform(.35, 1) * (1 - .6 * i / 30))


def push_tail(s):
    # Afterwards: the last of the wind dying off, and pieces still coming down for seven
    # seconds, fewer and further apart. Some land twice.
    s.rumble(0, 5.5, 380, 90, .25, .8, 2.2, release=2)
    s.air(0, 6, 900, 300, .12, 1.2, 2.5, 3, release=2)
    at = .2
    while at < 7.1:
        size = s.random.uniform(.3, 1) * (1 - .45 * at / 7.5)
        piece(s, at, size)
        if s.random.random() < .45:
            gap = s.random.uniform(.09, .2)
            piece(s, at + gap, size * .55)
            if s.random.random() < .5:
                piece(s, at + gap * 1.6, size * .3)
        at += s.random.uniform(.08, .34) * (1 + at * .4)


def move_dash(s):
    # A robe snapping taut and the air closing behind it: two quick sweeps and a soft push under them.
    s.air(0, .16, 420, 3400, 1.0, .05, .08, 34)
    s.air(.07, .36, 3600, 380, 1.1, .03, .11, 27)
    s.rumble(0, .34, 1400, 180, .8, .04, .1)
    s.tone(0, .22, 128, 58, .6, .07, .012)


def move_hop(s):
    # A second jump off nothing: a puff of air under the feet and three glass notes going up.
    s.air(0, .2, 700, 4200, .9, .03, .07)
    s.rumble(0, .16, 900, 250, .5, .01, .05)
    for at, pitch, gain in [(0, 880, .5), (.045, 1318.5, .42), (.09, 1760, .2)]:
        s.tone(at, .5, pitch * .985, pitch, gain, .11, .004)
        s.tone(at, .3, pitch * 2.76, pitch * 2.75, gain * .18, .05, .002)
    s.air(.05, .3, 5200, 7600, .25, .02, .09, 31)


VOICES = [(fireball, .54), (meteor, 1.18), (singularity, .82), (tornado, .81),
          (rasengan, .78), (chidori, .60), (kamehameha, .83), (spirit_bomb, 2.75),
          (skyrend_call, .85), (skyrend_cut, 2.1), (eclipse_charge, 2.6),
          (eclipse_open, 3.05), (eclipse_fall, 3.25),
          (sunfall_grab, 1.42), (sunfall_hold, 3.20), (sunfall_throw, 1.12), (sunfall_impact, 4.52),
          (push_gather, 3.5), (push_release, 1.5), (push_wave, 5.0), (push_tail, 7.6),
          (move_dash, .46), (move_hop, .62)]
PROCESSING = "synthesized (no source recording); peak-normalised to -4 dBFS before encoding; AAC-LC 96 kbps mono 44.1 kHz .m4a"


def levels(path):
    """Peak and mean level (dBFS) and integrated loudness (LUFS, None under 0.4 s) of a file."""
    def ffmpeg(effect):
        return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af", effect, "-f", "null", "-"],
                              check=True, capture_output=True, text=True).stderr
    err = ffmpeg("volumedetect")
    peak = float(re.search(r"max_volume: (-?[\d.]+)", err).group(1))
    mean = float(re.search(r"mean_volume: (-?[\d.]+)", err).group(1))
    found = re.findall(r"I:\s+(-?[\d.]+) LUFS", ffmpeg("ebur128"))
    lufs = float(found[-1]) if found and float(found[-1]) > -69 else None
    return peak, mean, lufs


def record(sources, render, duration):
    """The same record the recordings have in SOURCES.json, for a sound made here."""
    name = f"accent_{render.__name__}"
    path = OUT / f"{name}.m4a"
    peak, mean, lufs = levels(path)
    loop = render is sunfall_hold
    sources[name] = dict(file=f"{name}.m4a", kind="loop" if loop else "shot", loop=loop,
                         title=f"{render.__name__} (synthesized)", author="Wristcast (made in code)", url="",
                         licence="Original to Wristcast: rendered by scripts/assets/spell-accents.py, no source recording",
                         origin="scripts/assets/spell-accents.py", original="", remix_sources=[],
                         processing=PROCESSING, duration=duration, channels=1, size=path.stat().st_size,
                         peak_db=round(peak, 2), mean_db=round(mean, 1), lufs=lufs)
    print(f"{name:26s} {duration:5.2f} s  peak {peak:6.2f} dBFS  mean {mean:6.1f} dB  {lufs if lufs is not None else '   -'} LUFS  {path.stat().st_size // 1024} KB")


def main():
    args = sys.argv[1:]
    only = [a for a in args if not a.startswith("--")]
    known = {render.__name__ for render, _ in VOICES}
    if set(only) - known:
        sys.exit(f"unknown accent: {', '.join(sorted(set(only) - known))}")
    manifest_path = OUT / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    sources = json.loads(SOURCES.read_text())
    for render, duration in VOICES:
        if only and render.__name__ not in only:
            continue
        name = f"accent_{render.__name__}"
        if "--record" not in args:
            s = Accent(duration)
            render(s)
            # Keep each layer at -4 dBFS before the per-event gain and the game's master limiter.
            scale = .631 / max(map(abs, s.samples))
            pcm = array('f', (v * scale for v in s.samples))
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ac", "1",
                            "-ar", str(RATE), "-i", "pipe:0", "-c:a", "aac", "-b:a", "96k",
                            "-movflags", "+faststart", str(OUT / f"{name}.m4a")],
                           input=pcm.tobytes(), check=True)
            manifest["files"][name] = dict(file=f"{name}.m4a", duration=duration, loop=(render is sunfall_hold), channels=1)
        record(sources, render, duration)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    SOURCES.write_text(json.dumps(sources, indent=1))


if __name__ == "__main__":
    main()
