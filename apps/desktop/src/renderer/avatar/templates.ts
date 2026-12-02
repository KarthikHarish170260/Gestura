/**
 * Skeletal joint templates for the Volumetric Clinical Avatar Player.
 * Coordinates are normalized in [0, 1] relative to viewport, with z depth in [-0.35, 0.15].
 */

export interface AvatarKeyframe {
  timeOffset: number; // 0.0 to 1.0
  pose: number[][]; // 12 joints [x, y, z]
  leftHand: number[][]; // 21 joints [x, y, z]
  rightHand: number[][]; // 21 joints [x, y, z]
}

export type AvatarExpression = 'warm' | 'concerned' | 'neutral';
export type SignFocusAnchor = 'temple' | 'forehead' | 'mouth' | 'chest' | 'leftArm' | 'twoHands' | 'none';

export interface GlossClip {
  gloss: string;
  durationMs: number;
  keyframes: AvatarKeyframe[];
  expression?: AvatarExpression;
  focusAnchor?: SignFocusAnchor;
}

type FingerFlags = [boolean, boolean, boolean, boolean, boolean]; // [thumb, index, middle, ring, pinky]

/** Build 21-joint hand landmarks anchored at wrist (wx, wy, wz) with per-finger extension and hand tilt. */
function makeHand(
  wristX: number,
  wristY: number,
  fingers: FingerFlags = [true, true, true, true, true],
  tiltRad = 0,
  mirrorX = 1,
  wristZ = 0.0
): number[][] {
  const hand: number[][] = [[wristX, wristY, wristZ]];
  const baseAngles = [-0.52, -0.20, 0.0, 0.20, 0.40];
  const depthScale = 1 - wristZ * 0.35;

  for (let f = 0; f < 5; f++) {
    const extended = fingers[f];
    const angle = baseAngles[f] * mirrorX + tiltRad;
    const stepLen = (extended ? (f === 0 ? 0.016 : 0.020) : 0.0055) * depthScale;
    for (let j = 1; j <= 4; j++) {
      const curlBend = !extended && j >= 2 ? 0.0085 * (j - 1) * depthScale : 0;
      const dist = j * stepLen;
      const px = wristX + Math.sin(angle) * dist;
      const py = wristY - Math.cos(angle) * dist + curlBend;
      hand.push([
        Math.max(0.02, Math.min(0.98, px)),
        Math.max(0.02, Math.min(0.98, py)),
        wristZ - (extended ? 0.01 * j : -0.008 * j),
      ]);
    }
  }
  return hand;
}

// Generate base neutral rest pose
export function createNeutralPose(): AvatarKeyframe {
  const pose: number[][] = [
    [0.5, 0.22, 0.0], // 0: Nose / Head center
    [0.35, 0.37, 0.0], // 1: Left Shoulder
    [0.65, 0.37, 0.0], // 2: Right Shoulder
    [0.30, 0.56, 0.0], // 3: Left Elbow
    [0.70, 0.56, 0.0], // 4: Right Elbow
    [0.35, 0.74, -0.02], // 5: Left Wrist
    [0.65, 0.74, -0.02], // 6: Right Wrist
    [0.41, 0.88, 0.0], // 7: Left Hip
    [0.59, 0.88, 0.0], // 8: Right Hip
    [0.5, 0.37, 0.0], // 9: Mid-Shoulder
    [0.46, 0.2, 0.0], // 10: Left Ear
    [0.54, 0.2, 0.0], // 11: Right Ear
  ];

  return {
    timeOffset: 0.0,
    pose,
    leftHand: makeHand(0.35, 0.74, [true, true, true, true, true], 0, 1, -0.02),
    rightHand: makeHand(0.65, 0.74, [true, true, true, true, true], 0, -1, -0.02),
  };
}

interface ArmTarget {
  leftWrist?: [number, number, number?];
  leftElbow?: [number, number, number?];
  leftFingers?: FingerFlags;
  leftTilt?: number;
  rightWrist?: [number, number, number?];
  rightElbow?: [number, number, number?];
  rightFingers?: FingerFlags;
  rightTilt?: number;
}

