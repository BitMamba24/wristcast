// The view from outside during Almighty Push. The camera keeps the angles the player is
// looking with; it only slides back along that line of sight, away from the caster's chest.
// So the figure stays in the middle of the picture by construction, its back to the camera,
// and turning the view swings the camera round it. Pure, so it can be tested.

import type * as THREE from 'three';

export const CAST_VIEW = {
  /** Metres from the chest to the camera with the view all the way out. */
  boom: 4.2,
  /** Height of the chest above the feet (m): what the camera looks through. */
  chest: 1.15,
  /** The camera stays this far over the ground under it (m). */
  clearance: 0.8,
  /** How fast the view eases out and back (1/s). */
  ease: 2.4,
  /** The figure is drawn once the camera is this far from its chest (m)... */
  showFrom: 2.6,
  /** ...and above this the first-person staff and hands are put away. */
  hideHeld: 0.12,
};

const ease = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * (3 - 2 * c);
};

/**
 * Moves `cam` (the first-person eye, already placed) toward the boom position behind `chest`.
 * `pitch`, `yaw`: the camera's angles (rotation order YXZ). `k`: 0 first person, 1 all the
 * way out. `ground`: height of the ground under the camera. Returns `cam`.
 */
export function boomCamera(cam: THREE.Vector3, chest: THREE.Vector3, pitch: number, yaw: number, k: number, ground: number) {
  const e = ease(k);
  if (e <= 0) return cam;
  const cp = Math.cos(pitch);
  // The line of sight at these angles, and the point that far back along it from the chest.
  const dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
  const L = CAST_VIEW.boom;
  const bx = chest.x - dx * L, by = chest.y - dy * L, bz = chest.z - dz * L;
  cam.x += (bx - cam.x) * e;
  cam.y += (by - cam.y) * e;
  cam.z += (bz - cam.z) * e;
  cam.y = Math.max(cam.y, ground + CAST_VIEW.clearance);
  return cam;
}
