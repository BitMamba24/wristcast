// The stroke follows the visible reticle in mirrored screen coordinates. Distances below
// are measured in units of half the viewport's shorter side, so a diagonal stays a diagonal.
import { Vector2 } from 'three';

export interface SkyRendStroke {
  start: Vector2;
  end: Vector2;
}

type DrawingPose = 'open' | 'point';
interface Sample {
  point: Vector2;
  time: number;
  palm: number;
}

const START_WINDOW = 135;
export const SWIPE_GAP_MS = 180;
const SETTLE_MS = 115;

export class SkyRendSwipe {
  private history: Sample[] = [];
  private pose: DrawingPose | null = null;
  private aspect = 1;
  private lastTime = -Infinity;
  private active: { stroke: SkyRendStroke; first: Sample; moving: Sample; length: number } | null = null;

  get preview() {
    return this.active?.stroke ?? null;
  }

  reset() {
    this.active = null;
    this.history.length = 0;
    this.lastTime = -Infinity;
    this.pose = null;
  }

  expire(now: number) {
    if (this.pose && now - this.lastTime > SWIPE_GAP_MS) this.reset();
  }

  private distance(a: Vector2, b: Vector2) {
    return Math.hypot((b.x - a.x) * this.aspect, b.y - a.y) / Math.min(1, this.aspect);
  }

  /** Feed actual tracking samples. A paused or missing camera cannot complete a slash. */
  update(pose: DrawingPose, point: Vector2, palm: number, time: number, aspect: number): SkyRendStroke | null {
    if (time === this.lastTime) return null;
    this.expire(time);
    if (this.pose !== pose || time < this.lastTime || Math.abs(aspect - this.aspect) > 0.001) this.reset();
    this.pose = pose;
    this.aspect = aspect;
    this.lastTime = time;
    const sample = { point: point.clone(), time, palm };
    if (!this.active) {
      this.history.push(sample);
      while (this.history.length > 1 && time - this.history[0].time > START_WINDOW) this.history.shift();
      const first = this.history[0];
      const distance = this.distance(first.point, point);
      if (distance >= 0.085 && distance >= (time - first.time) * 0.00085) {
        this.active = { first, moving: sample, length: distance, stroke: { start: first.point, end: sample.point } };
        this.history.length = 0;
      }
      return null;
    }

    const a = this.active;
    a.length += this.distance(a.stroke.end, point);
    a.stroke.end = sample.point;
    if (this.distance(a.moving.point, point) > 0.032) a.moving = sample;
    if (time - a.first.time > 1600 || palm > a.first.palm * 1.48 || palm < a.first.palm / 1.48) {
      this.reset();
      return null;
    }
    if (time - a.moving.time < SETTLE_MS) return null;

    const chord = this.distance(a.first.point, point);
    const straight = chord >= a.length * 0.68;
    const fast = chord >= (a.moving.time - a.first.time) * 0.00060;
    const result = chord >= 0.24 && straight && fast ? a.stroke : null;
    this.reset();
    return result;
  }
}
