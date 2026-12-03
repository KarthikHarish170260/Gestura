import { RawLandmark } from '../workers/visionWorker';

export interface HandPostureFeatures {
  openCount: number;
  isThumbExt: boolean;
  isIndexExt: boolean;
  isMiddleExt: boolean;
  isRingExt: boolean;
  isPinkyExt: boolean;
  isIndexPinch: boolean;
  isMiddlePinch: boolean;
  isFist: boolean;
  isFlatPalm: boolean;
  isVictory: boolean;
  isWHand: boolean;
  isILY: boolean;
  isShaka: boolean;
  isPointing: boolean;
  isCurvedHand: boolean;
  isThumbUp: boolean;
  isThumbDown: boolean;
  isHorizontalPalm: boolean;
  palmScale: number;
  wristPos: { x: number; y: number; z: number };
  palmCenterPos: { x: number; y: number; z: number };
  indexTipPos: { x: number; y: number; z: number };
  middleTipPos: { x: number; y: number; z: number };
  thumbTipPos: { x: number; y: number; z: number };
}

export interface CandidateScore {
  gloss: string;
  score: number;
}

export interface RecognitionResult {
  candidateGloss: string;
  confidence: number;
  gestureTag: string;
  topCandidates: CandidateScore[];
  isResting: boolean;
}

export interface KinematicsContext {
  dx: number;
  dy: number;
  oscillationX: number;
  oscillationY: number;
  speed: number;
}

/**
 * Pure 2D Euclidean distance squared in screen coordinates.
 * Avoids MediaPipe's noisy wrist-relative z estimate distorting curl/pinch ratios.
 */
function distSq2D(p1: { x: number; y: number }, p2: { x: number; y: number }): number {
  const dx = p1.x - p2.x;
  const dy = p1.y - p2.y;
  return dx * dx + dy * dy;
}

function dist2D(p1: { x: number; y: number }, p2: { x: number; y: number }): number {
  return Math.sqrt(distSq2D(p1, p2));
}

/**
 * 2D cosine of angle between segment (a -> b) and (b -> c).
 */
function segmentCosine2D(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number }
): number {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;

  const len1 = Math.sqrt(v1x * v1x + v1y * v1y);
  const len2 = Math.sqrt(v2x * v2x + v2y * v2y);
  if (len1 < 1e-6 || len2 < 1e-6) return 1.0;

  return (v1x * v2x + v1y * v2y) / (len1 * len2);
}

/**
 * Check if a non-thumb finger (MCP, PIP, TIP) is extended in 2D normalized space.
 */
function isFingerExtended(
  wrist: RawLandmark,
  mcp: RawLandmark,
  pip: RawLandmark,
  tip: RawLandmark
): boolean {
  const wristToTip = distSq2D(tip, wrist);
  const wristToPip = distSq2D(pip, wrist);
  const wristToMcp = distSq2D(mcp, wrist);
  const cosBend = segmentCosine2D(mcp, pip, tip);

  if (wristToTip > wristToPip * 1.15 && wristToTip > wristToMcp * 1.30 && cosBend > -0.10) {
    return true;
  }
  if (wristToTip > wristToPip * 1.05 && cosBend > 0.55) {
    return true;
  }
  return false;
}

/**
 * Extract scale- and rotation-invariant posture features from 21-point hand landmarks
 */
