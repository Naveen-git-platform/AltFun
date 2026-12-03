import type { HotkeyId } from "../../shared/ipc";
import { chordNeedsSystemMenuBlock, type SystemMenuBlocker } from "./blocker";
import { DEFAULT_GESTURE_TIMINGS, type Gesture, type GestureTimings } from "./gestures";
import { KeyboardController, type KeyStateReader } from "./keyboard";
import { parseChord } from "./virtualKeys";

export interface HotkeyManagerDeps {
  keyReader: KeyStateReader;
  onTalkGesture(gesture: Gesture): void;
  onAskGesture(gesture: Gesture): void;
  /** The pause shortcut was pressed. */
  onPauseKey(): void;
  /** Starts the Alt+Space swallower; null when it cannot be created. */
  createBlocker(): SystemMenuBlocker | null;
  reportProblem(message: string): void;
}

/** A two-key chord pressed together is deliberate, so start quickly (a hold must still beat a tap). */
const QUICK_TIMINGS: GestureTimings = { holdMs: 120, tapMaxMs: 100, doubleTapGapMs: 300 };
/** Open the microphone once the talk key has been held alone for 150 ms, before the hold is confirmed (issue #3). */
const TALK_TIMINGS: GestureTimings = { ...DEFAULT_GESTURE_TIMINGS, armMs: 150 };

/**
 * Owns the keyboard watchers for the three shortcuts and can replace them while the app runs, so a
 * shortcut changed in the panel takes effect at once.
 *
 * While AltFun is paused, talk and ask are switched off completely (nothing may react to the keyboard);
 * the pause shortcut keeps running so it can resume.
 */
export class HotkeyManager {
  private talk: KeyboardController | null = null;
  private ask: KeyboardController | null = null;
  private pause: KeyboardController | null = null;
  private blocker: SystemMenuBlocker | null = null;
  private paused = false;
  private readonly labels: Record<HotkeyId, string | null> = { talk: null, ask: null, pause: null };

  constructor(private readonly deps: HotkeyManagerDeps) {}

  /** True when the talk shortcut is being watched (otherwise the app falls back to a toggle shortcut). */
  get hasTalk(): boolean {
    return this.talk !== null;
  }

  /** Display text of each shortcut (for example "Alt"), or null when it is off or invalid. */
  label(id: HotkeyId): string | null {
    return this.labels[id];
  }

  /** The Alt+Space swallower reports Space as held; the key reader needs to ask it. */
  isVirtualKeyHeld(virtualKey: number): boolean {
    return this.blocker?.isVirtualKeyHeld(virtualKey) ?? false;
  }

  /** Replaces all watchers with ones for `bindings` (empty text = that shortcut is off). */
  apply(bindings: Record<HotkeyId, string>, paused: boolean): void {
    this.stopAll();
    this.paused = paused;

    this.talk = this.build("talk", bindings.talk, this.deps.onTalkGesture, TALK_TIMINGS);
    this.ask = this.build("ask", bindings.ask, this.deps.onAskGesture, QUICK_TIMINGS);
    if (this.ask && bindings.ask && chordNeedsSystemMenuBlock(parseChord(bindings.ask))) {
      // Alt+Space would otherwise open the focused window's system menu on every press.
      this.blocker = this.deps.createBlocker();
      if (!this.blocker) {
        this.deps.reportProblem("Alt+Space may open a window menu: the keyboard blocker could not start. Choose another shortcut for Circle and ask in the panel.");
      }
    }
    this.pause = this.build("pause", bindings.pause, (gesture) => {
      if (gesture === "hold-start") this.deps.onPauseKey();
    }, QUICK_TIMINGS);

    if (!paused) {
      this.talk?.start();
      this.ask?.start();
      this.blocker?.start();
    }
    this.pause?.start(); // stays on while paused so the same shortcut can resume
  }

  /** Pausing switches talk and ask off completely; resuming switches them back on. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.talk?.stop();
      this.ask?.stop();
      this.blocker?.stop();
    } else {
      this.talk?.start();
      this.ask?.start();
      this.blocker?.start();
    }
  }

  get isPaused(): boolean {
    return this.paused;
  }

  stopAll(): void {
    this.talk?.stop();
    this.ask?.stop();
    this.pause?.stop();
    this.blocker?.stop();
    this.talk = this.ask = this.pause = null;
    this.blocker = null;
    this.labels.talk = this.labels.ask = this.labels.pause = null;
  }

  private build(id: HotkeyId, text: string, onGesture: (gesture: Gesture) => void, timings: GestureTimings): KeyboardController | null {
    if (text.trim() === "") return null;
    try {
      const chord = parseChord(text);
      this.labels[id] = chord.label;
      return new KeyboardController(chord, this.deps.keyReader, { onGesture }, timings);
    } catch (error) {
      this.deps.reportProblem(`The ${id} shortcut "${text}" is invalid: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}
