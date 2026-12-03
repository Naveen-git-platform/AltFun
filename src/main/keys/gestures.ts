/**
 * Turns a stream of "is the chord down?" samples into push-to-talk gestures.
 * Pure: the caller supplies the clock, so every timing rule is unit tested.
 *
 *   hold-start  the chord has been held, alone, for HOLD_MS          -> start listening
 *   hold-end    ...and was then released                             -> stop and send
 *   hold-cancel ...but another key/mouse button was pressed instead  -> stop and discard
 *   double-tap  two quick taps within DOUBLE_TAP_GAP_MS              -> toggle hands-free mode
 *   arm         (optional) the chord has been held, alone, for armMs     -> get the microphone ready early
 *   disarm      ...but it turned out to be a tap, a shortcut, or a reset -> let the microphone go again
 *
 * Why "alone": Alt is also the key for menus and shortcuts (Alt+Tab, Alt+F4).
 * If any other key is pressed while the chord is down, it was a shortcut, not
 * a request to talk, so the whole gesture is abandoned until the chord is released.
 */
export type Gesture = "hold-start" | "hold-end" | "hold-cancel" | "double-tap" | "arm" | "disarm";

export interface GestureTimings {
  /** Held this long, alone, before listening begins. Long enough to ignore a tap or a shortcut. */
  holdMs: number;
  /** A press shorter than this counts as a tap. Must be below holdMs. */
  tapMaxMs: number;
  /** Two taps closer together than this are a double-tap. */
  doubleTapGapMs: number;
  /**
   * Optional. After the chord has been held alone this long (it must be below holdMs) the "arm" gesture
   * fires, so the microphone can open while the hold is still being confirmed. A tap shorter than this
   * never arms. Left out, nothing is ever armed.
   */
  armMs?: number;
}

export const DEFAULT_GESTURE_TIMINGS: GestureTimings = { holdMs: 350, tapMaxMs: 300, doubleTapGapMs: 450 };

export interface KeySample {
  /** Every key of the chord is currently down. */
  chordDown: boolean;
  /** Some key or mouse button outside the chord is down. Only meaningful while chordDown. */
  otherKeyDown: boolean;
}

export class GestureDetector {
  private pressedAt: number | null = null;
  private isHolding = false;
  /** Another key joined the chord: ignore everything until the chord is fully released. */
  private isTainted = false;
  private lastTapReleasedAt: number | null = null;
  /** "arm" was emitted and neither a hold nor a disarm has followed yet. */
  private armed = false;

  constructor(
    private readonly emit: (gesture: Gesture) => void,
    private readonly timings: GestureTimings = DEFAULT_GESTURE_TIMINGS,
  ) {
    if (timings.tapMaxMs >= timings.holdMs) throw new Error("tapMaxMs must be shorter than holdMs");
    if (timings.armMs !== undefined && timings.armMs >= timings.holdMs) throw new Error("armMs must be shorter than holdMs");
  }

  /** True while a hold gesture is in progress (the chord is held and listening has started). */
  get holding(): boolean {
    return this.isHolding;
  }

  update(nowMs: number, sample: KeySample): void {
    if (this.isTainted) {
      if (!sample.chordDown) {
        this.isTainted = false;
        this.lastTapReleasedAt = null;
      }
      return;
    }

    if (!sample.chordDown) {
      this.handleRelease(nowMs);
      return;
    }

    if (sample.otherKeyDown) {
      if (this.isHolding) this.emit("hold-cancel");
      this.disarm();
      this.isTainted = true;
      this.isHolding = false;
      this.pressedAt = null;
      this.lastTapReleasedAt = null;
      return;
    }

    if (this.pressedAt === null) {
      this.pressedAt = nowMs;
    } else if (!this.isHolding && nowMs - this.pressedAt >= this.timings.holdMs) {
      this.isHolding = true;
      this.armed = false; // the armed microphone is now taken over by the recording itself
      this.lastTapReleasedAt = null;
      this.emit("hold-start");
    } else if (
      !this.isHolding &&
      !this.armed &&
      this.timings.armMs !== undefined &&
      nowMs - this.pressedAt >= this.timings.armMs
    ) {
      this.armed = true;
      this.emit("arm");
    }
  }

  /** Emits "disarm" if (and only if) an "arm" is still outstanding. */
  private disarm(): void {
    if (!this.armed) return;
    this.armed = false;
    this.emit("disarm");
  }

  private handleRelease(nowMs: number): void {
    if (this.isHolding) {
      this.isHolding = false;
      this.pressedAt = null;
      this.lastTapReleasedAt = null;
      this.emit("hold-end");
      return;
    }
    if (this.pressedAt === null) return;

    const pressDuration = nowMs - this.pressedAt;
    this.pressedAt = null;

    if (pressDuration > this.timings.tapMaxMs) {
      this.lastTapReleasedAt = null; // too long to be a tap, too short to be a hold
    } else if (this.lastTapReleasedAt !== null && nowMs - this.lastTapReleasedAt <= this.timings.doubleTapGapMs) {
      this.lastTapReleasedAt = null;
      this.emit("double-tap"); // first, so a recording started by it can still take over the armed microphone
    } else {
      this.lastTapReleasedAt = nowMs;
    }
    this.disarm();
  }

  /** Forget everything (used when push-to-talk is paused mid-gesture). */
  reset(): void {
    this.disarm();
    this.pressedAt = null;
    this.isHolding = false;
    this.isTainted = false;
    this.lastTapReleasedAt = null;
  }
}