export function extractHandFeatures(lm: RawLandmark[]): HandPostureFeatures | null {
  if (!lm || lm.length < 21) return null;

  const wrist = lm[0];
  const thumbMcp = lm[2];
  const thumbTip = lm[4];
  const indexMcp = lm[5];
  const indexPip = lm[6];
  const indexTip = lm[8];
  const middleMcp = lm[9];
  const middleTip = lm[12];
  const ringTip = lm[16];
  const pinkyMcp = lm[17];
  const pinkyTip = lm[20];

  const palmScale = Math.max(0.03, dist2D(wrist, middleMcp));
  const palmCenterPos = {
    x: (wrist.x + middleMcp.x) * 0.5,
    y: (wrist.y + middleMcp.y) * 0.5,
    z: ((wrist.z ?? 0) + (middleMcp.z ?? 0)) * 0.5,
  };

  // Scale-invariant thumb extension: extends away from both wrist/MCP and index/pinky knuckles
  const thumbRadial = distSq2D(thumbTip, wrist) > distSq2D(thumbMcp, wrist) * 1.12;
  const thumbSpread =
    (dist2D(thumbTip, indexMcp) / palmScale > 0.54 && dist2D(thumbTip, indexPip) / palmScale > 0.44) ||
    dist2D(thumbTip, pinkyMcp) / palmScale > 0.85;
  const isThumbExt = thumbRadial && thumbSpread;

  const isIndexExt = isFingerExtended(wrist, lm[5], lm[6], indexTip);
  const isMiddleExt = isFingerExtended(wrist, lm[9], lm[10], middleTip);
  const isRingExt = isFingerExtended(wrist, lm[13], lm[14], ringTip);
  const isPinkyExt = isFingerExtended(wrist, lm[17], lm[18], pinkyTip);

  let openCount = 0;
  if (isThumbExt) openCount++;
  if (isIndexExt) openCount++;
  if (isMiddleExt) openCount++;
  if (isRingExt) openCount++;
  if (isPinkyExt) openCount++;

  const isIndexPinch =
    dist2D(thumbTip, indexTip) / palmScale < 0.45 || distSq2D(thumbTip, indexTip) < 0.004;
  const isMiddlePinch =
    dist2D(thumbTip, middleTip) / palmScale < 0.45 || distSq2D(thumbTip, middleTip) < 0.004;

  // Explicit Thumbs-Up / Thumbs-Down checks (strict so normal upright fists do NOT trigger YES)
  const fourCurled = !isIndexExt && !isMiddleExt && !isRingExt && !isPinkyExt;
  const fourExtended = isIndexExt && isMiddleExt && isRingExt && isPinkyExt;
  const isThumbUp =
    isThumbExt &&
    fourCurled &&
    thumbTip.y < thumbMcp.y - 0.02 &&
    thumbTip.y <= indexMcp.y + 0.025 &&
    thumbTip.y < wrist.y - palmScale * 0.35;

  const isThumbDown =
    isThumbExt &&
    fourCurled &&
    thumbTip.y > wrist.y + palmScale * 0.25;

  // Natural relaxed fist: 4 fingers curled and NOT an explicit thumbs-up/down
  const isFist =
    fourCurled &&
    !isThumbUp &&
    !isThumbDown &&
    (openCount === 0 || dist2D(indexTip, indexMcp) / palmScale < 0.90);

  const isWHand = isIndexExt && isMiddleExt && isRingExt && !isPinkyExt;
  // Flat open palm: all 5 open OR all 4 main fingers extended (handles side-angled thumbs!)
  const isFlatPalm = openCount >= 5 || (fourExtended && !isWHand);
  const isVictory = isIndexExt && isMiddleExt && !isRingExt && !isPinkyExt;
  const isILY = openCount === 3 && isThumbExt && isIndexExt && isPinkyExt && !isMiddleExt && !isRingExt;
  const isShaka = openCount === 2 && isThumbExt && isPinkyExt && !isIndexExt && !isMiddleExt && !isRingExt;
  const isPointing = isIndexExt && !isMiddleExt && !isRingExt && !isPinkyExt;

  const indexSpan = dist2D(indexTip, wrist) / palmScale;
  const middleSpan = dist2D(middleTip, wrist) / palmScale;
  const isCurvedHand =
    !isFlatPalm &&
    !isWHand &&
    !isPointing &&
    !isThumbUp &&
    !isThumbDown &&
    (isFist || (indexSpan < 1.80 && middleSpan < 1.80));

  const isHorizontalPalm = Math.abs(middleMcp.x - wrist.x) > Math.abs(middleMcp.y - wrist.y) * 1.0;

  return {
    openCount,
    isThumbExt,
    isIndexExt,
    isMiddleExt,
    isRingExt,
    isPinkyExt,
    isIndexPinch,
    isMiddlePinch,
    isFist,
    isFlatPalm,
    isVictory,
    isWHand,
    isILY,
    isShaka,
    isPointing,
    isCurvedHand,
    isThumbUp,
    isThumbDown,
    isHorizontalPalm,
    palmScale,
    wristPos: { x: wrist.x, y: wrist.y, z: wrist.z ?? 0 },
    palmCenterPos,
    indexTipPos: { x: indexTip.x, y: indexTip.y, z: indexTip.z ?? 0 },
    middleTipPos: { x: middleTip.x, y: middleTip.y, z: middleTip.z ?? 0 },
    thumbTipPos: { x: thumbTip.x, y: thumbTip.y, z: thumbTip.z ?? 0 },
  };
}

interface SpatialContext {
  dom: HandPostureFeatures;
  nonDom: HandPostureFeatures | null;
  domWrist: { x: number; y: number; z: number };
  domPalm: { x: number; y: number; z: number };
  domTip: { x: number; y: number; z: number };
  nonDomWrist: { x: number; y: number; z: number } | null;
  normNose: { x: number; y: number; z: number };
  normMouth: { x: number; y: number; z: number };
  normChest: { x: number; y: number; z: number };
  avgShoulderY: number;
  shoulderDist: number;
  isNearTemple: boolean;
  isNearMouth: boolean;
  isNearForehead: boolean;
  isChestCenter: boolean;
  isRestingLow: boolean;
  twoHandsPresent: boolean;
  handsDistance: number;
}

