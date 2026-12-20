# Wristcast

An open-world wizard game for the browser that you play with your real hands through a
laptop webcam (or with mouse and keys). You walk a drawn, cel-shaded valley of flower
meadows, woods, a river and a lake, with a village, a castle, a windmill and ruins in it,
with twelve spells and one enormous problem: a moss giant that is walking toward you.
Nearly everything in the valley can be broken.

Live: https://game.sulnius.com

Working name; rename freely.

## Play

### With the webcam

- **Hold your hand up**, palm toward the screen. The aim reticle sits just above your palm.
  **Move the hand to aim.** Near a screen edge the view turns that way.
- **Walk with the keyboard** while the hand casts: `W` / `S` or `↑` / `↓` forward and back,
  `A` / `D` or `←` / `→` to turn (so `W` with `D` walks forward while turning right), `Q` /
  `E` to step sideways, `Shift` to sprint (tap it to dash), `Space` to jump (press it again
  in the air for a second jump).
- **Turn** with the mouse too (click the scene to take it, or hold the button and drag), or
  hold your hand in the outer quarter of the webcam picture: the view turns that way and
  that edge of the screen lights up. Two small chevrons mark the zones.
- **Pick a spell** by holding its gesture for about half a second (or press its number):

  | Key | Spell | Select gesture | Cast |
  | --- | --- | --- | --- |
  | 1 | Fireball | 2 fingers | push an open palm toward the screen |
  | 2 | Meteor | horns (index and pinky) | fist to charge, open to release |
  | 3 | Singularity | pinky up | fist to charge, open to release |
  | 4 | Fire Tornado | open hand turned sideways | push an open palm toward the screen |
  | 5 | Rasengan | 2 fingers turned sideways | fist to wind it up, open to throw |
  | 6 | Chidori | 3 fingers turned sideways | push an open palm toward the screen |
  | 7 | Kamehameha | horns turned sideways | press your wrists together, one hand above the other, to gather light; part them to fire |
  | 8 | Spirit Bomb | pinky turned sideways | raise both hands above your head and hold while the light gathers (4 s for the full size); push both hands toward the screen to throw |
  | 9 | Sky Rend | index finger up | swipe across the target with that finger raised or with an open palm, then stop |
  | 0 | Eclipse Gate | three fingers upright | make a fist to charge, then open your hand |
  | F | Sunfall | point at the sun, or hold an open hand facing down | close your fist over the sun to take it, then aim and push an open palm to throw |
  | G | Almighty Push | 2 fingers pointing down | make a fist and hold it to rise over the valley, open your hand to let the push go |

  Holding a fist never switches spells, so a long charge is safe.

- **Take the sun.** Point at the actual sun until Sunfall is selected, then close your fist.
  The disc leaves the sky and settles over your palm. Aim at the valley and push an open palm
  forward. If you hold it, the valley stays dark. The throw restores daylight after impact.
- **Staff or hands, never both.** Spells 1 to 4, 9 and 0 are cast with the staff: it floats where
  your hand is and your hand itself is not drawn. Spells 5 to 8, Sunfall and Almighty Push are cast with bare hands:
  the staff sinks out of view and your own hands are drawn instead, copied from the 21
  tracked points of each (pointing, pinching, a roll of the wrist all show), where they are
  in the picture and nearer or further by their size, each on a robed arm that runs down to
  a shoulder below the view. The Rasengan floats above your palm. Kamehameha and Spirit Bomb need both hands in the picture; with
  only one in view the game says so. Hands held side by side also charge the Kamehameha, as
  an easier fallback. The hand you aim with stays the one that was in view first.
- **Spirit Bomb lifts you.** While the light gathers you rise off the ground, to about 16 m
  over three and a half seconds, and hang there with a slight bob; the keys turn you but do
  not walk you. The view tips down so you see the ground, where a gold circle of runes
  draws itself over the place the sphere will land (16 to 24 m in radius, wider with more
  charge). Throw it and it falls into the circle: a dome of light races out, a ball of fire
  and a column of smoke go up, rock is thrown out, and a ring of ground burns for about ten
  seconds on charred earth whose rim glows as it cools. Everything inside the circle is hit, at least 30% of the full damage at its edge.
  You stay up to watch, then float down in a second and a half and can walk again. There
  is no fall and no damage from it. The same happens with the mouse.
