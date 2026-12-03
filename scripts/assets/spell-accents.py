"""Render the game's original spell accents with Python and FFmpeg. No source recordings."""
from array import array
import json
from math import cos, exp, log, pi, sin, sqrt, tau
from pathlib import Path
from random import Random
import subprocess

RATE = 44100
OUT = Path(__file__).resolve().parents[2] / "public" / "audio"


class Accent:
    def __init__(self, duration):
        self.samples = array('f', [0]) * round(duration * RATE)
        self.random = Random(1733)

    def layer(self, at, duration, attack, decay, level, render):
        first = round(at * RATE)
        count = min(round(duration * RATE), len(self.samples) - first)
        for i in range(count):
            t = i / RATE
            # A half-cosine at both edges avoids a click, even for the short electric arcs.
            fade = (1 - cos(pi * min(1, t / attack))) / 2
            fade *= min(1, (count - i) / (RATE * .012))
            self.samples[first + i] += level * fade * exp(-t / decay) * render(t)

    def tone(self, at, duration, start, end, gain, decay, attack=.004, vibrato=0, tremolo=0):
        slope = log(end / start) / duration
        def wave(t):
            phase = start * (exp(slope * t) - 1) / slope if slope else start * t
            trill = 1 - .38 * (1 - cos(tau * tremolo * t)) if tremolo else 1
            return trill * sin(tau * phase + vibrato * sin(tau * 8 * t))
        self.layer(at, duration, attack, decay, gain, wave)

    def air(self, at, duration, start, end, gain, attack, decay, flutter=0):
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
        self.layer(at, duration, attack, decay, gain, wind)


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


def main():
    voices = [(fireball, .54), (meteor, 1.18), (singularity, .82), (tornado, .81),
              (rasengan, .78), (chidori, .60), (kamehameha, .83), (spirit_bomb, 2.75),
              (skyrend_call, .85), (skyrend_cut, 2.1), (eclipse_charge, 2.6),
              (eclipse_open, 3.05), (eclipse_fall, 3.25),
              (sunfall_grab, 1.42), (sunfall_hold, 3.20), (sunfall_throw, 1.12), (sunfall_impact, 4.52)]
    manifest_path = OUT / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    for render, duration in voices:
        s = Accent(duration)
        render(s)
        # Keep each layer at -4 dBFS before the per-event gain and the game's master limiter.
        scale = .631 / max(map(abs, s.samples))
        pcm = array('f', (v * scale for v in s.samples))
        name = f"accent_{render.__name__}"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ac", "1",
                        "-ar", str(RATE), "-i", "pipe:0", "-c:a", "aac", "-b:a", "96k",
                        "-movflags", "+faststart", str(OUT / f"{name}.m4a")],
                       input=pcm.tobytes(), check=True)
        manifest["files"][name] = dict(file=f"{name}.m4a", duration=duration, loop=(render is sunfall_hold), channels=1)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
