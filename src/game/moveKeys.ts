// The movement keys as the game reads them. The page (main.ts) owns the keyboard and
// writes plain flags here: `forward`, `right`, `turn`, `sprint`, `jump`. Two things a
// plain flag cannot say are worked out from the moments those flags change: that the
// sprint key was tapped (a dash), and whether the jump key is still down (a short press
// is a short hop). Pure: the clock is passed in, so the tests can drive it.

import { TapDetector } from './movement';
import type { MoveInput } from './player';

/** Keys that move the player: one of these pressed while Shift is down does not spoil a dash tap. */
export const MOVE_CODES: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight']);

export class MoveKeys implements MoveInput {
  forward = 0;
  right = 0;
  turn = 0;
  /** The sprint key was tapped since the game last looked: dash. The game clears it each frame. */
  dash = false;
  /** The jump key is still down. */
  jumpHeld = false;
  private pressed = false;
  private shift = false;
  private tap = new TapDetector();

  /** `now`: seconds, from any clock. The times of the key edges are used, so a tap shorter than a frame still counts. */
  constructor(private now: () => number = () => performance.now() / 1000) {}

  get sprint() {
    return this.shift;
  }
  set sprint(on: boolean) {
    if (on === this.shift) return;
    this.shift = on;
    if (this.tap.set(on, this.now())) this.dash = true;
  }

  get jump() {
    return this.pressed;
  }
  /** Set on the key going down; the game clears it once it has been read. */
  set jump(on: boolean) {
    this.pressed = on;
    if (on) this.jumpHeld = true;
  }

  /** A key went down (its `code`): anything but a movement key, while Shift is held, means this press of Shift is a chord (Shift with "?" or a digit), not a tap. */
  keyDown(code: string) {
    if (!MOVE_CODES.has(code)) this.tap.cancel();
  }

  /** A key came up. */
  keyUp(code: string) {
    if (code === 'Space') this.jumpHeld = false;
  }

  /** The window lost focus: nothing is held any more, and the press of Shift under way is not a tap. */
  blur() {
    this.jumpHeld = false;
    this.tap.cancel();
  }
}
