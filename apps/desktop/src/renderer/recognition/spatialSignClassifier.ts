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
 * Euclidean distance squared in normalized space
 */
function distSq(p1: { x: number; y: number; z?: number }, p2: { x: number; y: number; z?: number }): number {
  const dx = p1.x - p2.x;
  const dy = p1.y - p2.y;
  const dz = (p1.z ?? 0) - (p2.z ?? 0);
  return dx * dx + dy * dy + dz * dz;
}

function dist(p1: { x: number; y: number; z?: number }, p2: { x: number; y: number; z?: number }): number {
  return Math.sqrt(distSq(p1, p2));
}

/**
 * 3D cosine of angle between segment (a -> b) and (b -> c).
 * Near +1.0 when straight, <= 0 when curled.
 */
function segmentCosine(
  a: { x: number; y: number; z?: number },
  b: { x: number; y: number; z?: number },
  c: { x: number; y: number; z?: number }
): number {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v1z = (b.z ?? 0) - (a.z ?? 0);
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const v2z = (c.z ?? 0) - (b.z ?? 0);

  const len1 = Math.sqrt(v1x * v1x + v1y * v1y + v1z * v1z);
  const len2 = Math.sqrt(v2x * v2x + v2y * v2y + v2z * v2z);
  if (len1 < 1e-6 || len2 < 1e-6) return 1.0;

  return (v1x * v2x + v1y * v2y + v1z * v2z) / (len1 * len2);
}

/**
 * Check if a non-thumb finger (MCP, PIP, DIP, TIP) is genuinely extended
 * using both wrist-radial distance and joint straightness angle.
 */
