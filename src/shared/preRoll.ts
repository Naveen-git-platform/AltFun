/**
 * A small rolling buffer of the most recent microphone frames, with no browser dependency so it is unit tested.
 *
 * Why it exists: the microphone is opened when the talk key has been held alone for a moment ("armed"),
 * a little BEFORE the hold is confirmed. Frames that arrive in between are kept here; if the hold is
 * confirmed they become the start of the recording (nothing the user said is lost), and if it turns out
 * to be a tap or a shortcut they are thrown away together with the microphone. They live in memory only
 * and the buffer never holds more than `maxFrames` (about 1.2 s).
 */
export interface BufferedFrame {
  frame: Int16Array;
  rms: number;
}

export class PreRollBuffer {
  private frames: BufferedFrame[] = [];

  constructor(private readonly maxFrames: number) {
    if (!Number.isInteger(maxFrames) || maxFrames < 1) throw new Error("maxFrames must be a positive integer");
  }

  get length(): number {
    return this.frames.length;
  }

  /** Adds a frame; when the buffer is full the oldest frame is dropped. */
  push(frame: Int16Array, rms: number): void {
    this.frames.push({ frame, rms });
    if (this.frames.length > this.maxFrames) this.frames.shift();
  }

  /** Returns every buffered frame, oldest first, and empties the buffer. */
  drain(): BufferedFrame[] {
    const drained = this.frames;
    this.frames = [];
    return drained;
  }

  /** Forgets everything (the samples are zeroed first, so no audio lingers in memory). */
  clear(): void {
    for (const buffered of this.frames) buffered.frame.fill(0);
    this.frames = [];
  }
}
