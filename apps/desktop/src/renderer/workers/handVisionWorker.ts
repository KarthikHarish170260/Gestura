/**
 * Off-Thread MediaPipe Hand + Periodic Pose Vision Worker.
 * Runs WASM inference off the main UI/video thread so <video> and 60fps UI transitions never stutter.
 */

import { FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';

export interface WorkerInitMessage {
  type: 'init';
  wasmUrls: string[];
  handModelUrls: string[];
  poseModelUrls: string[];
  isMirrored: boolean;
}

export interface WorkerFrameMessage {
  type: 'frame';
  bitmap: ImageBitmap;
  timestampMs: number;
  isMirrored: boolean;
}

export type WorkerInMessage = WorkerInitMessage | WorkerFrameMessage;

export interface SimpleLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface WorkerReadyMessage {
  type: 'ready';
  delegate: string;
}

export interface WorkerErrorMessage {
  type: 'error';
  message: string;
}

export interface WorkerResultMessage {
  type: 'result';
  leftHand: SimpleLandmark[] | null;
  rightHand: SimpleLandmark[] | null;
  pose: SimpleLandmark[] | null;
  hasAnyHand: boolean;
  inferMs: number;
}

export type WorkerOutMessage = WorkerReadyMessage | WorkerErrorMessage | WorkerResultMessage;

let handLandmarker: HandLandmarker | null = null;
let poseLandmarker: PoseLandmarker | null = null;
let offscreenCanvas: OffscreenCanvas | null = null;
let lastDetectTime = 0;
let lastPoseTime = 0;
let cachedPose: SimpleLandmark[] | null = null;

async function initModels(msg: WorkerInitMessage): Promise<void> {
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      offscreenCanvas = new OffscreenCanvas(320, 240);
    }

    let vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
    for (const url of msg.wasmUrls) {
      try {
        // Pass isModule=true (2nd arg) so Tasks Vision loads vision_wasm_module_internal.js for ES Module Workers
        const resolver = FilesetResolver.forVisionTasks as unknown as (
          basePath: string,
          isModule?: boolean
        ) => Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>>;
        vision = await resolver(url, true);
        if (vision) break;
      } catch {
        // try next url
      }
    }

    if (!vision) {
      throw new Error('Unable to load MediaPipe WASM in worker');
    }

    const errors: string[] = [];
    // Inside dedicated Worker with OffscreenCanvas, GPU avoids ReadPixels stalls; CPU is fallback
    let activeDelegate = 'GPU';
    for (const p of msg.handModelUrls) {
      for (const delegate of ['GPU', 'CPU'] as const) {
        try {
          handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: p, delegate },
            canvas: delegate === 'GPU' ? (offscreenCanvas ?? undefined) : undefined,
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.30,
            minHandPresenceConfidence: 0.30,
            minTrackingConfidence: 0.25,
          });
          if (handLandmarker) {
            activeDelegate = delegate;
            break;
          }
        } catch (e: unknown) {
          errors.push(`${p} [${delegate}]: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (handLandmarker) break;
    }

    if (!handLandmarker) {
      throw new Error(`HandLandmarker failed to initialize in worker: ${errors.join(' | ')}`);
    }

    self.postMessage({ type: 'ready', delegate: activeDelegate } satisfies WorkerReadyMessage);

    // Load PoseLandmarker lazily in background for live face/shoulder anchors (2s interval)
    for (const p of msg.poseModelUrls) {
      for (const delegate of ['GPU', 'CPU'] as const) {
        try {
          poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: p, delegate },
            canvas: delegate === 'GPU' ? (offscreenCanvas ?? undefined) : undefined,
            runningMode: 'VIDEO',
            minPoseDetectionConfidence: 0.35,
            minPosePresenceConfidence: 0.35,
            minTrackingConfidence: 0.30,
          });
          if (poseLandmarker) break;
        } catch {
          // try next
        }
      }
      if (poseLandmarker) break;
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: 'error', message } satisfies WorkerErrorMessage);
  }
}

function processFrame(msg: WorkerFrameMessage): void {
  const { bitmap, timestampMs, isMirrored } = msg;
  const t0 = performance.now();

  try {
    if (!handLandmarker) {
      self.postMessage({
        type: 'result',
        leftHand: null,
        rightHand: null,
        pose: cachedPose,
        hasAnyHand: false,
        inferMs: 0,
      } satisfies WorkerResultMessage);
      return;
    }

    const frameTime = Math.max(Math.round(timestampMs), lastDetectTime + 1);
    lastDetectTime = frameTime;

    let rawLeftHand: SimpleLandmark[] | null = null;
    let rawRightHand: SimpleLandmark[] | null = null;
    let hasAnyHand = false;

    const handRes = handLandmarker.detectForVideo(bitmap, frameTime);
    if (handRes && handRes.landmarks && handRes.landmarks.length > 0) {
      hasAnyHand = true;
      if (handRes.landmarks.length >= 2) {
        const h0 = handRes.landmarks[0];
        const h1 = handRes.landmarks[1];
        const x0 = isMirrored ? 1 - h0[0].x : h0[0].x;
        const x1 = isMirrored ? 1 - h1[0].x : h1[0].x;
        const leftLm = x0 < x1 ? h0 : h1;
        const rightLm = x0 < x1 ? h1 : h0;
        rawLeftHand = leftLm.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
        rawRightHand = rightLm.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
      } else {
        rawRightHand = handRes.landmarks[0].map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
      }
    }

    // Update seated head/shoulder anchors every 2 seconds off-thread
    if (poseLandmarker && (!cachedPose || t0 - lastPoseTime > 2000)) {
      lastPoseTime = t0;
      try {
        const poseRes = poseLandmarker.detectForVideo(bitmap, frameTime);
        if (poseRes && poseRes.landmarks && poseRes.landmarks.length > 0) {
          cachedPose = poseRes.landmarks[0].map((p) => ({
            x: p.x,
            y: p.y,
            z: p.z || 0,
            visibility: p.visibility ?? 1.0,
          }));
        }
      } catch {
        // Keep previous cachedPose
      }
    }

    const inferMs = Math.round(performance.now() - t0);
    self.postMessage({
      type: 'result',
      leftHand: rawLeftHand,
      rightHand: rawRightHand,
      pose: cachedPose,
      hasAnyHand,
      inferMs,
    } satisfies WorkerResultMessage);
  } finally {
    bitmap.close();
  }
}

self.addEventListener('message', (e: MessageEvent<WorkerInMessage>) => {
  const data = e.data;
  if (data.type === 'init') {
    void initModels(data);
  } else if (data.type === 'frame') {
    processFrame(data);
  }
});
