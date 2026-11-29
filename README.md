# Wristcast

An open-world wizard game for the browser that you play with your real hand through a
laptop webcam (or with mouse and keys). You carry a staff across a valley of meadows,
forests, a river and a lake, ruins and camps, and cast seven spells at monsters, at the
grass and at the buildings.

Live: https://bitmamba24.github.io/wristcast/

Working name; rename freely.

## Play

### With the webcam

- **Hold your hand up**, palm toward the screen. The staff floats beside it and the aim
  reticle sits just above your palm. **Move the hand to aim.** Near a screen edge the view
  turns that way.
- **Walk with the keyboard** while the hand casts: `W A S D` or the arrow keys, `Shift` to
  sprint, `Space` to jump, `Q` / `E` to turn.
- **Pick a spell** by holding its gesture for about half a second (or press its number):

  | Key | Spell | Select gesture | Cast |
  | --- | --- | --- | --- |
  | 1 | Cleave | point (1 finger) | point, then pinch and drag a line, let go |
  | 2 | Fireball | 2 fingers | push an open palm toward the screen |
  | 3 | Frost | 3 fingers | make a fist to charge, open the hand to release |
  | 4 | Meteor | horns (index and pinky) | fist to charge, open to release |
  | 5 | Singularity | pinky up | fist to charge, open to release |
  | 6 | Fire Tornado | open hand turned sideways | push an open palm toward the screen |
  | 7 | Growth | open hand pointing down | fist to charge, open to release |

  Holding a fist never switches spells, so a long charge is safe.

### With mouse and keys

- **Click the scene** to take the mouse (pointer lock). Move the mouse to look; spells go
  to the crosshair. `Esc` frees the mouse. Where a browser refuses pointer lock the mouse
  still looks, without the lock.
- **Click** casts Fireball and Fire Tornado. **Hold and let go** charges and releases
  Frost, Meteor, Singularity and Growth. With **Cleave**, hold the button and drag: the
  view stays still while you draw the cut.
- `W A S D` / arrows walk, `Shift` sprints, `Space` jumps, `Q` / `E` turn, `1`-`7` pick a
  spell, `R` puts the valley back as it was, `M` mutes, `H` hides the webcam preview.

Area spells show a ring on the ground where they will land. The top left shows health and
the kill count. At zero health you fall and wake up at the start.

**Quality** (button, top right): High, Medium or Low. On the first visit the game starts on
High and steps down if the first seconds run below 50 fps; the choice is remembered.
**Sound** has a mute button and a volume slider next to it. Add `?dof` to the URL for an
optional depth-of-field effect and `?nolock` to never ask for pointer lock.

The camera picture never leaves the browser. Hand tracking runs locally with MediaPipe.

## What is in the world

- **The valley**: 640 m square. A river runs through it into a lake; hills and forests rise
  on both sides; dirt paths link the starting village to a lakeside hamlet, a stone circle
  where golems sleep, a shaman camp, a wisp hollow and three ruins.
- **Monsters**, all modelled and animated in code:
  - *Moss golem*: a pile of boulders with a mossy back. Slow, hits hard with a ground slam,
    cannot be staggered, breaks into physics rubble when it dies.
  - *Gloom wisps*: small and fast, in swarms. They weave as they come and pop in sparks.
  - *Bog shaman*: keeps its distance and throws arcing hex bolts. Dissolves when it dies.

  They live in camps (which refill while you are away) and come for you in waves.
- **Spells**: Cleave cuts buildings and monsters along a line you draw. Fireball explodes
  and burns the grass. Frost freezes buildings, monsters and grass (frozen things shatter
  on the next hit and take more damage). Meteor opens rune circles in the sky, then drops a
  rock through them. Singularity opens a black hole that drags in monsters, rubble and
  walls, then bursts. Fire Tornado wanders after the nearest monster, burning the grass and
  lifting whatever is loose. Growth regrows burnt and frozen grass, heals you and slows
  monsters in the circle.
- **Grass** remembers what happened to it: burnt (with embers that cool), frozen (it
  thaws), regrown (taller and greener).

## Develop

```sh
npm install
npm run dev        # http://localhost:5173/wristcast/
npm test           # unit tests
npm run build      # typecheck + production build
npm run e2e        # Chromium run of the whole game (build first)
```

Stack: Vite, TypeScript, Three.js, Rapier (physics), MediaPipe Tasks Vision HandLandmarker.

### Layout

| Path | What |
| --- | --- |
| `src/game/game.ts` | scene, loop, input to casts, aim, test hooks |
| `src/game/spells/` | one module per spell behind a common interface (`types.ts`); `select.ts` maps gestures and keys to spells; `explosion.ts` is the shared blast |
| `src/game/world/heightmap.ts` | the shape of the world as pure math: heights, river, lake, paths, sites, masks |
| `src/game/world/grassState.ts` | the burnt / frozen / lush / heat map the shaders sample |
| `src/game/environment.ts` | sky, sun, chunked terrain with three levels of detail, camera-following grass and flowers, forests, water |
| `src/game/player.ts` | Rapier kinematic character controller, health, respawn |
| `src/game/aim.ts` | aim ray, mouse look, edge turning, hand-to-reticle mapping (pure) |
| `src/game/volume.ts`, `fires.ts`, `shards.ts`, `lights.ts` | solid fire and smoke puffs, grass flames, ice crystals, the pooled fire lights |
| `src/game/reaction.ts`, `post.ts` | shake falloff and screen moods (pure), the post-processing chain |
| `src/game/staff.ts`, `runes.ts` | the staff and the procedural rune shaders |
| `src/game/monsterAI.ts`, `monsters.ts` | the state machine (pure) and the bodies, animation, camps, waves |
| `src/game/debris.ts` | pooled physics rubble |
| `src/game/audio.ts` | sample-based sound: layering, HRTF panning, reverb, limiter |
| `src/game/destructibles.ts`, `hull.ts`, `village.ts` | breakable buildings made of convex blocks |