function buildKeyframe(rest: AvatarKeyframe, timeOffset: number, target: ArmTarget): AvatarKeyframe {
  const pose = rest.pose.map((p, idx) => {
    if (idx === 3 && target.leftElbow) {
      return [target.leftElbow[0], target.leftElbow[1], target.leftElbow[2] ?? -0.03];
    }
    if (idx === 4 && target.rightElbow) {
      return [target.rightElbow[0], target.rightElbow[1], target.rightElbow[2] ?? -0.03];
    }
    if (idx === 5 && target.leftWrist) {
      return [target.leftWrist[0], target.leftWrist[1], target.leftWrist[2] ?? -0.08];
    }
    if (idx === 6 && target.rightWrist) {
      return [target.rightWrist[0], target.rightWrist[1], target.rightWrist[2] ?? -0.08];
    }
    return p;
  });

  const lw = target.leftWrist ?? [rest.pose[5][0], rest.pose[5][1], rest.pose[5][2]];
  const rw = target.rightWrist ?? [rest.pose[6][0], rest.pose[6][1], rest.pose[6][2]];

  return {
    timeOffset,
    pose,
    leftHand: target.leftWrist
      ? makeHand(
          lw[0],
          lw[1],
          target.leftFingers ?? [true, true, true, true, true],
          target.leftTilt ?? 0,
          1,
          lw[2] ?? -0.08
        )
      : rest.leftHand,
    rightHand: target.rightWrist
      ? makeHand(
          rw[0],
          rw[1],
          target.rightFingers ?? [true, true, true, true, true],
          target.rightTilt ?? 0,
          -1,
          rw[2] ?? -0.08
        )
      : rest.rightHand,
  };
}

