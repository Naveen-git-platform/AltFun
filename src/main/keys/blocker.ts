import { VK_MENU, type Chord } from "./virtualKeys";

const VK_SPACE = 0x20;
/** Low-level keyboard hook message ids for key releases (WM_KEYUP, WM_SYSKEYUP). */
const KEY_UP_MESSAGES = new Set([0x101, 0x105]);

/** True for a chord like Alt+Space: the one combination Windows reserves for a window's system menu. */
export function chordNeedsSystemMenuBlock(chord: Chord): boolean {
  return chord.keyCodes.includes(VK_SPACE) && chord.keyCodes.includes(VK_MENU);
}

/**
 * The whole decision, kept pure and tiny because it runs inside a system-wide keyboard hook.
 *
 * Why it must also remember the Space it swallowed: a swallowed key never reaches Windows'
 * key-state table, so GetAsyncKeyState(Space) would stay "up" and AltFun's own key reader
 * could never see that Alt+Space is held. The tracker therefore reports Space as held for
 * as long as it is swallowing it, and keeps swallowing until Space is released, so an app
 * never sees half a key press (e.g. a stray release or auto-repeat after Alt came up first).
 */
export class SpaceSwallowTracker {
  private heldByUs = false;

  /** Returns true if this key event must be swallowed (not passed on to the focused app). */
  process(virtualKey: number, isKeyUp: boolean, altIsDown: boolean): boolean {
    if (virtualKey !== VK_SPACE) return false; // every other key passes through untouched
    const swallow = altIsDown || this.heldByUs;
    this.heldByUs = swallow && !isKeyUp;
    return swallow;
  }

  /** True while a swallowed Space is still physically down. */
  get spaceHeld(): boolean {
    return this.heldByUs;
  }

  reset(): void {
    this.heldByUs = false;
  }
}

export interface SystemMenuBlocker {
  /** Starts blocking. Returns false if Windows refused to install the hook. */
  start(): boolean;
  stop(): void;
  readonly isActive: boolean;
  /** True while the blocker is holding a swallowed key down (so the key reader can still "see" it). */
  isVirtualKeyHeld(virtualKey: number): boolean;
}

/**
 * Stops Alt+Space from opening the focused window's system menu, so Alt+Space can be a
 * hotkey. It installs a Windows low-level keyboard hook (through koffi) whose ONLY job is
 * to swallow the Space key while Alt is held. It does not record, log, store or forward
 * any key, it ignores every other key, and it is removed when AltFun is paused or quits.
 *
 * It runs on Electron's main thread, so the callback must stay trivial: a slow hook makes
 * the whole keyboard lag (Windows removes hooks that take more than about 300 ms).
 * Returns null when the native bridge is unavailable.
 */
export function createSystemMenuBlocker(): SystemMenuBlocker | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const kernel32 = koffi.load("kernel32.dll");
    const hookProto = koffi.proto("intptr __stdcall AltFunKeyboardHookProc(int nCode, uintptr wParam, void *lParam)");
    const setWindowsHook = user32.func("void *__stdcall SetWindowsHookExW(int idHook, AltFunKeyboardHookProc *fn, void *hMod, uint32 threadId)");
    const unhookWindowsHook = user32.func("bool __stdcall UnhookWindowsHookEx(void *hook)");
    const callNextHook = user32.func("intptr __stdcall CallNextHookEx(void *hook, int nCode, uintptr wParam, void *lParam)");
    const getAsyncKeyState = user32.func("short __stdcall GetAsyncKeyState(int vKey)");
    const getModuleHandle = kernel32.func("void *__stdcall GetModuleHandleW(void *name)");
    const WH_KEYBOARD_LL = 13;

    const tracker = new SpaceSwallowTracker();
    let hook: unknown = null;
    let callback: unknown = null;

    return {
      get isActive() {
        return hook !== null;
      },
      isVirtualKeyHeld: (virtualKey: number) => virtualKey === VK_SPACE && tracker.spaceHeld,
      start() {
        if (hook !== null) return true;
        callback = koffi.register((nCode: number, wParam: number | bigint, lParam: unknown) => {
          try {
            if (nCode >= 0) {
              const virtualKey = koffi.decode(lParam, "uint32") as number; // first field of KBDLLHOOKSTRUCT
              const isKeyUp = KEY_UP_MESSAGES.has(Number(wParam));
              const altIsDown = (getAsyncKeyState(VK_MENU) & 0x8000) !== 0;
              if (tracker.process(virtualKey, isKeyUp, altIsDown)) return 1;
            }
          } catch {
            // Never let an error escape into the system-wide hook chain.
          }
          return callNextHook(null, nCode, wParam, lParam);
        }, koffi.pointer(hookProto));
        hook = setWindowsHook(WH_KEYBOARD_LL, callback, getModuleHandle(null), 0);
        if (hook === null) {
          koffi.unregister(callback);
          callback = null;
          return false;
        }
        return true;
      },
      stop() {
        if (hook === null) return;
        unhookWindowsHook(hook);
        koffi.unregister(callback);
        hook = null;
        callback = null;
        tracker.reset();
      },
    };
  } catch (error) {
    console.warn(`[altfun] system-menu blocker unavailable: ${String(error)}`);
    return null;
  }
}
