# Wristcast

A small wizard game you play with your real hand through a laptop webcam. Your hand
shows up in first person over a low-poly meadow village, and you cut, burn and freeze
the buildings.

Working name; rename freely.

## Play

- **Hold your hand up** (palm toward the screen) to get ready.
- **Cleave**: point to draw the blade, pinch and drag to mark a cut, let go to slice.
- **Fireball**: push an open palm toward the screen.
- **Frost**: make a fist to charge, open the hand to release. Frozen pieces shatter on the next hit.
- **Pick a spell**: hold up 1 (point), 2 or 3 fingers for about half a second, or press 1, 2, 3.
- Keys: `R` rebuild the village, `A`/`D` turn, `M` sound, `H` hide the webcam preview.
- **Quality** (button, top right): High, Medium or Low. On the first visit the game starts on
  High and steps down if the first seconds run below 50 fps; the choice is remembered.
  Add `?dof` to the URL for an optional depth-of-field effect.
- No webcam? Mouse mode: drag to cut, click to throw fire, hold and release for frost.

The camera picture never leaves the browser. Hand tracking runs locally with MediaPipe.

## Develop

```sh
npm install
npm run dev        # http://localhost:5173/wristcast/
npm test           # gesture classifier, filters
npm run build      # typecheck + production build
npm run e2e        # headless Chromium smoke run (builds must exist: npm run build first)
```

Stack: Vite, TypeScript, Three.js, Rapier (physics), MediaPipe Tasks Vision HandLandmarker.
Every building is a set of convex blocks; a cut splits each convex hull by a plane, so
slicing never needs general mesh booleans.

Rendering: HDR composer (MSAA) -> half-resolution GTAO (High) -> bloom (threshold near 1,
so only spell effects, the sun and lit windows bloom) -> ACES tone mapping -> warm grade,
vignette and impact chromatic aberration (`src/game/post.ts`). Buildings use one shared
shader with per-face planar UVs baked in "rest space", so textures stay put on cut and
falling pieces (`src/game/materials.ts`). The hand is a skinned mesh posed from the 21
MediaPipe landmarks by a small forward-kinematics solver (`src/game/handRig.ts`, unit-tested).
Physics runs at 60 Hz and is interpolated for rendering, so 120 Hz displays stay smooth.

Other scripts: `node scripts/shots.mjs <url> --out dir --headed [--dpr 2] [--quality high]
[--only meadow,hand,vfx,fps]` takes the review screenshots and measures fps.
Asset rebuilds: `scripts/assets/hand.py` (headless Blender) and `scripts/assets/pack-textures.sh`.

## Credits

- Hand model: WebXR Input Profiles `generic-hand` (MIT, Copyright 2019 Amazon), from
  `@webxr-input-profiles/assets` 1.0.20 (W3C Immersive Web), smoothed in Blender.
  Notice: `public/assets/hand-right.LICENSE.txt`.
- Building and rock textures: Poly Haven (CC0): clay_plaster, castle_wall_slates,
  clay_roof_tiles_02, brown_planks_03, rock_face, mossy_rock. See `public/assets/TEXTURES-CREDITS.txt`.
- Hand tracking: the MediaPipe hand landmark model (`hand_landmarker.task`, Apache 2.0) is
  loaded from Google's MediaPipe model storage.
- Everything else (terrain, grass, flowers, trees, sky, water, effects, sounds) is generated in code.