function buildSpatialContext(
  rawLeftHand: RawLandmark[] | null,
  rawRightHand: RawLandmark[] | null,
  rawPose: RawLandmark[] | null,
  isMirrored: boolean
): SpatialContext | null {
  const leftFeatures = rawLeftHand ? extractHandFeatures(rawLeftHand) : null;
  const rightFeatures = rawRightHand ? extractHandFeatures(rawRightHand) : null;

  let dom = rightFeatures;
  let nonDom = leftFeatures;

  if (!dom && nonDom) {
    dom = nonDom;
    nonDom = null;
  } else if (dom && nonDom) {
    if (nonDom.wristPos.y < dom.wristPos.y - 0.08) {
      dom = leftFeatures;
      nonDom = rightFeatures;
    }
  }

  if (!dom) return null;

  let nose = { x: 0.5, y: 0.25, z: 0 };
  let mouth = { x: 0.5, y: 0.32, z: 0 };
  let leftShoulder = { x: 0.35, y: 0.45, z: 0 };
  let rightShoulder = { x: 0.65, y: 0.45, z: 0 };
  let chestCenter = { x: 0.5, y: 0.58, z: 0 };
  let shoulderDist = 0.30;

  if (rawPose && rawPose.length >= 13) {
    if (rawPose[0]) nose = rawPose[0];
    if (rawPose[9] && rawPose[10]) {
      mouth = {
        x: (rawPose[9].x + rawPose[10].x) / 2,
        y: (rawPose[9].y + rawPose[10].y) / 2,
        z: ((rawPose[9].z ?? 0) + (rawPose[10].z ?? 0)) / 2,
      };
    } else if (rawPose[0]) {
      mouth = { x: rawPose[0].x, y: rawPose[0].y + 0.07, z: rawPose[0].z ?? 0 };
    }

    if (rawPose[11] && rawPose[12]) {
      leftShoulder = rawPose[11];
      rightShoulder = rawPose[12];
      shoulderDist = Math.max(0.15, dist2D(leftShoulder, rightShoulder));
      chestCenter = {
        x: (leftShoulder.x + rightShoulder.x) / 2,
        y: (leftShoulder.y + rightShoulder.y) / 2 + 0.10,
        z: ((leftShoulder.z ?? 0) + (rightShoulder.z ?? 0)) / 2,
      };
    }
  }

  const flipX = (x: number) => (isMirrored ? 1.0 - x : x);

  const domWrist = { x: flipX(dom.wristPos.x), y: dom.wristPos.y, z: dom.wristPos.z };
  const domPalm = { x: flipX(dom.palmCenterPos.x), y: dom.palmCenterPos.y, z: dom.palmCenterPos.z };
  const domTip = { x: flipX(dom.indexTipPos.x), y: dom.indexTipPos.y, z: dom.indexTipPos.z };
  const nonDomWrist = nonDom
    ? { x: flipX(nonDom.wristPos.x), y: nonDom.wristPos.y, z: nonDom.wristPos.z }
    : null;

  const normMouth = { x: flipX(mouth.x), y: mouth.y, z: mouth.z };
  const normChest = { x: flipX(chestCenter.x), y: chestCenter.y, z: chestCenter.z };
  const normNose = { x: flipX(nose.x), y: nose.y, z: nose.z };
  const normLShoulder = { x: flipX(leftShoulder.x), y: leftShoulder.y, z: leftShoulder.z };
  const normRShoulder = { x: flipX(rightShoulder.x), y: rightShoulder.y, z: rightShoulder.z };
  const avgShoulderY = (normLShoulder.y + normRShoulder.y) / 2;

  const isNearTemple =
    (domWrist.y < avgShoulderY + 0.05 || domTip.y < avgShoulderY - 0.02) &&
    Math.abs(domPalm.x - normNose.x) > 0.12 * shoulderDist;
  const isNearMouth =
    domWrist.y < avgShoulderY + 0.06 &&
    (dist2D(domTip, normMouth) < 0.15 || dist2D(domWrist, normMouth) < 0.16);
  const isNearForehead =
    Math.abs(domPalm.x - normNose.x) < 0.17 &&
    (domPalm.y <= normNose.y + 0.06 ||
      (dom.isFlatPalm && dom.isHorizontalPalm && domPalm.y < avgShoulderY - 0.03) ||
      (dom.isPointing && domTip.y < normNose.y + 0.03 && dist2D(domTip, normNose) < 0.22));
  const isChestCenter =
    domWrist.y >= avgShoulderY - 0.04 &&
    domWrist.y <= 0.92 &&
    Math.abs(domWrist.x - normChest.x) < 0.30;
  // Only consider resting when hands drop near bottom edge of camera frame
  const isRestingLow = domWrist.y > Math.min(0.93, avgShoulderY + 0.44);

  const twoHandsPresent = nonDom !== null && nonDomWrist !== null;
  const handsDistance = twoHandsPresent && nonDomWrist ? dist2D(domWrist, nonDomWrist) : 999.0;

  return {
    dom,
    nonDom,
    domWrist,
    domPalm,
    domTip,
    nonDomWrist,
    normNose,
    normMouth,
    normChest,
    avgShoulderY,
    shoulderDist,
    isNearTemple,
    isNearMouth,
    isNearForehead,
    isChestCenter,
    isRestingLow,
    twoHandsPresent,
    handsDistance,
  };
}