- **Spirit Bomb with the webcam.** The sphere hangs centred over the point between your two
  palms and follows both hands; the reticle sits between them too. If the tracker loses one
  hand for a moment the sphere stays where it was. With your hands at the very top of the
  picture the sphere is kept in view, so it sits between your arms instead of above your palms. Push both hands toward the screen to
  throw it (they have to grow about a fifth bigger in the picture within a third of a
  second, both of them, after at least 0.8 s of gathering). Lowering your hands does not
  throw it: kept low for about a second, or with a hand out of view for more than half a
  second, the light scatters.
- The tracker looks for a second hand only while Kamehameha or Spirit Bomb is picked:
  looking for two costs about twice as much per camera frame (about 17 ms against 9 ms on
  an M5 Pro), so the other spells keep the faster one-hand tracking. While a bare-hand
  spell is picked every camera frame is tracked and the camera is asked for 60 a second
  (most laptop cameras stay at 30).

### With mouse and keys

- **Click the scene** to take the mouse (pointer lock). Move the mouse to look; spells go
  to the crosshair. `Esc` frees the mouse. Where a browser refuses pointer lock the mouse
  still looks, without the lock.
- Press **F** for Sunfall. Follow the hint to find the sun, click it to pull it down, then aim
  at a building or the giant and click again to throw. Switching spells while holding it releases
  the sun back into the sky.
- Press **G** for Almighty Push. Hold the button and you rise; let go once the charge is past
  a third and the push leaves in every direction. Letting go earlier sets you down again.
- **Click** casts Fireball, Fire Tornado, Chidori and Sky Rend. **Hold and let go** charges and
  releases Meteor, Singularity, Rasengan, Kamehameha, Spirit Bomb, Eclipse Gate and Almighty Push.
- With spells 5 to 8, Sunfall and Almighty Push the staff is put away and one or two hands appear, posed for the
  spell: an open palm under the orb, wrists together for the Kamehameha, both arms raised
  under the star (the view tips up to show it), and a thrust forward on the cast.
- **Mouse or `←` / `→` to turn.** `W` / `S` or `↑` / `↓` walk forward and back; `A` / `D`
  turn like the arrows, at about 120 degrees a second, easing in and out, a little faster
  at a sprint; `Q` / `E` step sideways. Before the mouse is taken, holding the button and
  dragging turns the view as well.
- `Shift` sprints and a tap of it dashes about six metres the way you are moving (it is ready
  again in 1.2 seconds). `Space` jumps, and once more in the air. `1`–`9`, `0`, `F` and `G`
  pick a spell, `R` puts the valley back as it was, `M` mutes, `H` hides the webcam preview,
  `?` shows the controls.

Area spells show a ring on the ground where they will land. At zero health you fall and
wake up at the start.

**The screen is kept clear.** Top left: twelve painted spell medallions with their keys (a ring
sweeps round one while its gesture is held, and a dark wipe drains off it while the spell
rests), the spell's name, a slim health bar and the count of giants felled. A hit on the
giant throws up its damage as a number, and a small pip by the reticle shows when the dash
is ready. Top centre: the giant's
health as one thin line. Top right: `?` (the controls) and a gear (quality, sound, volume,
webcam preview). The webcam picture is small, bottom right, and only there in webcam play.
The controls are spelled out on the start card the first time you visit.

**Quality** (in the gear): High, Medium or Low. On the first visit the game starts on High
and steps down if the first seconds run below 50 fps; the choice is remembered. Low drops
the ink outlines round the world's shapes, the sun shafts and most of the grass. Add `?dof`
to the URL for an optional depth-of-field effect and `?nolock` to never ask for pointer lock.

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

- **The valley**: 640 m square. A river runs through it into a lake; hills and woods rise
  on both sides, ringed by three ranks of far hills and mountains. Paths link the starting
  village to a castle
  with a keep, a windmill, a lakeside hamlet, stone circles, a camp and ruins. Round oaks,
  pines, pink blossom trees, birches, bushes and mossy boulders; flowers in drifts of blue,
  pink, white and yellow.
- **The village** sits under a 26 m cliff with four great faces carved into it. Cream plaster
  houses packed along the lanes, with red, terracotta and moss-green roofs; flat roofs carry
  water tanks on legs. There are two round houses, a stone tower, a two-storey octagonal
  council hall against the cliff, and a great wooden gate on the east road. Everything but
  the cliff and its faces breaks.
- **The look**: sunlight falls in flat bands, solid things have an ink line round them, the
  sky is a strong blue with drawn cumulus, and nothing is allowed to burn out to white.
