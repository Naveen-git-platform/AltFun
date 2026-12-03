import { GestureDetector, type Gesture, type GestureTimings } from "./gestures";
import { VK_MASK, type Chord } from "./virtualKeys";

/** The only Windows capabilities the controller needs; faked in tests. */
export interface KeyStateReader {
  isDown(virtualKey: number): boolean;
  /** Any key or mouse button down that is not in `ignore`. */
  anyOtherDown(ignore: ReadonlySet<number>): boolean;
  /** Inject one harmless key press so a lone Alt/Win release doesn't open a menu / the Start menu. */
  sendMaskKey(): void;
}

const POLL_INTERVAL_MS = 15;
/** Wait this long (alone) before masking, so a quick Alt+Tab isn't touched at all. */
const MASK_AFTER_MS = 40;

const MOUSE_BUTTONS = [0x01, 0x02, 0x04, 0x05, 0x06];

/**
 * Windows reader built on user32's GetAsyncKeyState via koffi (prebuilt, no
 * compiler needed). Polling reads key STATE, which is what hold-to-talk needs and
 * what Electron's globalShortcut cannot give (it reports key-down only).
 * Returns null when the native bridge can't load, so the app can fall back.
 */
export function createWindowsKeyReader(
  /** Keys the system-menu blocker is holding down on our behalf: Windows never sees them, so we add them back. */
  heldBySwallower: (virtualKey: number) => boolean = () => false,
): KeyStateReader | null {
  try {
    // Loaded lazily: koffi is a native module and must never be imported by tests or non-Windows code.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const getAsyncKeyState = user32.func("short __stdcall GetAsyncKeyState(int vKey)");
    const keybdEvent = user32.func("void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr dwExtraInfo)");
    const KEYEVENTF_KEYUP = 0x0002;

    const down = (code: number) => (getAsyncKeyState(code) & 0x8000) !== 0 || heldBySwallower(code);
    return {
      isDown: down,
      anyOtherDown(ignore) {
        for (const button of MOUSE_BUTTONS) if (!ignore.has(button) && down(button)) return true;
        for (let code = 0x08; code <= 0xfe; code++) {
          if (code === VK_MASK || ignore.has(code)) continue;
          if (down(code)) return true;
        }
        return false;
      },
      sendMaskKey() {
        keybdEvent(VK_MASK, 0, 0, 0);
        keybdEvent(VK_MASK, 0, KEYEVENTF_KEYUP, 0);
      },
    };
  } catch (error) {
    console.warn(`[altfun] keyboard state reader unavailable: ${String(error)}`);
    return null;
  }
}

export interface KeyboardHandlers {
  onGesture(gesture: Gesture): void;
}

/**
 * Polls the keyboard and feeds the gesture detector. Cheap while idle (one
 * state read per chord key); scans every key only while the chord is down.
 */
export class KeyboardController {
  private timer: NodeJS.Timeout | null = null;
  private readonly detector: GestureDetector;
  private chordDownSince: number | null = null;
  private maskSent = false;

  constructor(
    private readonly chord: Chord,
    private readonly reader: KeyStateReader,
    handlers: KeyboardHandlers,
    timings?: GestureTimings,
    private readonly now: () => number = Date.now,
  ) {
    this.detector = new GestureDetector((gesture) => handlers.onGesture(gesture), timings);
  }

  get isRunning(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), POLL_INTERVAL_MS);
  }

  /** Stops polling. A hold in progress is cancelled so listening can't stay on. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.detector.holding) this.emitCancelAndReset();
    else this.detector.reset();
    this.chordDownSince = null;
    this.maskSent = false;
  }

  private emitCancelAndReset(): void {
    // Detector has no public "cancel": feed it the foreign key that ends a hold.
    this.detector.update(this.now(), { chordDown: true, otherKeyDown: true });
    this.detector.reset();
  }

  /** One poll. Exposed for tests; the interval calls it. */
  tick(): void {
    const nowMs = this.now();
    const chordDown = this.chord.keyCodes.every((code) => this.reader.isDown(code));
    const otherKeyDown = chordDown ? this.reader.anyOtherDown(this.chord.ownCodes) : false;

    if (chordDown) {
      this.chordDownSince ??= nowMs;
      if (
        this.chord.needsMenuMask &&
        !otherKeyDown &&
        !this.maskSent &&
        nowMs - this.chordDownSince >= MASK_AFTER_MS
      ) {
        this.maskSent = true;
        this.reader.sendMaskKey();
      }
    } else {
      this.chordDownSince = null;
      this.maskSent = false;
    }

    this.detector.update(nowMs, { chordDown, otherKeyDown });
  }
}
