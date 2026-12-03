import { encodePcm16Wav } from "../../../shared/recording";

/** Gemini TTS produces 24 kHz mono PCM16 unless the response says otherwise. */
export const GEMINI_TTS_DEFAULT_SAMPLE_RATE = 24000;

const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46]; // "RIFF"

export function looksLikeWav(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && RIFF_MAGIC.every((value, index) => bytes[index] === value);
}

/** Reads the sample rate out of a mime type like "audio/L16;codec=pcm;rate=24000". */
export function sampleRateFromMimeType(mimeType: string | undefined): number {
  const match = /rate=(\d{4,6})/i.exec(mimeType ?? "");
  return match ? Number(match[1]) : GEMINI_TTS_DEFAULT_SAMPLE_RATE;
}

/**
 * Makes sure speech audio is something a browser <audio> element can play.
 * A WAV passes through untouched; raw little-endian PCM16 (what the older
 * generateContent TTS and streaming return) is wrapped in a WAV header; any
 * other container (mp3, ogg...) is passed through with its own mime type.
 */
export function ensurePlayableWav(
  audioBytes: Uint8Array,
  mimeType: string | undefined,
): { audioBytes: Uint8Array; mimeType: string } {
  if (looksLikeWav(audioBytes)) return { audioBytes, mimeType: "audio/wav" };

  // Only wrap what really is raw PCM (or says nothing). A compressed format such as
  // audio/mpeg or audio/ogg is already playable: wrapping it in a PCM header would
  // turn it into loud static that never triggers the fallback voice.
  const isRawPcm = !mimeType || /l16|pcm|raw/i.test(mimeType);
  if (!isRawPcm) return { audioBytes, mimeType };

  // Decode with DataView so the result doesn't depend on host endianness or buffer alignment.
  const sampleCount = Math.floor(audioBytes.length / 2);
  const samples = new Int16Array(sampleCount);
  const view = new DataView(audioBytes.buffer, audioBytes.byteOffset, audioBytes.byteLength);
  for (let index = 0; index < sampleCount; index++) samples[index] = view.getInt16(index * 2, true);

  return { audioBytes: encodePcm16Wav(samples, sampleRateFromMimeType(mimeType)), mimeType: "audio/wav" };
}

export const bytesToBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
export const base64ToBytes = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, "base64"));
