/**
 * Microphone recording as plain data, with no browser or Electron dependency so
 * it can be unit tested. The hidden engine window feeds it 100 ms PCM frames;
 * when the user stops, `finish()` returns a WAV file plus the facts main needs
 * to decide whether the clip is worth sending to a speech-to-text provider.
 */

export const RECORDING_SAMPLE_RATE = 16000;
/** Gemini accepts up to 20 MB inline; 60 s of 16 kHz mono PCM16 is ~1.9 MB, far below it. */
export const MAX_RECORDING_SECONDS = 60;
/** Shorter than this is almost certainly an accidental key press. */
export const MIN_RECORDING_SECONDS = 0.4;
/** RMS (0..1) below which a frame counts as silence. Quiet speech is ~0.01-0.05. */
export const SILENCE_RMS_THRESHOLD = 0.006;

export interface FinishedRecording {
  /** A complete RIFF/WAVE file: PCM16, mono, 16 kHz. */
  wavBytes: Uint8Array;
  durationSeconds: number;
  /** True when no frame rose above the silence threshold (or the clip is too short). */
  isSilentOrTooShort: boolean;
  /** True when we stopped because MAX_RECORDING_SECONDS was reached. */
  wasTruncated: boolean;
}

/** Wraps raw little-endian PCM16 mono samples in a 44-byte WAV header. */
export function encodePcm16Wav(pcmSamples: Int16Array, sampleRate: number): Uint8Array {
  const dataByteLength = pcmSamples.length * 2;
  const wavBytes = new Uint8Array(44 + dataByteLength);
  const view = new DataView(wavBytes.buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index));
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataByteLength, true);

  // Written with explicit little-endian stores so the result doesn't depend on host endianness.
  for (let index = 0; index < pcmSamples.length; index++) {
    view.setInt16(44 + index * 2, pcmSamples[index], true);
  }
  return wavBytes;
}

export class RecordingBuffer {
  private readonly frames: Int16Array[] = [];
  private sampleCount = 0;
  private loudestFrameRms = 0;

  constructor(private readonly sampleRate: number = RECORDING_SAMPLE_RATE) {}

  get durationSeconds(): number {
    return this.sampleCount / this.sampleRate;
  }

  get isFull(): boolean {
    return this.durationSeconds >= MAX_RECORDING_SECONDS;
  }

  /** Adds one frame. Returns false (and drops the frame) once the buffer is full. */
  addFrame(frame: Int16Array, frameRms: number): boolean {
    if (this.isFull) return false;
    this.frames.push(frame);
    this.sampleCount += frame.length;
    this.loudestFrameRms = Math.max(this.loudestFrameRms, frameRms);
    return true;
  }

  finish(): FinishedRecording {
    const allSamples = new Int16Array(this.sampleCount);
    let writeOffset = 0;
    for (const frame of this.frames) {
      allSamples.set(frame, writeOffset);
      writeOffset += frame.length;
    }

    const durationSeconds = this.durationSeconds;
    return {
      wavBytes: encodePcm16Wav(allSamples, this.sampleRate),
      durationSeconds,
      isSilentOrTooShort:
        durationSeconds < MIN_RECORDING_SECONDS || this.loudestFrameRms < SILENCE_RMS_THRESHOLD,
      wasTruncated: this.isFull,
    };
  }
}