- **Breaking things**: about 1,600 building blocks and 1,650 trees and bushes. Buildings
  come apart block by block; trees come down as logs and leafy lumps. Blasts, the
  singularity, the tornado, the beam, the orb and the lightning strike all do it, and so
  does the giant, which smashes through whatever stands between it and you. `R` puts it
  all back.
- **The giant**: one monster at a time, a plated stone colossus about eleven metres tall (the
  Moss Colossus), modelled and animated in code: slab shoulders and fists, a horned head, moss,
  trees and a ruined arch on its back, runes and eyes that glow hotter as its health falls. It
  hauls itself out of the ground about a hundred metres away and walks straight at you at
  1.5 m/s, well under a third of your walking pace, so it takes over a minute to arrive: you
  always see it coming. Every footfall is heard, kicks up a ring of dust and shakes the view
  more the nearer it is. Small hits rock it; a heavy one (a meteor, a star, the Chidori) makes
  it stagger and shoves it back, fire burns its moss off, and cracks spread and pieces drop at
  three quarters, half and a quarter of its health. Only Almighty Push throws it: it flies,
  lands on its back and has to push itself up. When it reaches you it raises both arms, a disc
  on the ground fills to show where the blow will land, and it slams, which takes almost half
  your health. When it dies it locks with its arms flung wide, light fills the cracks, and it
  bursts into physics rubble. After a few seconds another rises far away.
- **Spells**: Fireball leaves a corkscrew wake, bursts in a ball of light and sets the grass on
  fire. Meteor writes four rune circles in the sky, one over the other, with a thread of light down
  through them. A rock with a cracked basalt shell drops through them, trailing fire. Hot fissures
  spread across the ground under the blast. The sound stops dead for an instant before the blast and
  is muffled for a few seconds after it. Singularity opens a black hole with a violet disc leaned
  toward you and a band of runes round it. Two violet jets pulse from its poles as it drags in
  rubble and walls. The light goes out as it closes, then it bursts in a ring. Fire Tornado opens
  with three circles in the air. A lightning stroke passes through them as a grey funnel drops from
  the cloud overhead. Ribbons of wind skim the field and climb its sides. The funnel draws fire up
  into itself after about two seconds. It wanders after the giant, burning the grass and lifting
  whatever is loose. Rasengan is wind wound into a ball above the palm. Its spiral wake follows it
  through the target before it bursts into a gale. Chidori wraps the hand in lightning, then throws
  you forward along the aim and draws a hooked lightning cut across the point of contact. Kamehameha
  gathers light between two hands and fires a thick beam for about two seconds. Bright arcs travel
  down the beam as it follows the reticle and scorches a line across the ground. Spirit Bomb draws
  motes of light from the whole valley into a huge sphere overhead for four seconds and throws it
  for a blast that covers the rune circle. It then rests for 14 seconds (the spell bar counts down).
- **Sky Rend** follows the direction of your hand. Swipe the reticle across the wall and stop.
  A gold line marks the stroke as you draw. The rift opens in the same direction, and both sides of
  the wall fall away from the cut. A mouse click uses the original diagonal.
- **Eclipse Gate** darkens the sky over the target. A golden corona turns above the valley
  while debris rises. When the gate shuts, the debris falls and a shockwave crosses the ground.
- **Sunfall** puts the daylight in your hand. The cast throws a blazing projectile that detonates
  on contact, fractures buildings and burns the ground. A pressure wave expands around the impact.
- **Almighty Push** takes the whole valley at once. Hold it and you rise 38 metres while the
  colour and the sound drain out of the world and a ring on the ground shows the reach. Let go:
  one still breath, a white flash, and a wave of force leaves in every direction. It crosses 60
  to 120 metres in about two seconds. Buildings come off the ground block by block, trees go
  down pointing away from you, the giant is thrown back, and the grass is scoured to bare
  earth with the wreckage piled at the rim. You float down unhurt. It rests for 28 seconds.
  While you are up, the camera leaves your eyes and hangs a few metres behind and above you, so
  you watch yourself: a figure in a black cloak with red clouds, arms thrown wide over the
  village. The staff, the hands and the reticle go away until you land, or until you pick
  another spell in the air.
- **Big hits** stop the world for a few hundredths of a second. A burst of colored ink marks the
  impact while the valley stays visible around it. A charge draws speed lines, a flame round the
  staff or the hands, and dust and stones up off the ground. A release punches the view in.