function noHandResult(): RecognitionResult {
  return {
    candidateGloss: 'SEARCHING',
    confidence: 0.1,
    gestureTag: 'NO HAND DETECTED',
    topCandidates: [
      { gloss: 'SEARCHING', score: 0.1 },
      { gloss: 'HELLO', score: 0.02 },
      { gloss: 'HELP', score: 0.01 },
    ],
    isResting: true,
  };
}

function restingResult(dom: HandPostureFeatures, isRestingLow: boolean): RecognitionResult {
  return {
    candidateGloss: 'SEARCHING',
    confidence: 0.15,
    gestureTag: dom.isFlatPalm
      ? 'OPEN PALM (NEUTRAL/HOLD)'
      : dom.isFist
      ? 'FIST (IDLE)'
      : dom.isPointing
      ? 'POINTING'
      : 'TRACKING HAND',
    topCandidates: [
      { gloss: 'SEARCHING', score: 0.15 },
      { gloss: 'HELLO', score: 0.05 },
      { gloss: 'HELP', score: 0.02 },
    ],
    isResting: isRestingLow,
  };
}

/**
 * Pharmacy-Scoped High-Accuracy Classifier:
 * Restricts hypothesis space strictly to the 15 Locked Pharmacy Signs and uses
 * left/right hand symmetry, generous anatomical zones, and kinematics.
 */
