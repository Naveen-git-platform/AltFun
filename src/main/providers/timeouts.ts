/**
 * Combines the caller's cancellation signal with a deadline. Without a deadline a
 * stalled connection would leave the app in "processing" for minutes (the platform
 * default) until the user happened to interrupt.
 */
export function withTimeout(signal: AbortSignal | undefined, milliseconds: number): AbortSignal {
  const deadline = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** Generous because chat streams: a long answer is still well under this. */
export const CHAT_TIMEOUT_MS = 120_000;
export const TRANSCRIBE_TIMEOUT_MS = 45_000;
export const SPEECH_TIMEOUT_MS = 45_000;