- **Grass** remembers what happened to it: it burns, the embers cool, and it grows back by
  itself in about a minute and a half.

## Develop

```sh
npm install
npm run dev        # http://localhost:5173/
npm test           # unit tests
npm run lint       # Biome (biome.json), also run by CI before every deploy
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
| `src/game/world/grassState.ts` | the burnt / lush / heat map the shaders sample |
| `src/game/environment.ts` | sky, sun, chunked terrain with three levels of detail, camera-following grass and flowers, water |
| `src/game/scenery.ts` | trees, bushes, boulders and the rings of far hills |
| `src/game/toon.ts` | the drawn look: banded light, ink outlines, charge auras |
| `src/game/shards.ts`, `pool.ts` | what trees break into: pooled, sleeping physics pieces |
| `src/game/anim.ts`, `juice.ts`, `arm.ts` | cast and charge curves, springs, the two-bone arm (pure); hit-stop, impact frames, zoom punch (pure); the first-person arm |
| `src/hudState.ts`, `src/ui/` | the thin HUD's state (pure); the spell bar, painted icons, damage numbers and health bars |
| `src/game/player.ts`, `movement.ts`, `moveKeys.ts`, `viewMotion.ts` | Rapier kinematic character controller, health, respawn; dash, double jump, coyote time and jump buffer (pure); key taps and holds (pure); head bob, lean, speed widening and shake (pure) |
| `src/game/spells/push.ts`, `pushWave.ts`, `pushWreck.ts`, `pushScar.ts` | Almighty Push: what the player sees, the numbers of the wave (pure), the pooled flying wreckage, the bare-earth scar |
| `src/game/spells/aftermath.ts`, `shockpass.ts` | shock rings, embers, dust skirts and scorch decals after a blast; the pressure wave that bends the picture |
| `src/game/sun.ts`, `shade.ts`, `world/shadeMap.ts` | where the sun stands; the baked shade of hills and woods on the ground |
| `src/game/aim.ts` | aim ray, mouse look, edge turning, hand-to-reticle mapping (pure) |
| `src/game/volume.ts`, `fires.ts`, `lights.ts` | solid fire and smoke puffs, grass flames, the pooled fire light |
| `src/game/reaction.ts`, `post.ts` | shake falloff and screen moods (pure), the post-processing chain |
| `src/game/bolts.ts` | lightning: jagged, branching camera-facing ribbons |
| `src/game/handPoses.ts`, `hand3d.ts` | poses of the bare hands for mouse play (pure), the rigged hand models (one per hand) |
| `src/dev/` | hidden developer mode: override logic (pure, tested), the IndexedDB store, the panel |
| `src/game/staff.ts`, `runes.ts` | the staff and the procedural rune shaders |
| `src/game/caster.ts`, `castView.ts` | the cloaked caster seen during Almighty Push (shapes and cloth drawn in code), and the camera behind it (pure) |
| `src/game/monsterAI.ts`, `monsters.ts`, `giantBody.ts`, `giantMotion.ts`, `giantTell.ts` | the giant: its state machine (pure), one-at-a-time spawning and reactions; its plated body and shader; walk, stagger, throw and get-up curves (pure); the slam warning on the ground |
| `src/game/debris.ts` | pooled physics rubble |
| `src/game/audio.ts`, `audioMix.ts` | sample-based sound: layering, HRTF panning, reverb, limiter; the mix numbers (pure) |
| `src/game/destructibles.ts`, `hull.ts`, `village.ts` | breakable buildings made of convex blocks (an untouched building is one merged mesh); the village, castle, windmill, bridge and fences |
| `src/game/carvings.ts` | the four faces carved into the cliff behind the village (scenery, merged into three draws); the cliff itself is in `world/heightmap.ts` |
| `scripts/review.mjs`, `record.mjs` | review screenshots and short recordings of single assets and spells |

To add a spell: write a module that implements `Spell`, add it in `spells/index.ts`, give
it a gesture, a key and a place in `SPELL_ORDER` in `select.ts`, an icon in `main.ts` (and a painted one in `public/assets/icons/`, named in `PAINTED` in
`src/ui/icons.ts`) and an orb style in `staff.ts`.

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
heat channel of the grass map), the wake of the Rasengan, the star's tail and the dark
matter round the singularity.

The whole screen answers a spell (`reaction.ts`, pure math with tests): camera shake falls
off with distance, and each big spell asks for a mood that eases in and out and blends with
the others: a warm pink sky while a meteor is called, a dark drained sky under a
singularity, a storm sky and wind haze for the tornado, hot gold for the Kamehameha, a
dark sky lit cold white under the Spirit Bomb. The mood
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
rendering. Particles, puffs, rubble, meteors, black holes, tornadoes and lights
are pooled; no light is ever added at run time. The Low and Medium tiers spawn fewer puffs
(45% and 75%) and Low uses one noise octave inside each.

### Tests

- `npm test`: gesture classifier and recognizer, filters, hand rig, quality tiers, aim-ray
  math (checked against three.js unprojection), gesture and
  key to spell selection, the giant's slow chase (speed, stagger, slam, where it rises),
  the grass state map (burning and natural regrowth), the heightmap and the physics heightfield,
  shake falloff, mood blending and easing, the new spells' keys, sideways gestures, dash
  planning, beam distance, star size, lightning paths, two-hand detection, the Spirit Bomb's point between the hands, its two-hand push and its
  release rules, the caster's rise and descent (and that it ends without a fall), the blast's
  reach, the bare-hand
  poses, and developer
  mode's storage and override logic (with a store that fails, too).
- `npm run e2e` (`scripts/e2e.mjs [url] [--headed] [--expect-build <sha>]`): plays with real
  key presses, mouse moves and clicks: look, walk, sprint, jump, collide with a building,
  aim left and right and cast each spell (checking its solid fire or ice, its screen mood
  and that nothing errors), wreck buildings, watch the giant rise and measure its
  pace, make it flinch, kill it and see the next one rise, get slammed, die, respawn, reset; then drives the gesture pipeline with synthetic hands (one and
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

- 23 original accents (spells, the Almighty Push, the dash and the second jump) are synthesized by `scripts/assets/spell-accents.py`. Each plays through the same mix as its spell.
- Spell icons (`public/assets/icons/`) and the link preview picture (`public/og.jpg`): painted
  for this game with Google's Nano Banana 3 image model in Google AI Studio, from our own
  descriptions of each spell. No other art went in. See `public/assets/icons/CREDITS.txt`.

- Hand model: WebXR Input Profiles `generic-hand` (MIT, Copyright 2019 Amazon), from
  `@webxr-input-profiles/assets` 1.0.20 (W3C Immersive Web), smoothed in Blender.
  Notice: `public/assets/hand-right.LICENSE.txt`.
- Building and rock textures: Poly Haven (CC0): clay_plaster, castle_wall_slates,
  clay_roof_tiles_02, brown_planks_03, rock_face, mossy_rock. See
  `public/assets/TEXTURES-CREDITS.txt`.
- Sound effects for Rasengan, Chidori, Kamehameha and Spirit Bomb (7 files cut from
  4 recordings): generated with ElevenLabs by the game owner. They are the owner's, not
  CC0. `scripts/assets/owner-sounds.py` cuts and levels them; they are listed at the end of
  `public/audio/CREDITS.txt`.
- Sound effects for Fireball, Meteor, Singularity and Fire Tornado: 20 recordings from the
  Sonniss #GameAudioGDC bundles, laid over sound made in code. Their licence
  (https://sonniss.com/gdc-bundle-license/) lets anyone use them in a game, free, and
  does not let anyone pass them on as files, so **they are not in this repository and must
  never be committed**. `node scripts/assets/sonniss.mjs` gets them again from Sonniss's
  own mirror (about 305 MB down, 2 MB kept in `public/audio/sn_*.m4a`); the deploy
  workflow runs it and refuses to publish without them. Without them the game still plays,
  with plainer sound for those four spells. `node scripts/sound.mjs <url>` records what each
  spell sounds like and prints its loudness.
- Other sound effects: 63 recordings, all CC0 1.0, from Freesound contributors and Kenney
  (kenney.nl) audio packs, trimmed, normalised and converted to AAC. Every file is listed
  with its title, author and source page in `public/audio/CREDITS.txt`; the full record
  with measurements is `assets-src/audio/SOURCES.json`.
- Hand tracking: the MediaPipe hand landmark model (`hand_landmarker.task`, Apache 2.0) is
  loaded from Google's MediaPipe model storage.
- Everything else (terrain, grass, flowers, trees, sky, water, staff, rune circles,
  monsters, effects) is generated in code written for this game. The spells are
  original designs.
