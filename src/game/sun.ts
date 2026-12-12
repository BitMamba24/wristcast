// Where the sun stands. Its own small module, so the fog shader can know it without
// importing the scenery.

import * as THREE from 'three';

/**
 * Unit vector toward the sun: in the west, about 35 degrees up, a little behind the start
 * view. Low enough that trees and houses throw long shadows across the meadow, high enough
 * that flat ground stays in full light and the disc clears the mountains.
 */
export const SUN_DIR = new THREE.Vector3(-0.8, 0.58, 0.14).normalize();
