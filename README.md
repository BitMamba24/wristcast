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

## Credits

All art, models and sounds are generated in code. The hand landmark model
(`hand_landmarker.task`, Apache 2.0) is loaded from Google's MediaPipe model storage.