To add a spell: write a module that implements `Spell`, add it in `spells/index.ts`, give
it a gesture and a place in `SPELL_ORDER` in `select.ts`, an icon in `main.ts` and an orb
style in `staff.ts`.

### How it is drawn

HDR composer (MSAA) -> half-resolution GTAO (High) -> bloom (threshold near 1, so only
spell effects, the sun and lit windows bloom) -> ACES tone mapping -> warm grade, vignette,
impact chromatic aberration, and the spell mood: tint, saturation, a lens pull toward the
singularity, wind haze and a radial blur on big impacts (`post.ts`).

Fire, smoke and mist are solid, not glowing dots (`volume.ts`): each puff is one
camera-facing quad shaded as a lumpy ball, with a noise-bent outline, toon-banded sunlight
and a temperature that runs a colour ramp from a white-hot core through orange and dark red
to grey smoke. Puffs are opaque cut-outs that write depth, so they overlap like painted
clouds with no sorting and no blended overdraw; they erode and shrink instead of fading.
The same system draws the fireball trail and blast, the meteor's mushroom and smoke column,
the fire carried round the tornado, the flames on burning grass (`fires.ts`, driven by the
heat channel of the grass map), frost mist and the dark matter round the singularity.
Frost also leaves standing ice crystals (`shards.ts`).

The whole screen answers a spell (`reaction.ts`, pure math with tests): camera shake falls
off with distance, and each big spell asks for a mood that eases in and out and blends with
the others: a warm pink sky while a meteor is called, a dark drained sky under a
singularity, a cold grade for frost, a storm sky and wind haze for the tornado. The mood
reaches the sky shader, the fog and the daylight as well as the grade pass. Fire lights
the ground through a fixed pool of two point lights (`lights.ts`).

The size of an effect and the size of what it does are separate numbers: the meteor's ball
of fire is 12 m across the radius while its damage radius is unchanged, and the tornado is
48 m tall to look at while it lifts walls and monsters only in its first 15 m.

The terrain is 100 chunks of 64 m with three levels of detail and skirts. Grass is two
instanced layers (dense near, wide far) whose tiles wrap around a point ahead of the
camera; the vertex shader reads a height texture, a mask (paths, water, buildings) and the
grass state texture. Trees are instanced per 128 m chunk with a near and a far model.
Buildings are convex blocks sharing one shader; a cut splits each hull by a plane, so
slicing never needs mesh booleans. Physics runs at 60 Hz and is interpolated for
rendering. Particles, puffs, crystals, rubble, meteors, black holes, tornadoes and lights
are pooled; no light is ever added at run time. The Low and Medium tiers spawn fewer puffs
(45% and 75%) and Low uses one noise octave inside each.

### Tests

- `npm test`: gesture classifier and recognizer, filters, hand rig, quality tiers, aim-ray
  math (checked against three.js unprojection), monster AI state transitions, gesture and
  key to spell selection, the grass state map, the heightmap and the physics heightfield,
  shake falloff, mood blending and easing.
- `npm run e2e` (`scripts/e2e.mjs [url] [--headed] [--expect-build <sha>]`): plays with real
  key presses, mouse moves and clicks: look, walk, sprint, jump, collide with a building,
  aim left and right and cast each spell (checking its solid fire or ice, its screen mood
  and that nothing errors), wreck buildings, kill each monster type, get
  hurt, die, respawn, reset; then drives the gesture pipeline with synthetic hands, checks
  that sound reaches the output, the quality levels, the phone-width start screen and the
  webcam pipeline with Chrome's fake camera. It fails on any console error.
- `node scripts/perf.mjs <url> [--quality high|low] [--dpr 2]`: frame times in a visible
  window, standing still and in a heavy fight.
- `node scripts/shots.mjs <url> --out <dir> [--headed]`: review screenshots. `--only vfx`
  is the spell-effects set (each spell at a fixed camera at wind-up, impact and aftermath,
  every file under 0.5 MB); `--vfx meteor` limits it to one spell.

Asset rebuilds: `scripts/assets/hand.py` (headless Blender) and
`scripts/assets/pack-textures.sh`.

## Credits

- Hand model: WebXR Input Profiles `generic-hand` (MIT, Copyright 2019 Amazon), from
  `@webxr-input-profiles/assets` 1.0.20 (W3C Immersive Web), smoothed in Blender.
  Notice: `public/assets/hand-right.LICENSE.txt`.
- Building and rock textures: Poly Haven (CC0): clay_plaster, castle_wall_slates,
  clay_roof_tiles_02, brown_planks_03, rock_face, mossy_rock. See
  `public/assets/TEXTURES-CREDITS.txt`.
- Sound effects: 83 recordings, all CC0 1.0, from Freesound contributors and Kenney
  (kenney.nl) audio packs, trimmed, normalised and converted to AAC. Every file is listed
  with its title, author and source page in `public/audio/CREDITS.txt`; the full record
  with measurements is `assets-src/audio/SOURCES.json`.
- Hand tracking: the MediaPipe hand landmark model (`hand_landmarker.task`, Apache 2.0) is
  loaded from Google's MediaPipe model storage.
- Everything else (terrain, grass, flowers, trees, sky, water, staff, rune circles,
  monsters, effects, icons) is generated in code written for this game.
