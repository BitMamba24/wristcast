# Wristcast

An open-world wizard game for the browser that you play with your real hand through a
laptop webcam (or with mouse and keys). You carry a staff across a valley of meadows,
forests, a river and a lake, ruins and camps, and cast eleven spells at monsters, at the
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
  | 8 | Vortex Orb | 2 fingers turned sideways | fist to wind it up, open to throw |
  | 9 | Storm Edge | 3 fingers turned sideways | push an open palm toward the screen |
  | 0 | Sunlance | horns turned sideways | hold both hands together to gather light; part them to fire |
  | - | Gathering Star | pinky turned sideways | raise both hands above your head and hold for 4 s; lower them to throw |

  The second row uses the same finger shapes as the first, with the hand turned on its
  side (fingers pointing left or right instead of up). These four are cast with bare
  hands: the staff sinks out of view and your hands come up instead. Sunlance and Gathering
  Star need both hands in the picture; with only one in view the game says so. The hand
  you aim with stays the one that was in view first. The tracker looks for a second hand only
  while Sunlance or Gathering Star is picked: looking for two costs about twice as much per
  camera frame (about 17 ms against 9 ms on an M5 Pro), so the other spells keep the faster
  one-hand tracking.

  Holding a fist never switches spells, so a long charge is safe.

### With mouse and keys

- **Click the scene** to take the mouse (pointer lock). Move the mouse to look; spells go
  to the crosshair. `Esc` frees the mouse. Where a browser refuses pointer lock the mouse
  still looks, without the lock.
- **Click** casts Fireball, Fire Tornado and Storm Edge. **Hold and let go** charges and
  releases Frost, Meteor, Singularity, Growth, Vortex Orb, Sunlance and Gathering Star. With **Cleave**, hold the button and drag: the
  view stays still while you draw the cut.
- With Vortex Orb, Storm Edge, Sunlance or Gathering Star picked, the staff is put away
  and one or two hands appear, posed for the spell: they cup, raise and thrust as you
  charge and cast.
- `W A S D` / arrows walk, `Shift` sprints, `Space` jumps, `Q` / `E` turn, `1`-`9`, `0` and `-` pick a
  spell, `R` puts the valley back as it was, `M` mutes, `H` hides the webcam preview.

Area spells show a ring on the ground where they will land. The top left shows health and
the kill count. At zero health you fall and wake up at the start.

**Quality** (button, top right): High, Medium or Low. On the first visit the game starts on
High and steps down if the first seconds run below 50 fps; the choice is remembered.
**Sound** has a mute button and a volume slider next to it. Add `?dof` to the URL for an
optional depth-of-field effect and `?nolock` to never ask for pointer lock.

The camera picture never leaves the browser. Hand tracking runs locally with MediaPipe.

### Developer mode

Press the backquote key (`` ` ``), or add `?dev=1` to the URL. It is not shown anywhere in
the normal interface. A panel opens on the right and the mouse is freed for it:

- **Your own sounds.** Each spell lists its sound slots (charge, cast, impact, as the spell
  has them). Drop an audio file on a slot or use "Choose file" (mp3, wav, m4a or ogg, up to
  8 MB). The file replaces everything that slot plays by default. "Play" previews the slot,
  the slider sets its volume (0 to 200%), "Reset" puts the default back.
- **Your own names.** A text field per spell changes the name on the spell bar and in the
  hints (up to 24 characters). Clear the field or press "Reset" for the default.
- "Reset all" puts everything back. `Esc` or backquote closes the panel.

Files and names are kept in this browser only (IndexedDB), are never uploaded and are not
in the repository. Where the browser refuses storage (some private windows) the panel says
so and the changes last until the page is closed.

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
  monsters in the circle. Vortex Orb is wind wound into a ball in the hand: thrown, it
  drills through monsters and bursts into a gale. Storm Edge wraps the staff in lightning,
  then throws you forward along the aim and discharges into the first monster in the way,
  with arcs jumping to its neighbours. Sunlance gathers light and fires a thick beam for
  about two seconds that follows the reticle, scorches a line across the ground and drives
  monsters back. Gathering Star draws motes of light from the whole valley into a sphere
  over four seconds and throws it for the biggest blast in the game; it then rests for
  14 seconds (the spell bar counts down).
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
| `src/game/bolts.ts` | lightning: jagged, branching camera-facing ribbons |
| `src/game/handPoses.ts`, `hand3d.ts` | poses of the bare hands for mouse play (pure), the rigged hand models (one per hand) |
| `src/dev/` | hidden developer mode: override logic (pure, tested), the IndexedDB store, the panel |
| `src/game/staff.ts`, `runes.ts` | the staff and the procedural rune shaders |
| `src/game/monsterAI.ts`, `monsters.ts` | the state machine (pure) and the bodies, animation, camps, waves |
| `src/game/debris.ts` | pooled physics rubble |
| `src/game/audio.ts` | sample-based sound: layering, HRTF panning, reverb, limiter |
| `src/game/destructibles.ts`, `hull.ts`, `village.ts` | breakable buildings made of convex blocks |

To add a spell: write a module that implements `Spell`, add it in `spells/index.ts`, give
it a gesture, a key and a place in `SPELL_ORDER` in `select.ts`, an icon in `main.ts` and an orb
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
the ground through one pooled point light next to the blast flash (`lights.ts`); a second
cost about 5% of the High frame rate and was dropped.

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
  shake falloff, mood blending and easing, the new spells' keys, sideways gestures, dash
  planning, beam distance, star size, lightning paths, two-hand detection, the bare-hand
  poses, and developer
  mode's storage and override logic (with a store that fails, too).
- `npm run e2e` (`scripts/e2e.mjs [url] [--headed] [--expect-build <sha>]`): plays with real
  key presses, mouse moves and clicks: look, walk, sprint, jump, collide with a building,
  aim left and right and cast each spell (checking its solid fire or ice, its screen mood
  and that nothing errors), wreck buildings, kill each monster type, get
  hurt, die, respawn, reset; then drives the gesture pipeline with synthetic hands (one and
  two), loads a test wav into a developer-mode slot and checks it plays and survives a
  reload, checks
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
- Sound effects for Vortex Orb, Storm Edge, Sunlance and Gathering Star (7 files cut from
  4 recordings): generated with ElevenLabs by the game owner. They are the owner's, not
  CC0. `scripts/assets/owner-sounds.py` cuts and levels them; they are listed at the end of
  `public/audio/CREDITS.txt`.
- Other sound effects: 83 recordings, all CC0 1.0, from Freesound contributors and Kenney
  (kenney.nl) audio packs, trimmed, normalised and converted to AAC. Every file is listed
  with its title, author and source page in `public/audio/CREDITS.txt`; the full record
  with measurements is `assets-src/audio/SOURCES.json`.
- Hand tracking: the MediaPipe hand landmark model (`hand_landmarker.task`, Apache 2.0) is
  loaded from Google's MediaPipe model storage.
- Everything else (terrain, grass, flowers, trees, sky, water, staff, rune circles,
  monsters, effects, icons) is generated in code written for this game. The spells are
  original designs.