// Dynamic procedural generator for pharmacy & core vocabulary signs
export function getGlossClip(gloss: string): GlossClip {
  const upper = gloss.toUpperCase();
  const rest = createNeutralPose();
  const keyframes: AvatarKeyframe[] = [{ ...rest, timeOffset: 0.0 }];
  let durationMs = 1250;
  let expression: AvatarExpression = 'neutral';
  let focusAnchor: SignFocusAnchor = 'none';

  switch (upper) {
    case 'HELLO': {
      expression = 'warm';
      focusAnchor = 'temple';
      keyframes.push(
        buildKeyframe(rest, 0.25, {
          rightElbow: [0.75, 0.45, -0.05],
          rightWrist: [0.64, 0.25, -0.14],
          rightTilt: 0.12,
        }),
        buildKeyframe(rest, 0.50, {
          rightElbow: [0.78, 0.43, -0.06],
          rightWrist: [0.72, 0.22, -0.16],
          rightTilt: 0.48,
        }),
        buildKeyframe(rest, 0.75, {
          rightElbow: [0.75, 0.45, -0.05],
          rightWrist: [0.64, 0.25, -0.14],
          rightTilt: 0.12,
        })
      );
      break;
    }

    case 'THANK-YOU': {
      expression = 'warm';
      focusAnchor = 'mouth';
      keyframes.push(
        buildKeyframe(rest, 0.30, {
          rightElbow: [0.68, 0.49, -0.08],
          rightWrist: [0.51, 0.29, -0.14],
          rightTilt: -0.25,
        }),
        buildKeyframe(rest, 0.68, {
          rightElbow: [0.67, 0.53, -0.14],
          rightWrist: [0.54, 0.42, -0.28],
          rightTilt: 0.42,
        })
      );
      break;
    }

    case 'YES': {
      expression = 'warm';
      const fist: FingerFlags = [false, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          rightElbow: [0.70, 0.51, -0.06],
          rightWrist: [0.62, 0.40, -0.16],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.44, {
          rightElbow: [0.70, 0.54, -0.08],
          rightWrist: [0.62, 0.48, -0.20],
          rightFingers: fist,
          rightTilt: 0.38,
        }),
        buildKeyframe(rest, 0.64, {
          rightElbow: [0.70, 0.51, -0.06],
          rightWrist: [0.62, 0.40, -0.16],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.82, {
          rightElbow: [0.70, 0.54, -0.08],
          rightWrist: [0.62, 0.48, -0.20],
          rightFingers: fist,
          rightTilt: 0.38,
        })
      );
      break;
    }

    case 'NO': {
      expression = 'concerned';
      const openPinch: FingerFlags = [true, true, true, false, false];
      const closedPinch: FingerFlags = [false, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          rightElbow: [0.69, 0.50, -0.06],
          rightWrist: [0.59, 0.38, -0.18],
          rightFingers: openPinch,
        }),
        buildKeyframe(rest, 0.44, {
          rightElbow: [0.69, 0.52, -0.07],
          rightWrist: [0.59, 0.41, -0.20],
          rightFingers: closedPinch,
        }),
        buildKeyframe(rest, 0.64, {
          rightElbow: [0.69, 0.50, -0.06],
          rightWrist: [0.59, 0.38, -0.18],
          rightFingers: openPinch,
        }),
        buildKeyframe(rest, 0.82, {
          rightElbow: [0.69, 0.52, -0.07],
          rightWrist: [0.59, 0.41, -0.20],
          rightFingers: closedPinch,
        })
      );
      break;
    }

    case 'HELP': {
      expression = 'warm';
      focusAnchor = 'twoHands';
      const thumbUp: FingerFlags = [true, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.32, {
          leftElbow: [0.33, 0.57, -0.06],
          leftWrist: [0.46, 0.54, -0.16],
          leftTilt: 1.35,
          rightElbow: [0.68, 0.56, -0.07],
          rightWrist: [0.52, 0.50, -0.18],
          rightFingers: thumbUp,
        }),
        buildKeyframe(rest, 0.74, {
          leftElbow: [0.33, 0.48, -0.08],
          leftWrist: [0.46, 0.41, -0.22],
          leftTilt: 1.35,
          rightElbow: [0.68, 0.47, -0.09],
          rightWrist: [0.52, 0.37, -0.24],
          rightFingers: thumbUp,
        })
      );
      break;
    }

    case 'PAIN': {
      expression = 'concerned';
      focusAnchor = 'chest';
      const idxOnly: FingerFlags = [false, true, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          leftElbow: [0.31, 0.55, -0.05],
          leftWrist: [0.40, 0.51, -0.16],
          leftFingers: idxOnly,
          leftTilt: 1.32,
          rightElbow: [0.69, 0.55, -0.05],
          rightWrist: [0.60, 0.51, -0.16],
          rightFingers: idxOnly,
          rightTilt: -1.32,
        }),
        buildKeyframe(rest, 0.44, {
          leftElbow: [0.32, 0.55, -0.06],
          leftWrist: [0.46, 0.51, -0.18],
          leftFingers: idxOnly,
          leftTilt: 1.32,
          rightElbow: [0.68, 0.55, -0.06],
          rightWrist: [0.54, 0.51, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.32,
        }),
        buildKeyframe(rest, 0.64, {
          leftElbow: [0.31, 0.55, -0.05],
          leftWrist: [0.40, 0.51, -0.16],
          leftFingers: idxOnly,
          leftTilt: 1.32,
          rightElbow: [0.69, 0.55, -0.05],
          rightWrist: [0.60, 0.51, -0.16],
          rightFingers: idxOnly,
          rightTilt: -1.32,
        }),
        buildKeyframe(rest, 0.82, {
          leftElbow: [0.32, 0.55, -0.06],
          leftWrist: [0.46, 0.51, -0.18],
          leftFingers: idxOnly,
          leftTilt: 1.32,
          rightElbow: [0.68, 0.55, -0.06],
          rightWrist: [0.54, 0.51, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.32,
        })
      );
      break;
    }

    case 'HEADACHE': {
      expression = 'concerned';
      focusAnchor = 'temple';
      const idxOnly: FingerFlags = [false, true, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          rightElbow: [0.74, 0.44, -0.05],
          rightWrist: [0.61, 0.23, -0.12],
          rightFingers: idxOnly,
          rightTilt: -0.45,
        }),
        buildKeyframe(rest, 0.44, {
          rightElbow: [0.73, 0.43, -0.06],
          rightWrist: [0.56, 0.20, -0.14],
          rightFingers: idxOnly,
          rightTilt: -0.60,
        }),
        buildKeyframe(rest, 0.64, {
          rightElbow: [0.74, 0.44, -0.05],
          rightWrist: [0.61, 0.23, -0.12],
          rightFingers: idxOnly,
          rightTilt: -0.45,
        }),
        buildKeyframe(rest, 0.82, {
          rightElbow: [0.73, 0.43, -0.06],
          rightWrist: [0.56, 0.20, -0.14],
          rightFingers: idxOnly,
          rightTilt: -0.60,
        })
      );
      break;
    }

    case 'FEVER': {
      expression = 'concerned';
      focusAnchor = 'forehead';
      keyframes.push(
        buildKeyframe(rest, 0.30, {
          rightElbow: [0.71, 0.42, -0.06],
          rightWrist: [0.55, 0.20, -0.15],
          rightTilt: -1.15,
        }),
        buildKeyframe(rest, 0.72, {
          rightElbow: [0.71, 0.41, -0.07],
          rightWrist: [0.52, 0.19, -0.16],
          rightTilt: -1.25,
        })
      );
      break;
    }

    case 'COUGH': {
      expression = 'concerned';
      focusAnchor = 'mouth';
      const fist: FingerFlags = [false, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          rightElbow: [0.67, 0.48, -0.07],
          rightWrist: [0.52, 0.28, -0.16],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.44, {
          rightElbow: [0.68, 0.50, -0.10],
          rightWrist: [0.53, 0.32, -0.22],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.64, {
          rightElbow: [0.67, 0.48, -0.07],
          rightWrist: [0.52, 0.28, -0.16],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.82, {
          rightElbow: [0.68, 0.50, -0.10],
          rightWrist: [0.53, 0.32, -0.22],
          rightFingers: fist,
        })
      );
      break;
    }

    case 'COLD': {
      expression = 'concerned';
      focusAnchor = 'chest';
      const fist: FingerFlags = [false, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.22, {
          leftElbow: [0.30, 0.53, -0.06],
          leftWrist: [0.43, 0.42, -0.15],
          leftFingers: fist,
          rightElbow: [0.70, 0.53, -0.06],
          rightWrist: [0.57, 0.42, -0.15],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.42, {
          leftElbow: [0.32, 0.53, -0.07],
          leftWrist: [0.45, 0.42, -0.17],
          leftFingers: fist,
          rightElbow: [0.72, 0.53, -0.07],
          rightWrist: [0.59, 0.42, -0.17],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.62, {
          leftElbow: [0.28, 0.53, -0.07],
          leftWrist: [0.41, 0.42, -0.17],
          leftFingers: fist,
          rightElbow: [0.68, 0.53, -0.07],
          rightWrist: [0.55, 0.42, -0.17],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.80, {
          leftElbow: [0.31, 0.53, -0.06],
          leftWrist: [0.44, 0.42, -0.15],
          leftFingers: fist,
          rightElbow: [0.71, 0.53, -0.06],
          rightWrist: [0.58, 0.42, -0.15],
          rightFingers: fist,
        })
      );
      break;
    }

    case 'ALLERGY': {
      expression = 'concerned';
      focusAnchor = 'leftArm';
      const idxOnly: FingerFlags = [false, true, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          leftElbow: [0.32, 0.53, -0.05],
          leftWrist: [0.48, 0.50, -0.15],
          leftTilt: 1.35,
          rightElbow: [0.67, 0.52, -0.07],
          rightWrist: [0.46, 0.46, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.1,
        }),
        buildKeyframe(rest, 0.44, {
          leftElbow: [0.32, 0.53, -0.05],
          leftWrist: [0.48, 0.50, -0.15],
          leftTilt: 1.35,
          rightElbow: [0.67, 0.50, -0.07],
          rightWrist: [0.38, 0.49, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.2,
        }),
        buildKeyframe(rest, 0.64, {
          leftElbow: [0.32, 0.53, -0.05],
          leftWrist: [0.48, 0.50, -0.15],
          leftTilt: 1.35,
          rightElbow: [0.67, 0.52, -0.07],
          rightWrist: [0.46, 0.46, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.1,
        }),
        buildKeyframe(rest, 0.82, {
          leftElbow: [0.32, 0.53, -0.05],
          leftWrist: [0.48, 0.50, -0.15],
          leftTilt: 1.35,
          rightElbow: [0.67, 0.50, -0.07],
          rightWrist: [0.38, 0.49, -0.18],
          rightFingers: idxOnly,
          rightTilt: -1.2,
        })
      );
      break;
    }

    case 'MEDICINE': {
      expression = 'neutral';
      focusAnchor = 'twoHands';
      const medFinger: FingerFlags = [false, false, true, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          leftElbow: [0.32, 0.54, -0.05],
          leftWrist: [0.46, 0.51, -0.16],
          leftTilt: 1.22,
          rightElbow: [0.67, 0.52, -0.07],
          rightWrist: [0.51, 0.44, -0.19],
          rightFingers: medFinger,
          rightTilt: -0.9,
        }),
        buildKeyframe(rest, 0.44, {
          leftElbow: [0.32, 0.54, -0.05],
          leftWrist: [0.46, 0.51, -0.16],
          leftTilt: 1.22,
          rightElbow: [0.67, 0.54, -0.08],
          rightWrist: [0.48, 0.50, -0.20],
          rightFingers: medFinger,
          rightTilt: -1.1,
        }),
        buildKeyframe(rest, 0.64, {
          leftElbow: [0.32, 0.54, -0.05],
          leftWrist: [0.46, 0.51, -0.16],
          leftTilt: 1.22,
          rightElbow: [0.67, 0.52, -0.07],
          rightWrist: [0.51, 0.44, -0.19],
          rightFingers: medFinger,
          rightTilt: -0.9,
        }),
        buildKeyframe(rest, 0.82, {
          leftElbow: [0.32, 0.54, -0.05],
          leftWrist: [0.46, 0.51, -0.16],
          leftTilt: 1.22,
          rightElbow: [0.67, 0.54, -0.08],
          rightWrist: [0.48, 0.50, -0.20],
          rightFingers: medFinger,
          rightTilt: -1.1,
        })
      );
      break;
    }

    case 'WATER': {
      expression = 'neutral';
      focusAnchor = 'mouth';
      const wHand: FingerFlags = [false, true, true, true, false];
      keyframes.push(
        buildKeyframe(rest, 0.24, {
          rightElbow: [0.69, 0.49, -0.06],
          rightWrist: [0.52, 0.30, -0.16],
          rightFingers: wHand,
        }),
        buildKeyframe(rest, 0.44, {
          rightElbow: [0.69, 0.47, -0.07],
          rightWrist: [0.51, 0.27, -0.18],
          rightFingers: wHand,
        }),
        buildKeyframe(rest, 0.64, {
          rightElbow: [0.69, 0.49, -0.06],
          rightWrist: [0.52, 0.30, -0.16],
          rightFingers: wHand,
        }),
        buildKeyframe(rest, 0.82, {
          rightElbow: [0.69, 0.47, -0.07],
          rightWrist: [0.51, 0.27, -0.18],
          rightFingers: wHand,
        })
      );
      break;
    }

    case 'MORNING': {
      expression = 'warm';
      focusAnchor = 'twoHands';
      durationMs = 1400;
      keyframes.push(
        buildKeyframe(rest, 0.20, {
          leftElbow: [0.32, 0.55, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.69, 0.61, -0.06],
          rightWrist: [0.54, 0.63, -0.16],
        }),
        buildKeyframe(rest, 0.52, {
          leftElbow: [0.32, 0.55, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.69, 0.50, -0.08],
          rightWrist: [0.54, 0.42, -0.20],
        }),
        buildKeyframe(rest, 0.82, {
          leftElbow: [0.32, 0.55, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.69, 0.43, -0.09],
          rightWrist: [0.54, 0.27, -0.22],
        })
      );
      break;
    }

    case 'NIGHT': {
      expression = 'neutral';
      focusAnchor = 'twoHands';
      durationMs = 1400;
      keyframes.push(
        buildKeyframe(rest, 0.20, {
          leftElbow: [0.32, 0.56, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.71, 0.45, -0.07],
          rightWrist: [0.56, 0.33, -0.18],
          rightTilt: -0.4,
        }),
        buildKeyframe(rest, 0.52, {
          leftElbow: [0.32, 0.56, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.68, 0.49, -0.09],
          rightWrist: [0.51, 0.44, -0.21],
          rightTilt: -0.9,
        }),
        buildKeyframe(rest, 0.82, {
          leftElbow: [0.32, 0.56, -0.05],
          leftWrist: [0.48, 0.53, -0.15],
          leftTilt: 1.45,
          rightElbow: [0.66, 0.53, -0.10],
          rightWrist: [0.47, 0.53, -0.23],
          rightTilt: -1.3,
        })
      );
      break;
    }

    case 'PLEASE': {
      expression = 'warm';
      focusAnchor = 'chest';
      keyframes.push(
        buildKeyframe(rest, 0.3, {
          rightElbow: [0.67, 0.53, -0.06],
          rightWrist: [0.50, 0.42, -0.15],
          rightTilt: -0.4,
        }),
        buildKeyframe(rest, 0.55, {
          rightElbow: [0.69, 0.54, -0.06],
          rightWrist: [0.54, 0.45, -0.15],
          rightTilt: -0.4,
        }),
        buildKeyframe(rest, 0.78, {
          rightElbow: [0.66, 0.52, -0.06],
          rightWrist: [0.49, 0.44, -0.15],
          rightTilt: -0.4,
        })
      );
      break;
    }

    case 'SORRY': {
      expression = 'concerned';
      focusAnchor = 'chest';
      const fist: FingerFlags = [false, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.3, {
          rightElbow: [0.67, 0.53, -0.06],
          rightWrist: [0.50, 0.44, -0.15],
          rightFingers: fist,
        }),
        buildKeyframe(rest, 0.65, {
          rightElbow: [0.69, 0.54, -0.06],
          rightWrist: [0.53, 0.46, -0.15],
          rightFingers: fist,
        })
      );
      break;
    }

    case 'FOOD': {
      expression = 'neutral';
      focusAnchor = 'mouth';
      const flatO: FingerFlags = [true, false, false, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.28, {
          rightElbow: [0.68, 0.48, -0.06],
          rightWrist: [0.52, 0.28, -0.16],
          rightFingers: flatO,
        }),
        buildKeyframe(rest, 0.50, {
          rightElbow: [0.68, 0.46, -0.07],
          rightWrist: [0.51, 0.25, -0.18],
          rightFingers: flatO,
        }),
        buildKeyframe(rest, 0.72, {
          rightElbow: [0.68, 0.48, -0.06],
          rightWrist: [0.52, 0.28, -0.16],
          rightFingers: flatO,
        })
      );
      break;
    }

    case 'DOCTOR': {
      expression = 'neutral';
      focusAnchor = 'leftArm';
      const flat: FingerFlags = [false, true, true, false, false];
      keyframes.push(
        buildKeyframe(rest, 0.3, {
          leftElbow: [0.33, 0.54, -0.05],
          leftWrist: [0.46, 0.52, -0.15],
          leftTilt: 1.3,
          rightElbow: [0.67, 0.52, -0.06],
          rightWrist: [0.47, 0.48, -0.18],
          rightFingers: flat,
        }),
        buildKeyframe(rest, 0.55, {
          leftElbow: [0.33, 0.54, -0.05],
          leftWrist: [0.46, 0.52, -0.15],
          leftTilt: 1.3,
          rightElbow: [0.67, 0.50, -0.07],
          rightWrist: [0.47, 0.45, -0.20],
          rightFingers: flat,
        })
      );
      break;
    }

    case 'STOP': {
      expression = 'concerned';
      focusAnchor = 'twoHands';
      keyframes.push(
        buildKeyframe(rest, 0.3, {
          leftElbow: [0.33, 0.54, -0.05],
          leftWrist: [0.47, 0.52, -0.15],
          leftTilt: 1.4,
          rightElbow: [0.68, 0.46, -0.07],
          rightWrist: [0.50, 0.38, -0.19],
        }),
        buildKeyframe(rest, 0.6, {
          leftElbow: [0.33, 0.54, -0.05],
          leftWrist: [0.47, 0.52, -0.15],
          leftTilt: 1.4,
          rightElbow: [0.68, 0.53, -0.08],
          rightWrist: [0.48, 0.50, -0.21],
        })
      );
      break;
    }

    default: {
      const charCode = upper.charCodeAt(0) || 65;
      const offset = ((charCode % 10) - 5) * 0.025;
      keyframes.push(
        buildKeyframe(rest, 0.5, {
          rightElbow: [0.69, 0.49, -0.05],
          rightWrist: [0.58 + offset, 0.38, -0.16],
        })
      );
      break;
    }
  }

  keyframes.push({ ...rest, timeOffset: 1.0 });

  return {
    gloss: upper,
    durationMs,
    keyframes,
    expression,
    focusAnchor,
  };
}
