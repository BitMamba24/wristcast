// Webcam + MediaPipe HandLandmarker. Runs detection once per new camera frame, at most about
// 30 times a second, and keeps the latest result. Detection takes several milliseconds on the
// main thread, so running it on every 120 Hz animation frame would halve the frame rate.
// Everything stays on the device: frames never leave the browser.

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { Vec3 } from './gestures';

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
      const onFrame = () => {
        this.fresh = true;
        if (this.running) v.requestVideoFrameCallback!(onFrame);
      };
      v.requestVideoFrameCallback(onFrame);
    }
    onStatus('');
  }

  /** Call once per animation frame. Detects only when the video has a new frame. */
  poll(now: number): boolean {
    if (!this.landmarker || !this.running) return false;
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
    this.lastDetect = now;
    this.frames++;
    if (res.landmarks.length > 0) {
      this.latest = {
        image: res.landmarks[0].map((p) => ({ x: p.x, y: p.y, z: p.z })),
        world: (res.worldLandmarks[0] ?? res.landmarks[0]).map((p) => ({ x: p.x, y: p.y, z: p.z })),
        // MediaPipe labels handedness as if the image were mirrored (selfie view). We feed it
        // the raw webcam frame, so its labels are swapped; store the physical hand.
        handedness: (res.handedness[0]?.[0]?.categoryName ?? 'Left') === 'Left' ? 'Right' : 'Left',
        time: now,
      };
    } else {
      this.latest = null;
    }
    return true;
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.landmarker?.close();
    this.landmarker = null;
  }
}
