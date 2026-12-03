import React, { useEffect, useRef, useState, useCallback } from 'react';
import { AlertCircle, Eye, EyeOff, Sun, RefreshCw } from 'lucide-react';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { PharmacyHoldGater, StateMachineOutput, RecognitionState } from '../../recognition/PharmacyHoldGater';
import { classifyPharmacySignGesture, KinematicsContext } from '../../recognition/spatialSignClassifier';
import { RawLandmark } from '../../workers/visionWorker';
import type { WorkerOutMessage } from '../../workers/handVisionWorker';

interface PharmacyCameraViewProps {
  onConfirmSign: (gloss: string) => void;
  onStateUpdate: (stateOutput: StateMachineOutput) => void;
  isMirrored?: boolean;
}

function lerpLandmarks(
  current: RawLandmark[] | null,
  target: RawLandmark[] | null,
  alpha: number
): RawLandmark[] | null {
  if (!target) return null;
  if (!current || current.length !== target.length || alpha >= 0.99) return target;
  const inv = 1 - alpha;
  return target.map((p, i) => ({
    x: current[i].x * inv + p.x * alpha,
    y: current[i].y * inv + p.y * alpha,
    z: (current[i].z ?? 0) * inv + (p.z ?? 0) * alpha,
  }));
}

export const PharmacyCameraView: React.FC<PharmacyCameraViewProps> = ({
  onConfirmSign,
  onStateUpdate,
  isMirrored = true,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showLandmarks, setShowLandmarks] = useState<boolean>(true);
  const [isLowLight, setIsLowLight] = useState<boolean>(false);
  const [visionStatus, setVisionStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');

  const [machineState, setMachineState] = useState<StateMachineOutput>({
    state: 'NO_HAND',
    userMessage: 'Show your hand to the camera',
    confirmedGloss: null,
    shouldCommit: false,
    holdProgress: 0,
    confidence: 0,
    topGuesses: [],
  });

  // 900ms inter-sign cooldown gap + 4-of-5 strict hold window stops transition mix-ups and duplicate repeats
  const holdGaterRef = useRef<PharmacyHoldGater>(new PharmacyHoldGater(5, 4, 0.70, 0.45, 900, false, 2200));
  const workerRef = useRef<Worker | null>(null);
  const workerBusyRef = useRef<boolean>(false);
  const fallbackHandRef = useRef<HandLandmarker | null>(null);
  const [liveCandidate, setLiveCandidate] = useState<{ gloss: string; confidence: number } | null>(null);

  // Latest target landmarks + 60fps interpolated landmarks
  const targetHandsRef = useRef<{
    left: RawLandmark[] | null;
    right: RawLandmark[] | null;
    pose: RawLandmark[] | null;
    hasAnyHand: boolean;
  }>({ left: null, right: null, pose: null, hasAnyHand: false });

  const wristHistoryRef = useRef<Array<{ x: number; y: number }>>([]);
  const prevPublishKeyRef = useRef<string>('');
  const prevCandidateKeyRef = useRef<string>('');

  const computeKinematics = useCallback((domWrist: RawLandmark | undefined): KinematicsContext => {
    const history = wristHistoryRef.current;
    if (!domWrist) {
      history.length = 0;
      return { dx: 0, dy: 0, oscillationX: 0, oscillationY: 0, speed: 0 };
    }
    history.push({ x: domWrist.x, y: domWrist.y });
    if (history.length > 6) history.shift();
    if (history.length < 2) {
      return { dx: 0, dy: 0, oscillationX: 0, oscillationY: 0, speed: 0 };
    }
    const first = history[0];
    const last = history[history.length - 1];
    let pathX = 0;
    let pathY = 0;
    for (let i = 1; i < history.length; i++) {
      pathX += Math.abs(history[i].x - history[i - 1].x);
      pathY += Math.abs(history[i].y - history[i - 1].y);
    }
    const dx = last.x - first.x;
    const dy = last.y - first.y;
    return {
      dx,
      dy,
      oscillationX: pathX / history.length,
      oscillationY: pathY / history.length,
      speed: Math.sqrt(dx * dx + dy * dy),
    };
  }, []);

  const handleLandmarksUpdate = useCallback(
    (
      rawLeftHand: RawLandmark[] | null,
      rawRightHand: RawLandmark[] | null,
      rawPose: RawLandmark[] | null,
      hasAnyHand: boolean,
      now: number
    ) => {
      targetHandsRef.current = {
        left: rawLeftHand,
        right: rawRightHand,
        pose: rawPose,
        hasAnyHand,
      };

      const activeWrist =
        rawRightHand && rawLeftHand
          ? rawLeftHand[0].y < rawRightHand[0].y - 0.08
            ? rawLeftHand[0]
            : rawRightHand[0]
          : (rawRightHand ?? rawLeftHand)?.[0];
      const kinematics = computeKinematics(activeWrist);

      let gaterOutput: StateMachineOutput;
      let cand: { gloss: string; confidence: number } | null = null;

      if (hasAnyHand) {
        const recog = classifyPharmacySignGesture(
          rawLeftHand,
          rawRightHand,
          rawPose,
          !isMirrored,
          kinematics
        );
        if (recog.candidateGloss !== 'SEARCHING' && !recog.isResting) {
          cand = { gloss: recog.candidateGloss, confidence: recog.confidence };
        }
        gaterOutput = holdGaterRef.current.update(
          true,
          recog.candidateGloss,
          recog.confidence,
          recog.topCandidates.map((c) => c.gloss),
          now
        );
      } else {
        gaterOutput = holdGaterRef.current.update(false, null, 0, [], now);
      }

      const pctProg = Math.round(gaterOutput.holdProgress * 100);
      const pctConf = Math.round(gaterOutput.confidence * 100);
      const nextKey = `${gaterOutput.state}|${gaterOutput.confirmedGloss ?? ''}|${pctProg}|${pctConf}|${gaterOutput.topGuesses.join(',')}`;
      if (nextKey !== prevPublishKeyRef.current || gaterOutput.shouldCommit) {
        prevPublishKeyRef.current = nextKey;
        setMachineState(gaterOutput);
        onStateUpdate(gaterOutput);
      }

      const candKey = cand ? `${cand.gloss}|${Math.round(cand.confidence * 100)}` : '';
      if (candKey !== prevCandidateKeyRef.current) {
        prevCandidateKeyRef.current = candKey;
        setLiveCandidate(cand);
      }

      if (gaterOutput.shouldCommit && gaterOutput.confirmedGloss) {
        onConfirmSign(gaterOutput.confirmedGloss);
      }
    },
    [computeKinematics, isMirrored, onConfirmSign, onStateUpdate]
  );

  // 1. Initialize Off-Thread MediaPipe Web Worker (with automatic main-thread fallback)
  useEffect(() => {
    let isCancelled = false;

    const wasmUrls = [
      new URL('./wasm', window.location.href).href.replace(/\/$/, ''),
      './wasm',
      '/wasm',
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
    ];
    const handModelUrls = [
      new URL('./models/hand_landmarker.task', window.location.href).href,
      './models/hand_landmarker.task',
      '/models/hand_landmarker.task',
    ];
    const poseModelUrls = [
      new URL('./models/pose_landmarker_lite.task', window.location.href).href,
      './models/pose_landmarker_lite.task',
      '/models/pose_landmarker_lite.task',
    ];

    async function initFallbackMainThread() {
      try {
        let vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
        for (const url of wasmUrls) {
          try {
            vision = await FilesetResolver.forVisionTasks(url);
            if (vision) break;
          } catch {
            // try next
          }
        }
        if (!vision || isCancelled) return;

        for (const p of handModelUrls) {
          for (const delegate of ['CPU', 'GPU'] as const) {
            try {
              const hl = await HandLandmarker.createFromOptions(vision, {
                baseOptions: { modelAssetPath: p, delegate },
                runningMode: 'VIDEO',
                numHands: 2,
                minHandDetectionConfidence: 0.30,
                minHandPresenceConfidence: 0.30,
                minTrackingConfidence: 0.25,
              });
              if (hl && !isCancelled) {
                fallbackHandRef.current = hl;
                setVisionStatus('fallback');
                return;
              }
              hl?.close();
            } catch {
              // try next
            }
          }
        }
      } catch (err) {
        console.warn('Vision fallback notice:', err);
      }
    }

    try {
      const worker = new Worker(new URL('../../workers/handVisionWorker.ts', import.meta.url), {
        type: 'module',
      });

      worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
        if (isCancelled) return;
        const data = event.data;
        if (data.type === 'ready') {
          setVisionStatus('ready');
          workerBusyRef.current = false;
        } else if (data.type === 'error') {
          console.warn('Worker vision error, falling back:', data.message);
          worker.terminate();
          workerRef.current = null;
          void initFallbackMainThread();
        } else if (data.type === 'result') {
          workerBusyRef.current = false;
          handleLandmarksUpdate(
            data.leftHand,
            data.rightHand,
            data.pose,
            data.hasAnyHand,
            performance.now()
          );
        }
      };

      worker.onerror = () => {
        if (isCancelled) return;
        worker.terminate();
        workerRef.current = null;
        void initFallbackMainThread();
      };

      workerRef.current = worker;
      worker.postMessage({
        type: 'init',
        wasmUrls,
        handModelUrls,
        poseModelUrls,
        isMirrored,
      });
    } catch {
      void initFallbackMainThread();
    }

    return () => {
      isCancelled = true;
      workerRef.current?.terminate();
      workerRef.current = null;
      fallbackHandRef.current?.close();
      fallbackHandRef.current = null;
    };
  }, [handleLandmarksUpdate, isMirrored]);

  // 2. Start Native Smooth 30fps Camera Feed (640x480 is optimal for Windows webcam drivers)
  const startCamera = useCallback(async () => {
    try {
      setErrorMessage(null);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, min: 20 },
          facingMode: 'user',
        },
        audio: false,
      });

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play();
          setHasPermission(true);
        };
      }
    } catch (err: unknown) {
      console.error('Camera access error:', err);
      setHasPermission(false);
      setErrorMessage('Camera access was denied or no camera device is available.');
    }
  }, []);

  useEffect(() => {
    startCamera();
    return () => {
      if (videoRef.current && videoRef.current.srcObject) {
        const stream = videoRef.current.srcObject as MediaStream;
        stream.getTracks().forEach((track) => track.stop());
      }
    };
  }, [startCamera]);

  // 3. Smooth 60 FPS Render + Zero-Copy Off-Thread Frame Dispatch
  useEffect(() => {
    let isDisposed = false;
    let rafId: number | null = null;
    let lastVideoTime = -1;
    let lastRenderAt = performance.now();
    let lastBrightnessCheck = 0;
    let lastLowLightVal = false;
    let lastFallbackRun = 0;
    let lastFallbackDetectTime = 0;

    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 16;
    sampleCanvas.height = 16;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

    const renderedHands = {
      left: null as RawLandmark[] | null,
      right: null as RawLandmark[] | null,
    };

    const drawHand = (ctx: CanvasRenderingContext2D, pts: RawLandmark[], color: string, w: number, h: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.fillStyle = color;

      const chains = [
        [0, 1, 2, 3, 4],
        [0, 5, 6, 7, 8],
        [9, 10, 11, 12],
        [13, 14, 15, 16],
        [0, 17, 18, 19, 20],
        [5, 9, 13, 17],
      ];

      chains.forEach((chain) => {
        ctx.beginPath();
        for (let i = 0; i < chain.length; i++) {
          const pt = pts[chain[i]];
          const sx = isMirrored ? (1 - pt.x) * w : pt.x * w;
          const sy = pt.y * h;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      });

      pts.forEach((pt) => {
        const sx = isMirrored ? (1 - pt.x) * w : pt.x * w;
        const sy = pt.y * h;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.5, 0, 2 * Math.PI);
        ctx.fill();
      });
    };

    const loop = () => {
      if (isDisposed) return;

      const now = performance.now();
      const dtMs = Math.max(1, now - lastRenderAt);
      lastRenderAt = now;

      const video = videoRef.current;
      const canvas = canvasRef.current;

      if (video && canvas && video.readyState >= 2) {
        if (video.videoWidth > 0 && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }

        // Low-light sampling every 4s
        if (sampleCtx && now - lastBrightnessCheck > 4000) {
          lastBrightnessCheck = now;
          try {
            sampleCtx.drawImage(video, 0, 0, 16, 16);
            const imgData = sampleCtx.getImageData(0, 0, 16, 16).data;
            let totalLuma = 0;
            for (let i = 0; i < imgData.length; i += 4) {
              totalLuma += 0.299 * imgData[i] + 0.587 * imgData[i + 1] + 0.114 * imgData[i + 2];
            }
            const low = totalLuma / 256 < 40;
            if (low !== lastLowLightVal) {
              lastLowLightVal = low;
              setIsLowLight(low);
            }
          } catch {
            // Ignore
          }
        }

        // Dispatch frame to off-thread Worker whenever idle and video has a new frame
        const worker = workerRef.current;
        if (worker && visionStatus === 'ready' && !workerBusyRef.current && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          workerBusyRef.current = true;
          createImageBitmap(video, {
            resizeWidth: 320,
            resizeHeight: 240,
            resizeQuality: 'low',
          })
            .then((bitmap) => {
              if (isDisposed || !workerRef.current) {
                bitmap.close();
                workerBusyRef.current = false;
                return;
              }
              workerRef.current.postMessage(
                { type: 'frame', bitmap, timestampMs: now, isMirrored },
                [bitmap]
              );
            })
            .catch(() => {
              workerBusyRef.current = false;
            });
        } else if (!worker && fallbackHandRef.current && video.currentTime !== lastVideoTime && now - lastFallbackRun > 55) {
          // Main-thread fallback paced at ~18fps if worker unavailable
          lastVideoTime = video.currentTime;
          lastFallbackRun = now;
          const frameTime = Math.max(Math.round(now), lastFallbackDetectTime + 1);
          lastFallbackDetectTime = frameTime;
          try {
            const res = fallbackHandRef.current.detectForVideo(video, frameTime);
            let rawLeft: RawLandmark[] | null = null;
            let rawRight: RawLandmark[] | null = null;
            const hasAny = !!(res?.landmarks && res.landmarks.length > 0);
            if (hasAny) {
              if (res.landmarks.length >= 2) {
                const h0 = res.landmarks[0];
                const h1 = res.landmarks[1];
                const x0 = isMirrored ? 1 - h0[0].x : h0[0].x;
                const x1 = isMirrored ? 1 - h1[0].x : h1[0].x;
                const l = x0 < x1 ? h0 : h1;
                const r = x0 < x1 ? h1 : h0;
                rawLeft = l.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
                rawRight = r.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
              } else {
                rawRight = res.landmarks[0].map((p) => ({ x: p.x, y: p.y, z: p.z || 0 }));
              }
            }
            handleLandmarksUpdate(rawLeft, rawRight, null, hasAny, now);
          } catch {
            // Drop frame safely
          }
        }

        // Smooth 60 FPS Landmark Overlay Rendering (decoupled from worker speed!)
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          if (showLandmarks && targetHandsRef.current.hasAnyHand) {
            const alpha = Math.min(1, 1 - Math.exp(-dtMs * 0.032));
            renderedHands.right = lerpLandmarks(renderedHands.right, targetHandsRef.current.right, alpha);
            renderedHands.left = lerpLandmarks(renderedHands.left, targetHandsRef.current.left, alpha);

            if (renderedHands.right) drawHand(ctx, renderedHands.right, '#0F766E', w, h);
            if (renderedHands.left) drawHand(ctx, renderedHands.left, '#0EA5E9', w, h);
          } else {
            renderedHands.right = null;
            renderedHands.left = null;
          }
        }
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);

    return () => {
      isDisposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [showLandmarks, isMirrored, visionStatus, handleLandmarksUpdate]);

  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - machineState.holdProgress * circumference;

  const getStateBadgeStyle = (state: RecognitionState) => {
    switch (state) {
      case 'CONFIRMED':
        return 'bg-emerald-600 text-white border-emerald-500 shadow-md';
      case 'UNSURE':
        return 'bg-amber-500 text-white border-amber-400 shadow-sm';
      case 'DETECTING':
        return 'bg-[#0F766E] text-white border-[#0D655E] shadow-sm';
      case 'NO_HAND':
      default:
        return 'bg-slate-900/90 text-slate-200 border-slate-700/50';
    }
  };

  return (
    <div className="flex flex-col w-full h-full">
      <div className="relative w-full aspect-[4/3] max-h-[460px] bg-slate-900 rounded-2xl overflow-hidden border border-[#E2E8F0] shadow-sm flex items-center justify-center">
        {hasPermission === false ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-slate-300 max-w-sm">
            <AlertCircle className="w-12 h-12 text-rose-400 mb-3" />
            <h3 className="text-lg font-bold text-white mb-1">Camera Unavailable</h3>
            <p className="text-sm text-slate-300 mb-4">{errorMessage || 'Please enable camera access in your settings.'}</p>
            <button
              type="button"
              onClick={startCamera}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0F766E] text-white font-semibold text-sm hover:bg-[#0D655E] transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Retry Camera</span>
            </button>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              className={`absolute inset-0 w-full h-full object-cover ${isMirrored ? '-scale-x-100' : ''}`}
            />

            <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover pointer-events-none" />

            <div className="absolute inset-6 pointer-events-none border border-white/20 rounded-xl">
              <div className="absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 border-[#0F766E]" />
              <div className="absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 border-[#0F766E]" />
              <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 border-[#0F766E]" />
              <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 border-[#0F766E]" />
              <div className="absolute bottom-2 inset-x-0 text-center text-[11px] font-medium text-white/70 tracking-wide">
                Keep your hand inside the frame
              </div>
            </div>

            <div className="absolute top-4 inset-x-0 flex justify-center pointer-events-none z-10 px-4">
              <div
                className={`flex items-center gap-3 px-4 py-2 rounded-full border transition-colors duration-150 ${getStateBadgeStyle(
                  machineState.state
                )}`}
              >
                <div className="relative w-8 h-8 flex items-center justify-center">
                  <svg className="w-8 h-8 -rotate-90" viewBox="0 0 36 36">
                    <circle
                      cx="18"
                      cy="18"
                      r={radius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      className="opacity-25"
                    />
                    <circle
                      cx="18"
                      cy="18"
                      r={radius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3.5"
                      strokeDasharray={circumference}
                      strokeDashoffset={strokeDashoffset}
                      strokeLinecap="round"
                      className="transition-[stroke-dashoffset] duration-150 ease-out text-white"
                    />
                  </svg>
                  <span className="absolute text-[10px] font-mono font-bold">
                    {Math.round(machineState.holdProgress * 100)}%
                  </span>
                </div>

                <span className="text-sm font-semibold tracking-wide">
                  {machineState.state === 'DETECTING' && liveCandidate
                    ? `Detecting ${liveCandidate.gloss} — hold steady...`
                    : machineState.state === 'CONFIRMED'
                    ? `${machineState.userMessage} · Ready for next sign...`
                    : machineState.userMessage}
                </span>
              </div>
            </div>

            {isLowLight && (
              <div className="absolute top-16 left-4 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/95 text-white text-xs font-medium shadow">
                <Sun className="w-3.5 h-3.5" />
                <span>Move to brighter light</span>
              </div>
            )}

            <div className="absolute bottom-3 left-3 z-10">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/65 text-white/90 text-[11px] font-medium border border-white/15">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    visionStatus === 'loading' ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'
                  }`}
                />
                <span>
                  {visionStatus === 'loading'
                    ? 'Starting AI...'
                    : visionStatus === 'ready'
                    ? 'AI Ready (Fast Worker)'
                    : 'AI Ready'}
                </span>
              </span>
            </div>

            <div className="absolute bottom-3 right-3 flex items-center gap-2 z-10">
              <button
                type="button"
                onClick={() => setShowLandmarks((prev) => !prev)}
                title={showLandmarks ? 'Hide Landmarks' : 'Show Landmarks'}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-black/70 hover:bg-black/85 text-white text-xs font-medium border border-white/20 transition-colors"
              >
                {showLandmarks ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{showLandmarks ? 'Landmarks On' : 'Landmarks Off'}</span>
              </button>
            </div>
          </>
        )}
      </div>

      <div className="w-full mt-2 px-1">
        <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
          <span className="font-medium">Detection Confidence</span>
          <span className="font-mono font-bold text-[#0F766E]">
            {Math.round(machineState.confidence * 100)}%
          </span>
        </div>
        <div className="w-full h-1.5 bg-[#E2E8F0] rounded-full overflow-hidden">
          <div
            className="h-full bg-[#0F766E] transition-all duration-150 ease-out"
            style={{ width: `${Math.round(machineState.confidence * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
};
