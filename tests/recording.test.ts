import { describe, expect, it } from "vitest";
import {
  MAX_RECORDING_SECONDS,
  RECORDING_SAMPLE_RATE,
  RecordingBuffer,
  encodePcm16Wav,
} from "../src/shared/recording";

const frameOf = (value: number, length = RECORDING_SAMPLE_RATE / 10) => new Int16Array(length).fill(value);
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.slice(start, start + length));

describe("encodePcm16Wav", () => {
  it("writes a valid 44-byte RIFF/WAVE header for PCM16 mono", () => {
    const wav = encodePcm16Wav(new Int16Array([0, 1, -1, 32767, -32768]), 16000);
    const view = new DataView(wav.buffer);

    expect(wav.length).toBe(44 + 5 * 2);
    expect(ascii(wav, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(wav.length - 8);
    expect(ascii(wav, 8, 4)).toBe("WAVE");
    expect(ascii(wav, 12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000); // byte rate
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(ascii(wav, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(10);
  });

  it("stores samples little-endian, including extremes", () => {
    const wav = encodePcm16Wav(new Int16Array([1, -2, 32767, -32768]), 8000);
    const view = new DataView(wav.buffer);
    expect([44, 46, 48, 50].map((offset) => view.getInt16(offset, true))).toEqual([1, -2, 32767, -32768]);
  });

  it("produces a header-only file for no samples", () => {
    expect(encodePcm16Wav(new Int16Array(0), 16000).length).toBe(44);
  });
});

describe("RecordingBuffer", () => {
  it("accumulates frames and reports duration", () => {
    const buffer = new RecordingBuffer();
    for (let index = 0; index < 10; index++) buffer.addFrame(frameOf(1000), 0.05);
    const finished = buffer.finish();
    expect(finished.durationSeconds).toBeCloseTo(1.0);
    expect(finished.isSilentOrTooShort).toBe(false);
    expect(finished.wasTruncated).toBe(false);
    expect(finished.wavBytes.length).toBe(44 + 16000 * 2);
  });

  it("flags a clip with no loud frame as silent", () => {
    const buffer = new RecordingBuffer();
    for (let index = 0; index < 20; index++) buffer.addFrame(frameOf(0), 0.001);
    expect(buffer.finish().isSilentOrTooShort).toBe(true);
  });

  it("flags an accidental tap (too short) even if loud", () => {
    const buffer = new RecordingBuffer();
    buffer.addFrame(frameOf(5000), 0.3); // 0.1 s
    expect(buffer.finish().isSilentOrTooShort).toBe(true);
  });

  it("one loud frame among silence is enough to count as speech", () => {
    const buffer = new RecordingBuffer();
    for (let index = 0; index < 9; index++) buffer.addFrame(frameOf(0), 0.0005);
    buffer.addFrame(frameOf(4000), 0.04);
    expect(buffer.finish().isSilentOrTooShort).toBe(false);
  });

  it("stops accepting frames at the length cap and says it truncated", () => {
    const buffer = new RecordingBuffer();
    const framesToFill = MAX_RECORDING_SECONDS * 10;
    for (let index = 0; index < framesToFill; index++) expect(buffer.addFrame(frameOf(100), 0.05)).toBe(true);
    expect(buffer.isFull).toBe(true);
    expect(buffer.addFrame(frameOf(100), 0.05)).toBe(false);

    const finished = buffer.finish();
    expect(finished.wasTruncated).toBe(true);
    expect(finished.durationSeconds).toBeCloseTo(MAX_RECORDING_SECONDS);
    // Comfortably under Gemini's 20 MB inline-request limit even after base64 (x4/3).
    expect((finished.wavBytes.length * 4) / 3).toBeLessThan(20 * 1024 * 1024);
  });
});