export function classifyPharmacySignGesture(
  rawLeftHand: RawLandmark[] | null,
  rawRightHand: RawLandmark[] | null,
  rawPose: RawLandmark[] | null,
  isMirrored = true,
  kinematics?: KinematicsContext
): RecognitionResult {
  const ctx = buildSpatialContext(rawLeftHand, rawRightHand, rawPose, isMirrored);
  if (!ctx) return noHandResult();

  const {
    dom,
    nonDom,
    domWrist,
    domPalm,
    domTip,
    nonDomWrist,
    normNose,
    normMouth,
    avgShoulderY,
    isNearTemple,
    isNearMouth,
    isNearForehead,
    isChestCenter,
    isRestingLow,
    twoHandsPresent,
    handsDistance,
  } = ctx;

  if (isRestingLow) {
    return restingResult(dom, true);
  }

  const candidateMap: Record<string, number> = {};
  const boost = (gloss: string, score: number) => {
    candidateMap[gloss] = Math.max(candidateMap[gloss] ?? 0, Math.min(0.99, score));
  };

  const lateralOffset = Math.abs(domPalm.x - normNose.x);

  // 1. WATER: "W" handshape (index, middle, ring extended; pinky curled) anywhere in frame
  if (dom.isWHand || (dom.isIndexExt && dom.isMiddleExt && dom.isRingExt && !dom.isPinkyExt)) {
    boost('WATER', isNearMouth ? 0.98 : 0.94);
  } else if (dom.openCount === 3 && !dom.isPinkyExt && isNearMouth) {
    boost('WATER', 0.91);
  }

  // 2. FEVER: Single-hand flat palm centered over forehead / upper face
  if (!twoHandsPresent && dom.isFlatPalm && isNearForehead && lateralOffset < 0.17) {
    boost('FEVER', domPalm.y < normNose.y + 0.06 || dom.isHorizontalPalm ? 0.97 : 0.92);
    boost('HEADACHE', 0.62);
  }

  // 3. HELLO: Single-hand open flat palm raised/waving beside head OR held upright in front of shoulder/chest
  if (!twoHandsPresent && dom.isFlatPalm && domWrist.y < 0.86) {
    const isWaving = !!(kinematics && kinematics.oscillationX > 0.010);
    const isLateralHead = domWrist.y < avgShoulderY + 0.18 && lateralOffset >= 0.13;
    const isUprightNeutralGreeting = !isNearForehead && !isNearMouth && !dom.isHorizontalPalm;
    if (isWaving || isLateralHead || isUprightNeutralGreeting) {
      boost('HELLO', isWaving || lateralOffset >= 0.15 ? 0.96 : 0.94);
    }
  }

  // 4. THANK-YOU: Single-hand flat open palm centered right at chin / mouth (and not waving laterally)
  if (
    !twoHandsPresent &&
    dom.isFlatPalm &&
    !isNearForehead &&
    isNearMouth &&
    lateralOffset < 0.15
  ) {
    const forwardSweepBoost = kinematics && kinematics.dy > 0.008 ? 0.02 : 0;
    boost('THANK-YOU', 0.96 + forwardSweepBoost);
  }

  // 5. HEADACHE: Index finger (or 2 fingers) pointing near temple or forehead
  if (!twoHandsPresent && (dom.isPointing || dom.isVictory)) {
    const atNoseTip =
      Math.abs(domTip.x - normNose.x) < 0.11 &&
      domTip.y >= normNose.y - 0.02 &&
      domTip.y <= normMouth.y + 0.05 &&
      domWrist.y < avgShoulderY + 0.06;
    if (!atNoseTip && (isNearForehead || (isNearTemple && domTip.y < avgShoulderY + 0.02))) {
      boost('HEADACHE', 0.96);
      boost('PAIN', 0.66);
    }
  }

  // 6. ALLERGY: Two-hand (flat arm + index/V scratch) OR 1-hand index raised to touch nose
  if (
    !twoHandsPresent &&
    dom.isPointing &&
    Math.abs(domTip.x - normNose.x) < 0.12 &&
    domTip.y >= normNose.y - 0.03 &&
    domTip.y <= normMouth.y + 0.06 &&
    domWrist.y < avgShoulderY + 0.06
  ) {
    boost('ALLERGY', 0.95);
    boost('COLD', 0.64);
  }
  if (twoHandsPresent && nonDom && handsDistance < 0.42) {
    const scratchPair =
      ((dom.isPointing || dom.isVictory) && (nonDom.isFlatPalm || nonDom.isHorizontalPalm)) ||
      ((nonDom.isPointing || nonDom.isVictory) && (dom.isFlatPalm || dom.isHorizontalPalm));
    if (scratchPair) {
      boost('ALLERGY', 0.94);
      boost('MEDICINE', 0.68);
    }
  }

  // 7. PAIN: Two index fingers pointing toward each other OR single index pointing at chest/stomach
  if (twoHandsPresent && nonDom && dom.isPointing && nonDom.isPointing && handsDistance < 0.55) {
    boost('PAIN', 0.98);
  } else if (!twoHandsPresent && dom.isPointing && (domPalm.y >= avgShoulderY - 0.02 || domWrist.y >= avgShoulderY + 0.04)) {
    if (isChestCenter || Math.abs(domPalm.x - normNose.x) <= 0.24) {
      boost('PAIN', 0.94);
    }
  }

  // 8. COUGH: Single-hand fist or curved C-hand over mouth / chin / throat / upper chest
  if (
    !twoHandsPresent &&
    (dom.isFist || dom.isCurvedHand) &&
    !dom.isFlatPalm &&
    !dom.isWHand &&
    !dom.isThumbUp &&
    !dom.isThumbDown
  ) {
    if (isNearMouth || (domPalm.y < avgShoulderY + 0.22 && Math.abs(domPalm.x - normNose.x) < 0.24)) {
      boost('COUGH', 0.95);
      boost('COLD', 0.64);
    }
  }

  // 9. COLD: Two fists / tightly curled hands shivering in front of chest
  if (
    twoHandsPresent &&
    nonDom &&
    (dom.isFist || dom.isCurvedHand || dom.openCount <= 1) &&
    (nonDom.isFist || nonDom.isCurvedHand || nonDom.openCount <= 1) &&
    !dom.isFlatPalm &&
    !nonDom.isFlatPalm &&
    !dom.isPointing &&
    !nonDom.isPointing &&
    handsDistance < 0.62
  ) {
    const shiverBoost = kinematics && kinematics.speed > 0.012 ? 0.02 : 0;
    boost('COLD', 0.96 + shiverBoost);
    boost('COUGH', 0.60);
  }

  // 10. HELP: Two hands close together: one flat palm + other fist or thumbs-up (symmetric left/right)
  if (twoHandsPresent && nonDom && handsDistance < 0.45) {
    const isHelpPair =
      (nonDom.isFlatPalm && (dom.isFist || dom.isThumbUp)) ||
      (dom.isFlatPalm && (nonDom.isFist || nonDom.isThumbUp));
    if (isHelpPair) {
      boost('HELP', 0.98);
    }
  }

  // 11. MEDICINE: Flat base palm + non-flat, non-fist, non-pointing tap/pinch (symmetric left/right)
  if (twoHandsPresent && nonDom && handsDistance < 0.42) {
    const isMedTap = (base: HandPostureFeatures, active: HandPostureFeatures) =>
      base.isFlatPalm &&
      !active.isFlatPalm &&
      !active.isFist &&
      !active.isThumbUp &&
      !active.isWHand &&
      !active.isPointing;
    if (isMedTap(nonDom, dom) || isMedTap(dom, nonDom)) {
      boost('MEDICINE', 0.96);
      boost('HELP', 0.64);
    }
  }
  if (!twoHandsPresent && !dom.isFist && (dom.isIndexPinch || dom.isMiddlePinch) && isNearMouth) {
    boost('MEDICINE', 0.93);
  }

  // 12. MORNING & 13. NIGHT (symmetric two-hand base + active sun/moon hand)
  if (twoHandsPresent && nonDom && nonDomWrist && handsDistance < 0.55) {
    const aOpen = dom.isFlatPalm || dom.isHorizontalPalm || dom.isCurvedHand;
    const bOpen = nonDom.isFlatPalm || nonDom.isHorizontalPalm || nonDom.isCurvedHand;
    if (aOpen && bOpen && !dom.isFist && !nonDom.isFist && !dom.isWHand && !nonDom.isWHand) {
      const upper = domWrist.y <= nonDomWrist.y ? dom : nonDom;
      const lower = domWrist.y <= nonDomWrist.y ? nonDom : dom;
      const vertGap = lower.wristPos.y - upper.wristPos.y;
      const risingUp = kinematics && kinematics.dy < -0.008;
      const droppingDown = kinematics && kinematics.dy > 0.008;

      if ((upper.isFlatPalm && vertGap > 0.04) || risingUp) {
        boost('MORNING', 0.96);
        boost('NIGHT', 0.62);
      } else if (handsDistance < 0.42 && (upper.isCurvedHand || lower.isCurvedHand || vertGap <= 0.07 || droppingDown)) {
        boost('NIGHT', 0.95);
        boost('MORNING', 0.62);
      }
    }
  }

  // 14. YES: Thumbs-up OR nodding fist away from mouth
  if (!twoHandsPresent) {
    if (dom.isThumbUp) {
      boost('YES', 0.97);
    } else if (dom.isFist && !isNearMouth && domWrist.y < 0.85) {
      const nodBoost = kinematics && kinematics.oscillationY > 0.010 ? 0.07 : 0;
      boost('YES', 0.86 + nodBoost);
    }
  }

  // 15. NO: Thumbs-down OR index+middle pinch away from mouth (NOT closed fist or pointing!) OR lateral pointing finger
  if (!twoHandsPresent) {
    if (dom.isThumbDown) {
      boost('NO', 0.96);
    } else if (!dom.isFist && !dom.isPointing && (dom.isIndexPinch || dom.isMiddlePinch) && !isNearMouth) {
      boost('NO', 0.93);
    } else if (
      dom.isPointing &&
      !isChestCenter &&
      !isNearForehead &&
      lateralOffset > 0.18 &&
      domPalm.y >= avgShoulderY - 0.04
    ) {
      const wagBoost = kinematics && kinematics.oscillationX > 0.010 ? 0.04 : 0;
      boost('NO', 0.89 + wagBoost);
    }
  }

  const entries = Object.entries(candidateMap).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    return restingResult(dom, false);
  }

  const [topGloss, topScore] = entries[0];
  const topCandidates: CandidateScore[] = entries.slice(0, 3).map(([gloss, score]) => ({
    gloss,
    score: Math.round(score * 100) / 100,
  }));

  if (topCandidates.length < 3) {
    const pharmacyFallbacks = ['MEDICINE', 'PAIN', 'WATER', 'FEVER', 'HELLO', 'YES', 'HELP'];
    for (const fb of pharmacyFallbacks) {
      if (!topCandidates.some((c) => c.gloss === fb)) {
        topCandidates.push({ gloss: fb, score: 0.05 });
        if (topCandidates.length >= 3) break;
      }
    }
  }

  return {
    candidateGloss: topGloss,
    confidence: topScore,
    gestureTag: `${topGloss} (${Math.round(topScore * 100)}%)`,
    topCandidates,
    isResting: false,
  };
}

