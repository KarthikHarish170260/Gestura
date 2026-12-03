/**
 * Pharmacy Recognition State Machine & Hold Gater
 * Implements Module I exact specification:
 * - 4 States: NO_HAND, DETECTING, CONFIRMED, UNSURE
 * - Default: 10 of 12 consecutive frames > 0.75 confidence rule, 800ms lock
 * - Fast Live Mode (unlockOnSwitch): quick 3-of-6 frame lock with smooth early unlock on sign switch
 * - Top 3 guesses in UNSURE (0.50 - 0.75 confidence)
 */

export type RecognitionState = 'NO_HAND' | 'DETECTING' | 'CONFIRMED' | 'UNSURE';

export interface StateMachineOutput {
  state: RecognitionState;
  userMessage: string;
  confirmedGloss: string | null;
  shouldCommit: boolean;
  holdProgress: number; // 0.0 to 1.0 for circular progress ring
  confidence: number;
  topGuesses: string[];
}

export class PharmacyHoldGater {
  private frameWindow: Array<{ gloss: string; confidence: number; timestamp: number }> = [];
  private windowSize: number;
  private minConfirmFrames: number;
  private confidenceThreshold: number;
  private unsureLowerThreshold: number;
  private lockDurationMs: number;
  private unlockOnSwitch: boolean;
  private repeatCooldownMs: number;

  constructor(
    windowSize = 12,
    minConfirmFrames = 10,
    confidenceThreshold = 0.75,
    unsureLowerThreshold = 0.50,
    lockDurationMs = 800,
    unlockOnSwitch = false,
    repeatCooldownMs = 0
  ) {
    this.windowSize = windowSize;
    this.minConfirmFrames = minConfirmFrames;
    this.confidenceThreshold = confidenceThreshold;
    this.unsureLowerThreshold = unsureLowerThreshold;
    this.lockDurationMs = lockDurationMs;
    this.unlockOnSwitch = unlockOnSwitch;
    this.repeatCooldownMs = repeatCooldownMs;
  }

  private lockStart = 0;
  private lockUntil = 0;
  private lastConfirmedGloss = '';
  private currentState: RecognitionState = 'NO_HAND';

  public getCurrentState(): RecognitionState {
    return this.currentState;
  }

  /**
   * Process a single detection frame
   */
  public update(
    hasHand: boolean,
    candidateGloss: string | null,
    confidence: number,
    topCandidates: string[],
    now: number
  ): StateMachineOutput {
    // 1. Check commit lock (with optional smooth early-unlock when switching sign or dropping hand)
    if (now < this.lockUntil && this.lastConfirmedGloss) {
      const elapsedInLock = now - this.lockStart;
      const handRemoved = !hasHand && elapsedInLock >= 120;
      const switchedSign =
        hasHand &&
        candidateGloss &&
        candidateGloss !== 'SEARCHING' &&
        candidateGloss !== 'NO_HAND' &&
        candidateGloss !== this.lastConfirmedGloss &&
        confidence >= this.confidenceThreshold &&
        elapsedInLock >= 140;

      if (this.unlockOnSwitch && (handRemoved || switchedSign)) {
        this.lockUntil = 0;
        this.lastConfirmedGloss = '';
        this.frameWindow = [];
      } else {
        return {
          state: 'CONFIRMED',
          userMessage: `Got it: ${this.lastConfirmedGloss}`,
          confirmedGloss: this.lastConfirmedGloss,
          shouldCommit: false,
          holdProgress: 1.0,
          confidence: 1.0,
          topGuesses: [],
        };
      }
    }

    // 2. NO_HAND state (also clears repeat guard so releasing hand lets user sign same word intentionally)
    if (!hasHand || !candidateGloss || candidateGloss === 'SEARCHING' || candidateGloss === 'NO_HAND') {
      this.frameWindow = [];
      this.lastConfirmedGloss = '';
      this.currentState = 'NO_HAND';
      return {
        state: 'NO_HAND',
        userMessage: 'Show your hand to the camera',
        confirmedGloss: null,
        shouldCommit: false,
        holdProgress: 0,
        confidence: 0,
        topGuesses: [],
      };
    }

    // 2b. Prevent accidental repeat spam while user continues holding the exact same sign after lock ends
    if (
      this.repeatCooldownMs > 0 &&
      candidateGloss === this.lastConfirmedGloss &&
      now < this.lockStart + this.repeatCooldownMs
    ) {
      this.currentState = 'CONFIRMED';
      return {
        state: 'CONFIRMED',
        userMessage: `Got it: ${this.lastConfirmedGloss}`,
        confirmedGloss: this.lastConfirmedGloss,
        shouldCommit: false,
        holdProgress: 1.0,
        confidence,
        topGuesses: [],
      };
    }

    // 3. Add to sliding window
    this.frameWindow.push({ gloss: candidateGloss, confidence, timestamp: now });
    if (this.frameWindow.length > this.windowSize) {
      this.frameWindow.shift();
    }

    const matchingHighConfFrames = this.frameWindow.filter(
      (f) => f.gloss === candidateGloss && f.confidence >= this.confidenceThreshold
    ).length;

    const holdProgress = Math.min(1.0, matchingHighConfFrames / this.minConfirmFrames);

    // 4. CONFIRMED state
    if (matchingHighConfFrames >= this.minConfirmFrames) {
      this.currentState = 'CONFIRMED';
      this.lastConfirmedGloss = candidateGloss;
      this.lockStart = now;
      this.lockUntil = now + this.lockDurationMs;
      this.frameWindow = [];

      return {
        state: 'CONFIRMED',
        userMessage: `Got it: ${candidateGloss}`,
        confirmedGloss: candidateGloss,
        shouldCommit: true,
        holdProgress: 1.0,
        confidence,
        topGuesses: [],
      };
    }

    // 5. UNSURE state
    if (confidence >= this.unsureLowerThreshold && confidence < this.confidenceThreshold) {
      this.currentState = 'UNSURE';
      const guesses = topCandidates.filter((c) => c !== 'SEARCHING').slice(0, 3);
      return {
        state: 'UNSURE',
        userMessage: 'Not sure - please repeat, or tap a word below',
        confirmedGloss: null,
        shouldCommit: false,
        holdProgress,
        confidence,
        topGuesses: guesses.length > 0 ? guesses : [candidateGloss],
      };
    }

    // 6. DETECTING state
    this.currentState = 'DETECTING';
    return {
      state: 'DETECTING',
      userMessage: 'Hold your sign steady...',
      confirmedGloss: null,
      shouldCommit: false,
      holdProgress,
      confidence,
      topGuesses: [],
    };
  }

  public reset(): void {
    this.frameWindow = [];
    this.lockStart = 0;
    this.lockUntil = 0;
    this.lastConfirmedGloss = '';
    this.currentState = 'NO_HAND';
  }
}
