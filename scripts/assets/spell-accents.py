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


def main():
    voices = [(fireball, .54), (meteor, 1.18), (singularity, .82), (tornado, .81),
              (rasengan, .78), (chidori, .60), (kamehameha, .83), (spirit_bomb, 2.75)]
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
        manifest["files"][name] = dict(file=f"{name}.m4a", duration=duration, loop=False, channels=1)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
