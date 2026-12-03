/**
 * High-performance 60 fps Volumetric 3D-Shaded Clinical Sign Avatar Engine.
 * Uses Catmull-Rom spline interpolation, perspective z-scaling, non-manual facial markers,
 * anatomical hand polygons, and kinematic motion trails.
 */

import {
  AvatarExpression,
  AvatarKeyframe,
  GlossClip,
  SignFocusAnchor,
  createNeutralPose,
  getGlossClip,
} from './templates';

interface TrailSample {
  x: number;
  y: number;
  hand: 'L' | 'R';
}

export class AvatarEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private isRunning = false;
  private animFrameId: number | null = null;

  // Queue of gloss clips to play
  private queue: GlossClip[] = [];
  private currentClip: GlossClip | null = null;
  private totalClips = 0;
  private currentIndex = -1;
  private clipStartTime = 0;
  private playbackSpeed = 1.0;
  private isPaused = false;

  // Interpolated current frame & motion trail
  private currentPose: AvatarKeyframe;
  private wristTrail: TrailSample[] = [];
  private onGlossProgressCallback?: (gloss: string, index: number, total: number) => void;
  private onSequenceCompleteCallback?: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Failed to acquire 2D canvas context');
    this.ctx = context;
    this.currentPose = createNeutralPose();
  }

  /** Replace active sequence and start playing from the first gloss immediately. */
  public setGlossSequence(glosses: string[]): void {
    this.queue = glosses.map((g) => getGlossClip(g));
    this.totalClips = this.queue.length;
    this.currentIndex = -1;
    this.currentClip = null;
    this.wristTrail = [];
    this.isPaused = false;
    if (this.queue.length > 0) {
      this.playNextClip();
    } else {
      this.currentPose = createNeutralPose();
    }
  }

  public setSpeed(speed: number): void {
    this.playbackSpeed = Math.max(0.25, Math.min(2.5, speed));
  }

  public pause(): void {
    this.isPaused = true;
  }

  public resume(): void {
    this.isPaused = false;
    this.clipStartTime = performance.now();
  }

  public onGlossProgress(cb: (gloss: string, index: number, total: number) => void): void {
    this.onGlossProgressCallback = cb;
  }

  public onSequenceComplete(cb: () => void): void {
    this.onSequenceCompleteCallback = cb;
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.clipStartTime = performance.now();
    this.loop();
  }

  public stop(): void {
    this.isRunning = false;
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  private playNextClip(): void {
    if (this.queue.length > 0) {
      const rawNext = this.queue.shift()!;
      const startPose: AvatarKeyframe = {
        timeOffset: 0.0,
        pose: this.currentPose.pose.map((p) => [...p]),
        leftHand: this.currentPose.leftHand.map((p) => [...p]),
        rightHand: this.currentPose.rightHand.map((p) => [...p]),
      };

      // Co-articulation: start smoothly from current pose; skip return-to-hips on intermediate signs
      let kfs = rawNext.keyframes.slice(1);
      if (this.queue.length > 0 && kfs.length >= 2) {
        const lastActive = kfs[kfs.length - 2];
        kfs = [...kfs.slice(0, -1), { ...lastActive, timeOffset: 1.0 }];
      }

      this.currentClip = {
        ...rawNext,
        durationMs: this.queue.length > 0 ? Math.round(rawNext.durationMs * 0.82) : rawNext.durationMs,
        keyframes: [startPose, ...kfs],
      };
      this.currentIndex += 1;
      this.clipStartTime = performance.now();
      if (this.onGlossProgressCallback) {
        this.onGlossProgressCallback(this.currentClip.gloss, this.currentIndex, this.totalClips);
      }
    } else {
      this.currentClip = null;
      if (this.onSequenceCompleteCallback) {
        this.onSequenceCompleteCallback();
      }
    }
  }

  private loop = (): void => {
    if (!this.isRunning) return;

    const now = performance.now();
    if (!this.isPaused) {
      this.update(now);
      this.render(now);
    }

    this.animFrameId = requestAnimationFrame(this.loop);
  };

  private update(now: number): void {
    if (!this.currentClip) {
      // Smoothly settle toward neutral rest pose and fade trail
      if (this.wristTrail.length > 0) {
        this.wristTrail.shift();
      }
      const rest = createNeutralPose();
      this.currentPose = this.interpolateCatmullRom(
        [{ ...this.currentPose, timeOffset: 0.0 }, { ...rest, timeOffset: 1.0 }],
        0.14
      );
      return;
    }

    const duration = this.currentClip.durationMs / this.playbackSpeed;
    const elapsed = now - this.clipStartTime;
    const t = Math.min(1.0, elapsed / duration);

    this.currentPose = this.interpolateCatmullRom(this.currentClip.keyframes, t);

    // Record wrist motion trail during active mid-clip motion
    if (t > 0.12 && t < 0.88) {
      const rw = this.currentPose.pose[6];
      const lw = this.currentPose.pose[5];
      if (rw) {
        this.wristTrail.push({ x: rw[0], y: rw[1], hand: 'R' });
      }
      if (lw && Math.abs(lw[1] - 0.74) > 0.05) {
        this.wristTrail.push({ x: lw[0], y: lw[1], hand: 'L' });
      }
      if (this.wristTrail.length > 22) {
        this.wristTrail.splice(0, this.wristTrail.length - 22);
      }
    }

    if (t >= 1.0) {
      this.playNextClip();
    }
  }

  /** C1 Catmull-Rom cubic spline interpolation across keyframes. */
  private interpolateCatmullRom(keyframes: AvatarKeyframe[], t: number): AvatarKeyframe {
    if (keyframes.length === 0) return createNeutralPose();
    if (keyframes.length === 1) return keyframes[0];

    let seg = 0;
    for (let i = 0; i < keyframes.length - 1; i++) {
      if (t >= keyframes[i].timeOffset && t <= keyframes[i + 1].timeOffset) {
        seg = i;
        break;
      }
    }

    const k0 = keyframes[Math.max(0, seg - 1)];
    const k1 = keyframes[seg];
    const k2 = keyframes[Math.min(keyframes.length - 1, seg + 1)];
    const k3 = keyframes[Math.min(keyframes.length - 1, seg + 2)];

    const span = k2.timeOffset - k1.timeOffset || 1.0;
    const u = Math.max(0, Math.min(1, (t - k1.timeOffset) / span));
    const u2 = u * u;
    const u3 = u2 * u;

    const cr = (p0: number, p1: number, p2: number, p3: number): number =>
      0.5 *
      (2 * p1 +
        (-p0 + p2) * u +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * u3);

    const interpPts = (pts0: number[][], pts1: number[][], pts2: number[][], pts3: number[][]): number[][] =>
      pts1.map((p1, i) => {
        const p0 = pts0[i] || p1;
        const p2 = pts2[i] || p1;
        const p3 = pts3[i] || p2;
        return [
          cr(p0[0], p1[0], p2[0], p3[0]),
          cr(p0[1], p1[1], p2[1], p3[1]),
          cr(p0[2] ?? 0, p1[2] ?? 0, p2[2] ?? 0, p3[2] ?? 0),
        ];
      });

    return {
      timeOffset: t,
      pose: interpPts(k0.pose, k1.pose, k2.pose, k3.pose),
      leftHand: interpPts(k0.leftHand, k1.leftHand, k2.leftHand, k3.leftHand),
      rightHand: interpPts(k0.rightHand, k1.rightHand, k2.rightHand, k3.rightHand),
    };
  }

  /** Draw tapered rounded anatomical limb capsule between two points. */
  private drawCapsuleLimb(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    r1: number,
    r2: number,
    fill: string | CanvasGradient,
    stroke?: string
  ): void {
    const ctx = this.ctx;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const angle = Math.atan2(dy, dx);
    const nx = -Math.sin(angle);
    const ny = Math.cos(angle);

    ctx.beginPath();
    ctx.moveTo(x1 + nx * r1, y1 + ny * r1);
    ctx.lineTo(x2 + nx * r2, y2 + ny * r2);
    ctx.arc(x2, y2, r2, angle + Math.PI / 2, angle - Math.PI / 2, true);
    ctx.lineTo(x1 - nx * r1, y1 - ny * r1);
    ctx.arc(x1, y1, r1, angle - Math.PI / 2, angle + Math.PI / 2, true);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /** Draw volumetric shaded hand with palm polygon, tapered fingers, and depth scaling. */
  private drawVolumetricHand(
    handPts: number[][],
    toPx: (x: number, y: number) => [number, number],
    accentColor: string,
    skinBase: string,
    skinShadow: string
  ): void {
    if (handPts.length < 21) return;
    const ctx = this.ctx;

    const wristZ = handPts[0][2] ?? 0;
    const scale = Math.max(0.82, Math.min(1.38, 1 - wristZ * 0.65));

    // Soft shadow under hand over torso
    const [wx, wy] = toPx(handPts[0][0], handPts[0][1]);
    const [mx, my] = toPx(handPts[9][0], handPts[9][1]);
    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.32)';
    ctx.beginPath();
    ctx.ellipse((wx + mx) * 0.5 + 4, (wy + my) * 0.5 + 8, 20 * scale, 24 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 1. Filled anatomical palm polygon
    const palmIndices = [0, 1, 2, 5, 9, 13, 17];
    ctx.beginPath();
    palmIndices.forEach((idx, i) => {
      const [px, py] = toPx(handPts[idx][0], handPts[idx][1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();

    const palmGrad = ctx.createLinearGradient(wx, wy, mx, my);
    palmGrad.addColorStop(0, skinShadow);
    palmGrad.addColorStop(1, skinBase);
    ctx.fillStyle = palmGrad;
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 2.0 * scale;
    ctx.stroke();

    // 2. Render 5 articulated fingers (thumb, index, middle, ring, pinky)
    for (let f = 0; f < 5; f++) {
      const fStart = 1 + f * 4;
      const baseWidth = (f === 0 ? 5.2 : f === 4 ? 3.6 : 4.2) * scale;

      for (let j = 0; j < 3; j++) {
        const [p1x, p1y] = toPx(handPts[fStart + j][0], handPts[fStart + j][1]);
        const [p2x, p2y] = toPx(handPts[fStart + j + 1][0], handPts[fStart + j + 1][1]);
        const r1 = baseWidth * (1 - j * 0.14);
        const r2 = baseWidth * (1 - (j + 1) * 0.14);
        this.drawCapsuleLimb(p1x, p1y, p2x, p2y, r1, r2, skinBase, accentColor);
      }

      // Fingertip highlight for crisp finger-counting legibility (W, index point, pinch)
      const [tx, ty] = toPx(handPts[fStart + 3][0], handPts[fStart + 3][1]);
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.arc(tx, ty, 2.3 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle palm line detail
    const [iMcpX, iMcpY] = toPx(handPts[5][0], handPts[5][1]);
    const [pMcpX, pMcpY] = toPx(handPts[17][0], handPts[17][1]);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(iMcpX * 0.7 + wx * 0.3, iMcpY * 0.7 + wy * 0.3);
    ctx.lineTo(pMcpX * 0.75 + wx * 0.25, pMcpY * 0.75 + wy * 0.25);
    ctx.stroke();
  }

  private render(now: number): void {
    const width = this.canvas.width;
    const height = this.canvas.height;
    const ctx = this.ctx;

    // 1. Clinical Studio Backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
    bgGrad.addColorStop(0, '#0B1324');
    bgGrad.addColorStop(0.6, '#0F172A');
    bgGrad.addColorStop(1, '#09101D');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle glowing radial halo behind signer
    const halo = ctx.createRadialGradient(width * 0.5, height * 0.42, 30, width * 0.5, height * 0.44, width * 0.58);
    halo.addColorStop(0, 'rgba(20, 184, 166, 0.22)');
    halo.addColorStop(0.55, 'rgba(14, 116, 144, 0.08)');
    halo.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, width, height);

    // Subtle clinical grid horizon lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    ctx.lineWidth = 1;
    for (let gx = 0; gx <= width; gx += width / 10) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
    }
    for (let gy = 0; gy <= height; gy += height / 8) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
    }

    // Subtle ambient breathing offset
    const breathY = Math.sin(now * 0.0022) * 0.0035;
    const blinkCycle = (now % 3800) / 3800;
    const isBlinking = blinkCycle > 0.96;

    const toPx = (normX: number, normY: number): [number, number] => [normX * width, normY * height];
    const pose = this.currentPose.pose;
    if (pose.length < 10) return;

    const expression: AvatarExpression = this.currentClip?.expression ?? 'warm';
    const focusAnchor: SignFocusAnchor = this.currentClip?.focusAnchor ?? 'none';

    const [noseX, noseY] = toPx(pose[0][0], pose[0][1] + breathY * 0.4);
    const [lsX, lsY] = toPx(pose[1][0], pose[1][1] + breathY);
    const [rsX, rsY] = toPx(pose[2][0], pose[2][1] + breathY);
    const [leX, leY] = toPx(pose[3][0], pose[3][1] + breathY * 0.5);
    const [reX, reY] = toPx(pose[4][0], pose[4][1] + breathY * 0.5);
    const [lwX, lwY] = toPx(pose[5][0], pose[5][1]);
    const [rwX, rwY] = toPx(pose[6][0], pose[6][1]);
    const [lhX, lhY] = toPx(pose[7][0], pose[7][1]);
    const [rhX, rhY] = toPx(pose[8][0], pose[8][1]);
    const [midSX, midSY] = toPx(pose[9][0], pose[9][1] + breathY);

    // 2. Neck & Clinical Coat + Scrubs Torso
    const neckW = width * 0.036;
    ctx.fillStyle = '#E6B89C';
    ctx.beginPath();
    ctx.roundRect(midSX - neckW, noseY + width * 0.04, neckW * 2, midSY - noseY, 12);
    ctx.fill();

    // Chin shadow on neck
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.beginPath();
    ctx.ellipse(midSX, noseY + width * 0.075, neckW * 0.95, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Scrubs inner chest (clinical teal)
    const scrubGrad = ctx.createLinearGradient(midSX, midSY, midSX, lhY);
    scrubGrad.addColorStop(0, '#0F766E');
    scrubGrad.addColorStop(1, '#115E59');
    ctx.fillStyle = scrubGrad;
    ctx.beginPath();
    ctx.moveTo(lsX - 18, lsY);
    ctx.quadraticCurveTo(midSX, midSY - 18, rsX + 18, rsY);
    ctx.lineTo(rhX + 16, rhY);
    ctx.lineTo(lhX - 16, lhY);
    ctx.closePath();
    ctx.fill();

    // White Pharmacist / Clinician Lab Coat Panels over scrubs
    const coatGrad = ctx.createLinearGradient(lsX, lsY, lhX, lhY);
    coatGrad.addColorStop(0, '#F8FAFC');
    coatGrad.addColorStop(1, '#CBD5E1');
    ctx.fillStyle = coatGrad;

    // Left coat panel
    ctx.beginPath();
    ctx.moveTo(lsX - 24, lsY + 4);
    ctx.quadraticCurveTo(lsX + 10, lsY - 12, midSX - neckW * 1.15, midSY - 8);
    ctx.lineTo(midSX - 18, lhY);
    ctx.lineTo(lhX - 22, lhY);
    ctx.quadraticCurveTo(lsX - 26, (lsY + lhY) * 0.5, lsX - 24, lsY + 4);
    ctx.closePath();
    ctx.fill();

    // Right coat panel
    ctx.beginPath();
    ctx.moveTo(rsX + 24, rsY + 4);
    ctx.quadraticCurveTo(rsX - 10, rsY - 12, midSX + neckW * 1.15, midSY - 8);
    ctx.lineTo(midSX + 18, rhY);
    ctx.lineTo(rhX + 22, rhY);
    ctx.quadraticCurveTo(rsX + 26, (rsY + rhY) * 0.5, rsX + 24, rsY + 4);
    ctx.closePath();
    ctx.fill();

    // Subtle stethoscope tube around collar
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(midSX - neckW * 1.45, midSY - 4);
    ctx.quadraticCurveTo(midSX - neckW * 1.6, midSY + 65, midSX - 20, midSY + 85);
    ctx.moveTo(midSX + neckW * 1.45, midSY - 4);
    ctx.quadraticCurveTo(midSX + neckW * 1.6, midSY + 65, midSX + 26, midSY + 78);
    ctx.stroke();

    // Coat badge accent on left chest
    ctx.fillStyle = '#0F766E';
    ctx.beginPath();
    ctx.roundRect(rsX - 42, midSY + 45, 32, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#99F6E4';
    ctx.fillRect(rsX - 36, midSY + 52, 20, 3);

    // 3. Sculpted Head & Non-Manual Facial Markers (NMM)
    const headRx = width * 0.072;
    const headRy = width * 0.086;

    // Ears
    ctx.fillStyle = '#DCA98A';
    ctx.beginPath();
    ctx.ellipse(noseX - headRx * 0.96, noseY + 4, 8, 15, 0, 0, Math.PI * 2);
    ctx.ellipse(noseX + headRx * 0.96, noseY + 4, 8, 15, 0, 0, Math.PI * 2);
    ctx.fill();

    // Face contour with warm radial shading
    const skinGrad = ctx.createRadialGradient(
      noseX - headRx * 0.25,
      noseY - headRy * 0.25,
      headRx * 0.2,
      noseX,
      noseY,
      headRy * 1.1
    );
    skinGrad.addColorStop(0, '#FBE2CE');
    skinGrad.addColorStop(0.75, '#EDC4A6');
    skinGrad.addColorStop(1, '#D6A280');

    ctx.fillStyle = skinGrad;
    ctx.beginPath();
    ctx.ellipse(noseX, noseY, headRx, headRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(20, 184, 166, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Clean modern hairstyle cap
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.ellipse(noseX, noseY - headRy * 0.56, headRx * 1.03, headRy * 0.55, 0, Math.PI, Math.PI * 2);
    ctx.quadraticCurveTo(noseX + headRx * 0.4, noseY - headRy * 0.25, noseX - headRx * 1.01, noseY - headRy * 0.35);
    ctx.closePath();
    ctx.fill();

    // Eyebrows (expressive NMM based on sign emotion)
    const browSlope = expression === 'concerned' ? -5 : expression === 'warm' ? 3 : 0;
    const browY = noseY - headRy * 0.24;
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(noseX - headRx * 0.52, browY - browSlope);
    ctx.quadraticCurveTo(noseX - headRx * 0.34, browY - 5, noseX - headRx * 0.14, browY + browSlope * 0.6);
    ctx.moveTo(noseX + headRx * 0.52, browY - browSlope);
    ctx.quadraticCurveTo(noseX + headRx * 0.34, browY - 5, noseX + headRx * 0.14, browY + browSlope * 0.6);
    ctx.stroke();

    // Eyes with natural blinking
    const eyeY = noseY - headRy * 0.06;
    const eyeOffsetX = headRx * 0.34;
    if (isBlinking) {
      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(noseX - eyeOffsetX - 6, eyeY);
      ctx.lineTo(noseX - eyeOffsetX + 6, eyeY);
      ctx.moveTo(noseX + eyeOffsetX - 6, eyeY);
      ctx.lineTo(noseX + eyeOffsetX + 6, eyeY);
      ctx.stroke();
    } else {
      for (const side of [-1, 1]) {
        const ex = noseX + side * eyeOffsetX;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.ellipse(ex, eyeY, 6.5, 4.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.arc(ex, eyeY, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(ex - 1, eyeY - 1, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Subtle nose & chin contour
    ctx.strokeStyle = 'rgba(161, 108, 78, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(noseX, eyeY + 5);
    ctx.quadraticCurveTo(noseX + 3, noseY + headRy * 0.22, noseX - 1, noseY + headRy * 0.25);
    ctx.stroke();

    // Mouth expression
    const mouthY = noseY + headRy * 0.50;
    ctx.strokeStyle = '#9F5848';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    if (expression === 'concerned') {
      ctx.arc(noseX, mouthY + 5, headRx * 0.24, Math.PI * 1.15, Math.PI * 1.85);
    } else if (expression === 'warm') {
      ctx.arc(noseX, mouthY - 3, headRx * 0.28, 0.2, Math.PI - 0.2);
    } else {
      ctx.moveTo(noseX - headRx * 0.22, mouthY);
      ctx.quadraticCurveTo(noseX, mouthY + 3, noseX + headRx * 0.22, mouthY);
    }
    ctx.stroke();

    // 4. Anatomical Target Zone Halo (helps read forehead / temple / chin / chest signs)
    if (focusAnchor !== 'none') {
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.008);
      let ax = midSX;
      let ay = midSY;
      if (focusAnchor === 'forehead') {
        ax = noseX;
        ay = noseY - headRy * 0.55;
      } else if (focusAnchor === 'temple') {
        ax = noseX + headRx * 1.15;
        ay = noseY - headRy * 0.2;
      } else if (focusAnchor === 'mouth') {
        ax = noseX;
        ay = mouthY + 8;
      } else if (focusAnchor === 'chest') {
        ax = midSX;
        ay = midSY + 65;
      } else if (focusAnchor === 'leftArm') {
        ax = lwX;
        ay = lwY;
      } else if (focusAnchor === 'twoHands') {
        ax = (lwX + rwX) * 0.5;
        ay = (lwY + rwY) * 0.5;
      }

      ctx.strokeStyle = `rgba(45, 212, 191, ${0.22 + pulse * 0.25})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ax, ay, 18 + pulse * 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 5. Kinematic Motion Trail Ribbon behind active hands
    const drawTrail = (hand: 'L' | 'R', color: string) => {
      const pts = this.wristTrail.filter((p) => p.hand === hand);
      if (pts.length < 2) return;
      for (let i = 1; i < pts.length; i++) {
        const alpha = (i / pts.length) * 0.55;
        const [x1, y1] = toPx(pts[i - 1].x, pts[i - 1].y);
        const [x2, y2] = toPx(pts[i].x, pts[i].y);
        ctx.strokeStyle = color.replace('ALPHA', alpha.toFixed(2));
        ctx.lineWidth = 2 + (i / pts.length) * 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    };
    drawTrail('L', 'rgba(56, 189, 248, ALPHA)');
    drawTrail('R', 'rgba(45, 212, 191, ALPHA)');

    // 6. Volumetric Upper Arms (Coat Sleeves) & Forearms
    const armSkin = '#EAC0A2';
    const sleeveFill = '#E2E8F0';
    const sleeveStroke = '#94A3B8';

    // Left Arm (Coat upper arm + forearm)
    this.drawCapsuleLimb(lsX, lsY, leX, leY, 20, 15, sleeveFill, sleeveStroke);
    this.drawCapsuleLimb(leX, leY, lwX, lwY, 13, 9, armSkin, 'rgba(56, 189, 248, 0.45)');

    // Right Arm (Coat upper arm + forearm)
    this.drawCapsuleLimb(rsX, rsY, reX, reY, 20, 15, sleeveFill, sleeveStroke);
    this.drawCapsuleLimb(reX, reY, rwX, rwY, 13, 9, armSkin, 'rgba(45, 212, 191, 0.5)');

    // 7. Depth-Sorted Volumetric Articulated Hands
    const leftZ = pose[5]?.[2] ?? 0;
    const rightZ = pose[6]?.[2] ?? 0;
    if (leftZ >= rightZ) {
      this.drawVolumetricHand(this.currentPose.leftHand, toPx, '#38BDF8', '#F4D1B8', '#D7A584');
      this.drawVolumetricHand(this.currentPose.rightHand, toPx, '#2DD4BF', '#F7D8C1', '#DAA888');
    } else {
      this.drawVolumetricHand(this.currentPose.rightHand, toPx, '#2DD4BF', '#F7D8C1', '#DAA888');
      this.drawVolumetricHand(this.currentPose.leftHand, toPx, '#38BDF8', '#F4D1B8', '#D7A584');
    }
  }
}