/**
 * Classify sign gesture based on multi-feature anatomical and spatial body tracking (full vocabulary).
 */
export function classifySignGesture(
  rawLeftHand: RawLandmark[] | null,
  rawRightHand: RawLandmark[] | null,
  rawPose: RawLandmark[] | null,
  isMirrored = true
): RecognitionResult {
  const ctx = buildSpatialContext(rawLeftHand, rawRightHand, rawPose, isMirrored);
  if (!ctx) return noHandResult();

  const {
    dom,
    nonDom,
    domWrist,
    domTip,
    normNose,
    avgShoulderY,
    isNearTemple,
    isNearMouth,
    isNearForehead,
    isChestCenter,
    isRestingLow,
    twoHandsPresent,
    handsDistance,
  } = ctx;

  const candidateMap: Record<string, number> = {};

  if (dom.isFlatPalm && isNearTemple && domWrist.y < avgShoulderY) {
    candidateMap['HELLO'] = 0.95;
    candidateMap['GOODBYE'] = 0.82;
  }

  if (dom.isFlatPalm && domWrist.y < avgShoulderY - 0.05 && Math.abs(domWrist.x - normNose.x) > 0.2) {
    candidateMap['GOODBYE'] = Math.max(candidateMap['GOODBYE'] ?? 0, 0.92);
    candidateMap['HELLO'] = Math.max(candidateMap['HELLO'] ?? 0, 0.88);
  }

  if (dom.isFlatPalm && (isNearMouth || (domTip.y < avgShoulderY && domWrist.y < avgShoulderY + 0.10 && !isNearTemple))) {
    candidateMap['THANK-YOU'] = 0.95;
    candidateMap['GOOD'] = 0.85;
  }

  if (dom.isFlatPalm && isChestCenter && !isNearTemple && !isNearMouth) {
    candidateMap['PLEASE'] = 0.93;
    candidateMap['SAFE'] = 0.78;
  }

  if (dom.isFist && isChestCenter) {
    candidateMap['SORRY'] = 0.94;
    candidateMap['FEEL'] = 0.76;
  }

  if (dom.isWHand || (dom.isIndexExt && dom.isMiddleExt && dom.isRingExt && !dom.isPinkyExt)) {
    candidateMap['WATER'] = 0.98;
    candidateMap['FOOD'] = 0.70;
  } else if (dom.openCount === 3 && isNearMouth) {
    candidateMap['WATER'] = 0.95;
  }

  if ((dom.isIndexPinch || dom.isMiddlePinch) && isNearMouth) {
    candidateMap['FOOD'] = 0.95;
    candidateMap['WATER'] = 0.72;
  }

  if (twoHandsPresent && nonDom && handsDistance < 0.30) {
    if (nonDom.isFlatPalm && dom.isFist) {
      candidateMap['HELP'] = 0.98;
      candidateMap['WORK'] = 0.75;
    } else if (dom.isFist && nonDom.isFist) {
      candidateMap['WORK'] = 0.95;
      candidateMap['CAR'] = 0.80;
    } else if (nonDom.isFlatPalm && dom.isFlatPalm) {
      candidateMap['STOP'] = 0.95;
      candidateMap['FINISH'] = 0.82;
    }
  }

  if (twoHandsPresent && nonDom && dom.isPointing && handsDistance < 0.18) {
    candidateMap['TIME'] = 0.96;
    candidateMap['DOCTOR'] = 0.82;
  }

  if (twoHandsPresent && nonDom && (dom.isVictory || dom.openCount === 2) && handsDistance < 0.18) {
    candidateMap['DOCTOR'] = 0.95;
    candidateMap['HOSPITAL'] = 0.82;
  }

  if (dom.openCount === 1 && dom.isThumbExt && dom.thumbTipPos.y < dom.wristPos.y) {
    if (!isRestingLow) {
      candidateMap['YES'] = 0.95;
      candidateMap['GOOD'] = 0.91;
    }
  }

  if (dom.openCount === 1 && dom.isThumbExt && dom.thumbTipPos.y > dom.wristPos.y + 0.04) {
    candidateMap['NO'] = 0.94;
    candidateMap['BAD'] = 0.92;
  }

  if (dom.isPointing && isChestCenter) {
    candidateMap['I'] = 0.95;
    candidateMap['YOU'] = 0.65;
  }

  if (dom.isPointing && !isChestCenter && domTip.y > avgShoulderY) {
    candidateMap['YOU'] = 0.94;
    candidateMap['WHERE'] = 0.72;
  }

  if (dom.isPointing && isNearForehead) {
    candidateMap['THINK'] = 0.94;
    candidateMap['KNOW'] = 0.88;
    candidateMap['UNDERSTAND'] = 0.82;
  }

  if (dom.isVictory && domTip.y < avgShoulderY + 0.05) {
    candidateMap['SEE'] = 0.95;
    candidateMap['LOOK'] = 0.85;
  }

  if (dom.isILY) {
    candidateMap['LOVE'] = 0.98;
    candidateMap['FRIEND'] = 0.75;
  }

  if (dom.isShaka && isNearTemple) {
    candidateMap['CALL'] = 0.97;
    candidateMap['PHONE'] = 0.90;
  } else if (dom.isShaka) {
    candidateMap['CALL'] = 0.88;
  }

  if (twoHandsPresent && nonDom && dom.isFlatPalm && nonDom.isFlatPalm && isChestCenter && handsDistance > 0.15) {
    candidateMap['WHAT'] = 0.93;
    candidateMap['WHERE'] = 0.80;
  }

  if (twoHandsPresent && nonDom && dom.isFist && nonDom.isFist && handsDistance > 0.20 && isChestCenter) {
    candidateMap['CAR'] = 0.94;
    candidateMap['WORK'] = 0.72;
  }

  if (dom.isIndexPinch && isChestCenter) {
    candidateMap['EMERGENCY'] = 0.89;
    candidateMap['DANGER'] = 0.82;
  }

  if (twoHandsPresent && nonDom && dom.isPointing && nonDom.isPointing && handsDistance < 0.35) {
    candidateMap['PAIN'] = 0.97;
    candidateMap['HELP'] = 0.70;
  } else if (dom.isPointing && isChestCenter && !isNearForehead) {
    candidateMap['PAIN'] = Math.max(candidateMap['PAIN'] ?? 0, 0.90);
  }

  if (dom.isPointing && (isNearForehead || (isNearTemple && domWrist.y < avgShoulderY))) {
    candidateMap['HEADACHE'] = 0.96;
    candidateMap['PAIN'] = Math.max(candidateMap['PAIN'] ?? 0, 0.88);
  }

  if (dom.isFlatPalm && isNearForehead && domWrist.y < normNose.y + 0.08) {
    candidateMap['FEVER'] = 0.96;
    candidateMap['HEADACHE'] = 0.80;
  }

  if (dom.isFist && isNearMouth && !twoHandsPresent) {
    candidateMap['COUGH'] = 0.95;
    candidateMap['COLD'] = 0.80;
  }

  if (twoHandsPresent && nonDom && dom.isFist && nonDom.isFist && handsDistance < 0.35) {
    candidateMap['COLD'] = 0.96;
    candidateMap['COUGH'] = 0.75;
  }

  if (dom.isPointing && dist2D(domTip, normNose) < 0.12) {
    candidateMap['ALLERGY'] = 0.95;
    candidateMap['COLD'] = 0.78;
  }

  if (twoHandsPresent && nonDom && nonDom.isFlatPalm && !dom.isFlatPalm && !dom.isFist && handsDistance < 0.30) {
    candidateMap['MEDICINE'] = 0.96;
    candidateMap['HELP'] = 0.72;
  } else if ((dom.isIndexPinch || dom.isMiddlePinch) && isNearMouth) {
    candidateMap['MEDICINE'] = Math.max(candidateMap['MEDICINE'] ?? 0, 0.94);
  }

  if (twoHandsPresent && nonDom && dom.isFlatPalm && domWrist.y < nonDom.wristPos.y + 0.02 && handsDistance < 0.35) {
    candidateMap['MORNING'] = 0.95;
    candidateMap['HELLO'] = 0.75;
  }

  if (twoHandsPresent && nonDom && domWrist.y >= nonDom.wristPos.y - 0.05 && handsDistance < 0.28) {
    candidateMap['NIGHT'] = 0.94;
    candidateMap['TIME'] = 0.78;
  }

  const entries = Object.entries(candidateMap).sort((a, b) => b[1] - a[1]);

  if (entries.length === 0 || isRestingLow) {
    return restingResult(dom, isRestingLow);
  }

  const [topGloss, topScore] = entries[0];
  const topCandidates: CandidateScore[] = entries.slice(0, 3).map(([gloss, score]) => ({
    gloss,
    score: Math.round(score * 100) / 100,
  }));

  if (topCandidates.length < 3) {
    const fallbacks = ['HELLO', 'HELP', 'PLEASE', 'THANK-YOU', 'YES', 'NO'];
    for (const fb of fallbacks) {
      if (!topCandidates.some((c) => c.gloss === fb)) {
        topCandidates.push({ gloss: fb, score: 0.02 });
        if (topCandidates.length >= 3) break;
      }
    }
  }

  return {
    candidateGloss: topGloss,
    confidence: topScore,
    gestureTag: `${topGloss} (${Math.round(topScore * 100)}%)`,
    topCandidates,
    isResting: false,
  };
}