function isFingerExtended(
  wrist: RawLandmark,
  mcp: RawLandmark,
  pip: RawLandmark,
  tip: RawLandmark
): boolean {
  const wristToTip = distSq(tip, wrist);
  const wristToPip = distSq(pip, wrist);
  const wristToMcp = distSq(mcp, wrist);
  const cosBend = segmentCosine(mcp, pip, tip);

  // Extended if tip is clearly further from wrist than PIP and not sharply bent back
  if (wristToTip > wristToPip * 1.18 && wristToTip > wristToMcp * 1.35 && cosBend > -0.05) {
    return true;
  }
  // Handle foreshortened straight fingers pointing toward camera via straightness
  if (wristToTip > wristToPip * 1.06 && cosBend > 0.55) {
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
  const thumbTip = lm[4];
  const indexMcp = lm[5];
  const indexTip = lm[8];
  const middleMcp = lm[9];
  const middleTip = lm[12];
  const ringTip = lm[16];
  const pinkyMcp = lm[17];
  const pinkyTip = lm[20];

  const palmScale = Math.max(0.03, dist(wrist, middleMcp));
  const palmCenterPos = {
    x: (wrist.x + middleMcp.x) * 0.5,
    y: (wrist.y + middleMcp.y) * 0.5,
    z: ((wrist.z ?? 0) + (middleMcp.z ?? 0)) * 0.5,
  };

  // Scale-invariant thumb check: must extend away from both wrist/MCP and across-palm pinky knuckle
  const thumbRadial = distSq(thumbTip, wrist) > distSq(lm[2], wrist) * 1.15;
  const thumbSpread = dist(thumbTip, indexMcp) / palmScale > 0.52 || dist(thumbTip, pinkyMcp) / palmScale > 0.82;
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

  // Scale-invariant pinch (works whether close or far from webcam)
  const isIndexPinch =
    dist(thumbTip, indexTip) / palmScale < 0.42 || distSq(thumbTip, indexTip) < 0.004;
  const isMiddlePinch =
    dist(thumbTip, middleTip) / palmScale < 0.42 || distSq(thumbTip, middleTip) < 0.004;

  const isFist =
    openCount === 0 ||
    (openCount === 1 && isThumbExt && dist(indexTip, indexMcp) / palmScale < 0.72);

  const isWHand = isIndexExt && isMiddleExt && isRingExt && !isPinkyExt;
  const isFlatPalm = openCount >= 5 || (openCount === 4 && isPinkyExt && !isWHand);
  const isVictory = openCount === 2 && isIndexExt && isMiddleExt && !isRingExt && !isPinkyExt;
  const isILY = openCount === 3 && isThumbExt && isIndexExt && isPinkyExt && !isMiddleExt && !isRingExt;
  const isShaka = openCount === 2 && isThumbExt && isPinkyExt && !isIndexExt && !isMiddleExt && !isRingExt;
  const isPointing = !isMiddleExt && !isRingExt && !isPinkyExt && isIndexExt;

  const isThumbUp =
    isThumbExt &&
    !isIndexExt &&
    !isMiddleExt &&
    !isRingExt &&
    !isPinkyExt &&
    thumbTip.y < wrist.y - 0.04;

  const isThumbDown =
    isThumbExt &&
    !isIndexExt &&
    !isMiddleExt &&
    !isRingExt &&
    !isPinkyExt &&
    thumbTip.y > wrist.y + 0.04;

  // Curved C-hand / cupped hand (not clenched fist, not flat palm, fingers relaxed/cupped)
  const indexSpan = dist(indexTip, wrist) / palmScale;
  const middleSpan = dist(middleTip, wrist) / palmScale;
  const isCurvedHand =
    !isFlatPalm &&
    !isWHand &&
    !isPointing &&
    !isThumbUp &&
    !isThumbDown &&
    (isFist || (indexSpan < 1.55 && middleSpan < 1.55));

  const isHorizontalPalm = Math.abs(middleMcp.x - wrist.x) > Math.abs(middleMcp.y - wrist.y) * 1.05;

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
  let chestCenter = { x: 0.5, y: 0.55, z: 0 };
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
      shoulderDist = Math.max(0.15, dist(leftShoulder, rightShoulder));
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

  const isNearTemple = domWrist.y < avgShoulderY && Math.abs(domWrist.x - normNose.x) > 0.12 * shoulderDist;
  const isNearMouth =
    domWrist.y < avgShoulderY + 0.06 &&
    (dist(domTip, normMouth) < 0.15 || dist(domWrist, normMouth) < 0.17 || dist(domPalm, normMouth) < 0.15);
  const isNearForehead =
    Math.abs(domPalm.x - normNose.x) < 0.18 &&
    ((domTip.y < normNose.y + 0.03 && (dist(domTip, normNose) < 0.25 || dist(domPalm, normNose) < 0.20)) ||
      domPalm.y < normNose.y + 0.03);
  const isChestCenter =
    domWrist.y >= avgShoulderY - 0.02 &&
    domWrist.y <= avgShoulderY + 0.34 &&
    Math.abs(domWrist.x - normChest.x) < 0.24;
  const isRestingLow = domWrist.y > avgShoulderY + 0.36;

  const twoHandsPresent = nonDom !== null && nonDomWrist !== null;
  const handsDistance = twoHandsPresent && nonDomWrist ? dist(domWrist, nonDomWrist) : 999.0;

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
 * anatomical zones, handshapes, two-hand geometry, and optional wrist velocity.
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
    avgShoulderY,
    shoulderDist,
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

  const noseHorizOffset = Math.abs(domTip.x - normNose.x);
  const lateralOffset = Math.abs(domWrist.x - normNose.x);

  // 1. WATER: "W" handshape (index, middle, ring extended; pinky curled)
  if (dom.isWHand || (dom.isIndexExt && dom.isMiddleExt && dom.isRingExt && !dom.isPinkyExt)) {
    boost('WATER', isNearMouth ? 0.98 : 0.93);
  } else if (dom.openCount === 3 && !dom.isPinkyExt && isNearMouth) {
    boost('WATER', 0.90);
  }

  // 2. FEVER: Flat palm pressed high & centered on forehead (above nose/eye line)
  if (dom.isFlatPalm && isNearForehead && noseHorizOffset < 0.20 * (shoulderDist / 0.30) + 0.05) {
    boost('FEVER', domWrist.y < normNose.y + 0.12 ? 0.97 : 0.91);
    boost('HEADACHE', 0.62);
  }

  // 3. HELLO: Flat open palm raised lateral to temple/head (above shoulder line)
  if (dom.isFlatPalm && isNearTemple && domWrist.y < avgShoulderY + 0.04) {
    const waveBoost = kinematics && kinematics.oscillationX > 0.012 ? 0.03 : 0;
    // If hand is clearly lateral from center nose, HELLO beats FEVER
    const lateralScore = lateralOffset > 0.18 * shoulderDist ? 0.95 + waveBoost : 0.84;
    boost('HELLO', lateralScore);
  }

  // 4. THANK-YOU: Single-hand flat open palm at chin/mouth (below forehead, raised above chest)
  if (
    !twoHandsPresent &&
    dom.isFlatPalm &&
    !isNearForehead &&
    domWrist.y < avgShoulderY + 0.04 &&
    (isNearMouth || (domTip.y >= normNose.y && domTip.y < avgShoulderY + 0.04 && lateralOffset < 0.19))
  ) {
    const forwardSweepBoost = kinematics && kinematics.dy > 0.01 ? 0.02 : 0;
    boost('THANK-YOU', 0.95 + forwardSweepBoost);
  }

  // 5. HEADACHE: Index finger (or 2 fingers) pointing near temple or forehead
  if ((dom.isPointing || dom.isVictory) && (isNearForehead || (isNearTemple && domWrist.y < avgShoulderY + 0.03))) {
    boost('HEADACHE', 0.96);
    boost('PAIN', 0.68);
  }

  // 6. ALLERGY: Index finger raised touching/near nose OR scratching across non-dominant forearm/palm
  if (dom.isPointing && domWrist.y < avgShoulderY + 0.04 && dist(domTip, normNose) < 0.14 && !isNearForehead) {
    boost('ALLERGY', 0.95);
    boost('COLD', 0.64);
  }
  if (twoHandsPresent && nonDom && dom.isPointing && (nonDom.isFlatPalm || nonDom.isHorizontalPalm) && handsDistance < 0.34) {
    boost('ALLERGY', 0.93);
    boost('MEDICINE', 0.68);
  }

  // 7. PAIN: Two index fingers pointing toward each other OR single index pointing at chest/stomach
  if (twoHandsPresent && nonDom && dom.isPointing && nonDom.isPointing && handsDistance < 0.42) {
    boost('PAIN', 0.97);
  } else if (dom.isPointing && isChestCenter && domWrist.y >= avgShoulderY + 0.04) {
    boost('PAIN', 0.94);
  }

  // 8. COUGH: Single-hand fist or curved C-hand over mouth / lower face / upper throat
  if (!twoHandsPresent && (dom.isFist || dom.isCurvedHand) && !dom.isFlatPalm && !dom.isWHand && !dom.isThumbUp && !dom.isThumbDown) {
    if (isNearMouth || (domPalm.y < avgShoulderY + 0.08 && Math.abs(domPalm.x - normNose.x) < 0.18)) {
      boost('COUGH', 0.95);
      boost('COLD', 0.65);
    }
  }

  // 9. COLD: Two fists (or tightly curled hands) shivering in front of chest
  if (twoHandsPresent && nonDom && (dom.isFist || dom.openCount <= 1) && (nonDom.isFist || nonDom.openCount <= 1) && handsDistance < 0.44) {
    const shiverBoost = kinematics && kinematics.speed > 0.015 ? 0.02 : 0;
    boost('COLD', 0.96 + shiverBoost);
    boost('COUGH', 0.60);
  }

  // 10. HELP: Two hands: non-dominant flat palm + dominant fist or thumbs-up resting on top
  if (twoHandsPresent && nonDom && nonDomWrist && handsDistance < 0.34) {
    if (nonDom.isFlatPalm && (dom.isFist || dom.isThumbUp) && domWrist.y <= nonDomWrist.y + 0.07) {
      boost('HELP', 0.98);
    }
  }

  // 11. MEDICINE: Non-dominant flat palm + dominant pinch/curved/middle-tap (not fist, not flat palm)
  if (twoHandsPresent && nonDom && handsDistance < 0.34) {
    if (nonDom.isFlatPalm && !dom.isFlatPalm && !dom.isFist && !dom.isThumbUp && !dom.isWHand) {
      boost('MEDICINE', 0.96);
      boost('HELP', 0.64);
    }
  }
  if ((dom.isIndexPinch || dom.isMiddlePinch) && isNearMouth && !twoHandsPresent) {
    boost('MEDICINE', 0.92);
  }

  // 12. MORNING: Non-dominant flat/horizontal base + dominant open flat palm rising/positioned cleanly above
  if (twoHandsPresent && nonDom && nonDomWrist && handsDistance < 0.42) {
    const baseFlat = nonDom.isFlatPalm || nonDom.isHorizontalPalm;
    const risingUp = kinematics && kinematics.dy < -0.01;
    if (baseFlat && dom.isFlatPalm && (domWrist.y < nonDomWrist.y - 0.01 || risingUp)) {
      boost('MORNING', 0.96);
      boost('NIGHT', 0.62);
    }
  }

  // 13. NIGHT: Non-dominant flat/horizontal base + dominant curved/angled palm draping over wrist
  if (twoHandsPresent && nonDom && nonDomWrist && handsDistance < 0.34) {
    const baseFlat = nonDom.isFlatPalm || nonDom.isHorizontalPalm;
    const droppingDown = kinematics && kinematics.dy > 0.01;
    const handOverWrist = domWrist.y >= nonDomWrist.y - 0.03 && domTip.y >= nonDomWrist.y - 0.03;
    if (
      baseFlat &&
      !dom.isFist &&
      !dom.isPointing &&
      !dom.isWHand &&
      (dom.isCurvedHand || handOverWrist || droppingDown)
    ) {
      boost('NIGHT', dom.isCurvedHand || domWrist.y >= nonDomWrist.y ? 0.95 : 0.89);
    }
  }

  // 14. YES: Single-hand Thumbs-Up (not resting low) OR nodding fist at shoulder/chest height away from mouth
  if (!twoHandsPresent) {
    if (dom.isThumbUp) {
      boost('YES', 0.96);
    } else if (dom.isFist && !isNearMouth && domWrist.y < avgShoulderY + 0.25) {
      const nodBoost = kinematics && kinematics.oscillationY > 0.012 ? 0.06 : 0;
      boost('YES', 0.86 + nodBoost);
    }
  }

  // 15. NO: Single-hand Thumbs-Down OR index+middle+thumb pinch away from mouth/chest OR wagging index
  if (!twoHandsPresent) {
    if (dom.isThumbDown) {
      boost('NO', 0.95);
    } else if ((dom.isIndexPinch || dom.isMiddlePinch) && !isNearMouth) {
      boost('NO', 0.92);
    } else if (dom.isPointing && !isChestCenter && !isNearForehead && !isNearTemple && dist(domTip, normNose) >= 0.14) {
      const wagBoost = kinematics && kinematics.oscillationX > 0.012 ? 0.04 : 0;
      boost('NO', 0.88 + wagBoost);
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

  // -------------------------------------------------------------
  // RULE-BASED ANATOMICAL & SPATIAL CLASSIFICATION
  // -------------------------------------------------------------
  const candidateMap: Record<string, number> = {};

  // 1. HELLO / GREETING:
  if (dom.isFlatPalm && isNearTemple && domWrist.y < avgShoulderY) {
    candidateMap['HELLO'] = 0.95;
    candidateMap['GOODBYE'] = 0.82;
  }

  // 2. GOODBYE:
  if (dom.isFlatPalm && domWrist.y < avgShoulderY - 0.05 && Math.abs(domWrist.x - normNose.x) > 0.2) {
    candidateMap['GOODBYE'] = Math.max(candidateMap['GOODBYE'] ?? 0, 0.92);
    candidateMap['HELLO'] = Math.max(candidateMap['HELLO'] ?? 0, 0.88);
  }

  // 3. THANK-YOU:
  if (dom.isFlatPalm && (isNearMouth || (domTip.y < avgShoulderY && domWrist.y < avgShoulderY + 0.10 && !isNearTemple))) {
    candidateMap['THANK-YOU'] = 0.95;
    candidateMap['GOOD'] = 0.85;
  }

  // 4. PLEASE:
  if (dom.isFlatPalm && isChestCenter && !isNearTemple && !isNearMouth) {
    candidateMap['PLEASE'] = 0.93;
    candidateMap['SAFE'] = 0.78;
  }

  // 5. SORRY:
  if (dom.isFist && isChestCenter) {
    candidateMap['SORRY'] = 0.94;
    candidateMap['FEEL'] = 0.76;
  }

  // 6. WATER:
  if (dom.isWHand || (dom.isIndexExt && dom.isMiddleExt && dom.isRingExt && !dom.isPinkyExt)) {
    candidateMap['WATER'] = 0.98;
    candidateMap['FOOD'] = 0.70;
  } else if (dom.openCount === 3 && isNearMouth) {
    candidateMap['WATER'] = 0.95;
  }

  // 7. FOOD / EAT:
  if ((dom.isIndexPinch || dom.isMiddlePinch) && isNearMouth) {
    candidateMap['FOOD'] = 0.95;
    candidateMap['WATER'] = 0.72;
  }

  // 8. HELP:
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

  // 9. TIME:
  if (twoHandsPresent && nonDom && dom.isPointing && handsDistance < 0.18) {
    candidateMap['TIME'] = 0.96;
    candidateMap['DOCTOR'] = 0.82;
  }

  // 10. DOCTOR:
  if (twoHandsPresent && nonDom && (dom.isVictory || dom.openCount === 2) && handsDistance < 0.18) {
    candidateMap['DOCTOR'] = 0.95;
    candidateMap['HOSPITAL'] = 0.82;
  }

  // 11. YES:
  if (dom.openCount === 1 && dom.isThumbExt && dom.thumbTipPos.y < dom.wristPos.y) {
    if (!isRestingLow) {
      candidateMap['YES'] = 0.95;
      candidateMap['GOOD'] = 0.91;
    }
  }

  // 12. NO:
  if (dom.openCount === 1 && dom.isThumbExt && dom.thumbTipPos.y > dom.wristPos.y + 0.04) {
    candidateMap['NO'] = 0.94;
    candidateMap['BAD'] = 0.92;
  }

  // 13. I / ME:
  if (dom.isPointing && isChestCenter) {
    candidateMap['I'] = 0.95;
    candidateMap['YOU'] = 0.65;
  }

  // 14. YOU:
  if (dom.isPointing && !isChestCenter && domTip.y > avgShoulderY) {
    candidateMap['YOU'] = 0.94;
    candidateMap['WHERE'] = 0.72;
  }

  // 15. THINK / KNOW / UNDERSTAND:
  if (dom.isPointing && isNearForehead) {
    candidateMap['THINK'] = 0.94;
    candidateMap['KNOW'] = 0.88;
    candidateMap['UNDERSTAND'] = 0.82;
  }

  // 16. SEE:
  if (dom.isVictory && domTip.y < avgShoulderY + 0.05) {
    candidateMap['SEE'] = 0.95;
    candidateMap['LOOK'] = 0.85;
  }

  // 17. LOVE:
  if (dom.isILY) {
    candidateMap['LOVE'] = 0.98;
    candidateMap['FRIEND'] = 0.75;
  }

  // 18. CALL:
  if (dom.isShaka && isNearTemple) {
    candidateMap['CALL'] = 0.97;
    candidateMap['PHONE'] = 0.90;
  } else if (dom.isShaka) {
    candidateMap['CALL'] = 0.88;
  }

  // 19. WHAT:
  if (twoHandsPresent && nonDom && dom.isFlatPalm && nonDom.isFlatPalm && isChestCenter && handsDistance > 0.15) {
    candidateMap['WHAT'] = 0.93;
    candidateMap['WHERE'] = 0.80;
  }

  // 20. CAR:
  if (twoHandsPresent && nonDom && dom.isFist && nonDom.isFist && handsDistance > 0.20 && isChestCenter) {
    candidateMap['CAR'] = 0.94;
    candidateMap['WORK'] = 0.72;
  }

  // 21. EMERGENCY:
  if (dom.isIndexPinch && isChestCenter) {
    candidateMap['EMERGENCY'] = 0.89;
    candidateMap['DANGER'] = 0.82;
  }

  // 22-30. Pharmacy rules inside general classifier as secondary fallback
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

  if (dom.isPointing && dist(domTip, normNose) < 0.12) {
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
