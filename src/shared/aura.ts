import type { VoiceState } from "./ipc";

/**
 * The Siri-style light around the edge of the screen while AltFun listens, thinks and speaks.
 * Pure (no DOM), so how bright it is in each state is unit tested. Colours and motion live in the overlay page's CSS.
 */
const clamp01 = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);

/**
 * Target brightness (0 to 1) of the edge light.
 *  - hidden whenever the buddy is hidden (paused) or this display is not the one the cursor is on;
 *  - listening follows the voice: quiet is a calm glow, speech makes it swell;
 *  - thinking is a steady medium glow, speaking a gentler one.
 */
export function auraTarget(state: VoiceState, microphoneLevel: number, shownHere: boolean): number {
  if (!shownHere) return 0;
  switch (state) {
    case "listening":
      return 0.5 + 0.5 * clamp01(microphoneLevel);
    case "processing":
      return 0.7;
    case "responding":
      return 0.55;
    default:
      return 0;
  }
}

/** One smoothing step toward the target so changes fade instead of jumping. Settles exactly on the target. */
export function easeToward(current: number, target: number, rate = 0.12): number {
  const next = current + (target - current) * rate;
  return Math.abs(next - target) < 0.004 ? target : next;
}
