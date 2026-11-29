// Webcam + MediaPipe HandLandmarker. Runs detection once per new camera frame, at most about
// 30 times a second, and keeps the latest result. Detection takes several milliseconds on the
// main thread, so running it on every 120 Hz animation frame would halve the frame rate.
// Everything stays on the device: frames never leave the browser.

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { primaryHand, type Vec3 } from './gestures';

export const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export interface HandFrame {
  /** Normalized image landmarks (x right, y down, 0..1), NOT mirrored. */
  image: Vec3[];
  /** World landmarks in metres, hand-centred. */
  world: Vec3[];
  /** Physical hand ('Right' or 'Left'), already corrected for MediaPipe's mirror assumption. */
  handedness: string;
  time: number;
  /** Image and world landmarks of a second hand in view, if any (two-hand spells). */
  second?: Vec3[];
  secondWorld?: Vec3[];
}

export class HandTracker {
  video: HTMLVideoElement;
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  /** Set by requestVideoFrameCallback when the camera has delivered a new picture. */
  private fresh = true;
  private hasFrameCallback = false;
  private lastRun = -Infinity;
  /** Shortest time between two detections (ms). */
  minInterval = 30;
  /** Every camera frame is tracked, and the camera is asked for 60 a second (bare-hand spells). */
  fast = false;
  /** When the camera took the picture now being shown (ms, page clock), if the browser says. */
  private captured = 0;
  /** Smoothed milliseconds from the camera taking a picture to its landmarks being ready. */
  lagMs = 0;
  /** Camera frames a second, measured. */
  cameraFps = 0;
  private lastFrameAt = 0;
  latest: HandFrame | null = null;
  /** Time of the last processed frame (with or without a hand). */
  lastDetect = 0;
  detectMs = 0;
  frames = 0;
  delegate: 'GPU' | 'CPU' = 'GPU';
  running = false;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  async start(onStatus: (s: string) => void) {
    onStatus('Asking for the camera...');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: 'user' },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();

    onStatus('Loading the hand tracker...');
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const make = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO',
        // One hand, until a two-hand spell is picked (setHands). Measured on an M5 Pro:
        // looking for two hands costs about 17 ms a camera frame against 9 ms for one, even
        // with a single hand in view, because the palm detector then runs on every frame.
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      this.landmarker = await make('GPU');
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU delegate failed, falling back to CPU', e);
      this.landmarker = await make('CPU');
      this.delegate = 'CPU';
    }
    this.running = true;
    // A live stream's currentTime moves all the time, so it cannot tell a new frame from an
    // old one. requestVideoFrameCallback can.
    type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    const v = this.video as FrameVideo;
    if (typeof v.requestVideoFrameCallback === 'function') {
      this.hasFrameCallback = true;
      const onFrame = (now?: number, meta?: { captureTime?: number; presentationTime?: number }) => {
        this.fresh = true;
        this.captured = meta?.captureTime ?? meta?.presentationTime ?? now ?? performance.now();
        const at = now ?? performance.now();
        if (this.lastFrameAt && at > this.lastFrameAt) this.cameraFps = this.cameraFps * 0.9 + (1000 / (at - this.lastFrameAt)) * 0.1;
        this.lastFrameAt = at;
        if (this.running) v.requestVideoFrameCallback!(onFrame as () => void);
      };
      v.requestVideoFrameCallback(onFrame as () => void);
    }
    onStatus('');
  }

  /** Call once per animation frame. Detects only when the video has a new frame. */
  poll(now: number): boolean {
    if (!this.landmarker || !this.running || this.reconfiguring) return false;
    if (this.video.readyState < 2) return false;
    const vt = this.video.currentTime;
    if (vt === this.lastVideoTime) return false;
    if (this.hasFrameCallback && !this.fresh) return false;
    if (now - this.lastRun < this.minInterval) return false;
    this.lastRun = now;
    this.fresh = false;
    this.lastVideoTime = vt;
    const t0 = performance.now();
    const res = this.landmarker.detectForVideo(this.video, now);
    this.detectMs = this.detectMs * 0.9 + (performance.now() - t0) * 0.1;
    if (this.captured > 0) {
      const lag = performance.now() - this.captured;
      if (lag >= 0 && lag < 500) this.lagMs = this.lagMs ? this.lagMs * 0.9 + lag * 0.1 : lag;
    }
    this.lastDetect = now;
    this.frames++;
    if (res.landmarks.length > 0) {
      // With two hands in view MediaPipe's order can swap from frame to frame: keep casting
      // with the hand whose wrist is nearest to the last casting wrist.
      const k = primaryHand(res.landmarks.map((l) => l[0]), this.latest?.image[0] ?? null);
      const other = res.landmarks.length > 1 ? res.landmarks[1 - k] : null;
      this.latest = {
        image: res.landmarks[k].map((p) => ({ x: p.x, y: p.y, z: p.z })),
        world: (res.worldLandmarks[k] ?? res.landmarks[k]).map((p) => ({ x: p.x, y: p.y, z: p.z })),
        // MediaPipe labels handedness as if the image were mirrored (selfie view). We feed it
        // the raw webcam frame, so its labels are swapped; store the physical hand.
        handedness: (res.handedness[k]?.[0]?.categoryName ?? 'Left') === 'Left' ? 'Right' : 'Left',
        time: now,
        second: other ? other.map((p) => ({ x: p.x, y: p.y, z: p.z })) : undefined,
        secondWorld: other ? (res.worldLandmarks[1 - k] ?? other).map((p) => ({ x: p.x, y: p.y, z: p.z })) : undefined,
      };
    } else {
      this.latest = null;
    }
    return true;
  }

  /** How many hands are being looked for (1 or 2). */
  hands = 1;
  private reconfiguring = false;
  /** What the model is set to (it starts on one hand). */
  private applied = 1;
  /**
   * Looks for one hand or two. Two only while a two-hand spell is selected: it nearly
   * doubles the cost of every camera frame. Detection pauses while the model is reset.
   */
  async setHands(n: 1 | 2) {
    if (n === this.applied && n === this.hands) return;
    this.hands = n;
    if (!this.landmarker || this.reconfiguring) return;
    this.applied = n;
    this.reconfiguring = true;
    try {
      await this.landmarker.setOptions({ numHands: n });
    } catch {
      /* keeps the old setting: one-hand play still works */
    } finally {
      this.reconfiguring = false;
    }
  }

  /**
   * Low-lag mode for the bare-hand spells: no spacing between detections, and the camera is
   * asked for 60 frames a second (it gives what it can; most laptop cameras stay at 30).
   */
  setFast(on: boolean) {
    if (on === this.fast) return;
    this.fast = on;
    this.minInterval = on ? 10 : 30;
    const track = this.stream?.getVideoTracks()[0];
    // (The size is asked for again: a new constraint set replaces the old one, and the hand's
    // place on screen assumes the picture keeps its shape.)
    void track?.applyConstraints({ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: on ? 60 : 30 } }).catch(() => undefined);
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.landmarker?.close();
    this.landmarker = null;
  }
}