/**
 * Kinematic Hold Gater:
 * Requires stable detection of the same sign for minimum duration (e.g. 350ms ~ 11 frames)
 * before triggering commit. Once committed, locks until user releases or switches sign.
 */
export class KinematicHoldGater {
  private currentCandidate = 'SEARCHING';
  private holdStartTimestamp = 0;
  private holdFrameCount = 0;
  private minHoldMs: number;
  private minHoldFrames: number;
  private confidenceThreshold: number;
  private lastCommittedGloss = '';
  private isLocked = false;
  private lastReleaseTimestamp = 0;

  constructor(minHoldMs = 380, minHoldFrames = 10, confidenceThreshold = 0.70) {
    this.minHoldMs = minHoldMs;
    this.minHoldFrames = minHoldFrames;
    this.confidenceThreshold = confidenceThreshold;
  }

  public update(
    gloss: string,
    confidence: number,
    isResting: boolean,
    now: number
  ): { shouldCommit: boolean; committedGloss: string | null; holdProgress: number } {
    if (isResting || gloss === 'SEARCHING' || gloss === 'UNKNOWN' || confidence < this.confidenceThreshold) {
      this.currentCandidate = 'SEARCHING';
      this.holdFrameCount = 0;
      this.holdStartTimestamp = 0;

      if (this.isLocked && now - this.lastReleaseTimestamp > 350) {
        this.isLocked = false;
        this.lastCommittedGloss = '';
      }
      this.lastReleaseTimestamp = now;

      return { shouldCommit: false, committedGloss: null, holdProgress: 0 };
    }

    if (gloss !== this.currentCandidate) {
      this.currentCandidate = gloss;
      this.holdStartTimestamp = now;
      this.holdFrameCount = 1;
      if (gloss !== this.lastCommittedGloss) {
        this.isLocked = false;
      }
      return { shouldCommit: false, committedGloss: null, holdProgress: 0.1 };
    }

    this.holdFrameCount++;
    const holdDuration = now - this.holdStartTimestamp;
    const holdProgress = Math.min(1.0, Math.max(this.holdFrameCount / this.minHoldFrames, holdDuration / this.minHoldMs));

    if (this.isLocked && gloss === this.lastCommittedGloss) {
      return { shouldCommit: false, committedGloss: null, holdProgress: 1.0 };
    }

    if (holdDuration >= this.minHoldMs && this.holdFrameCount >= this.minHoldFrames) {
      this.isLocked = true;
      this.lastCommittedGloss = gloss;
      this.lastReleaseTimestamp = now;
      return { shouldCommit: true, committedGloss: gloss, holdProgress: 1.0 };
    }

    return { shouldCommit: false, committedGloss: null, holdProgress };
  }

  public reset(): void {
    this.currentCandidate = 'SEARCHING';
    this.holdStartTimestamp = 0;
    this.holdFrameCount = 0;
    this.lastCommittedGloss = '';
    this.isLocked = false;
    this.lastReleaseTimestamp = 0;
  }
}
