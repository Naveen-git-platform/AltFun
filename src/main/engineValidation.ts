import type { EngineRecordingReady } from "../shared/ipc";

/**
 * A window is never fully trusted, so the clip it reports is checked before
 * main acts on it. Returns null when any field has the wrong type or range.
 */
export function parseRecordingPayload(payload: unknown): EngineRecordingReady | null {
  const candidate = payload as Partial<EngineRecordingReady> | null;
  if (!candidate || typeof candidate !== "object") return null;
  const { sessionId, wavBytes, durationSeconds, isSilentOrTooShort, wasTruncated } = candidate;

  if (typeof sessionId !== "number" || !Number.isInteger(sessionId)) return null;
  if (!(wavBytes instanceof Uint8Array)) return null;
  if (typeof durationSeconds !== "number" || !Number.isFinite(durationSeconds) || durationSeconds < 0) return null;
  if (typeof isSilentOrTooShort !== "boolean" || typeof wasTruncated !== "boolean") return null;
  // 60 s of 16 kHz PCM16 is ~1.9 MB; anything near 16 MB is not a clip we produced.
  if (wavBytes.length > 16 * 1024 * 1024) return null;

  return { sessionId, wavBytes, durationSeconds, isSilentOrTooShort, wasTruncated };
}
