/**
 * A holder for screenshots that must never outlive their purpose.
 *
 * The promise to the user: screenshots and cutouts are kept in MEMORY only, are
 * never written to disk by AltFun, and are discarded as soon as the answer has been
 * produced. This class is the one place that enforces the "discarded" half:
 *
 *  - every buffer we own is registered here;
 *  - `wipe()` overwrites each with zeros, then forgets it;
 *  - a safety timer wipes everything anyway if a flow is abandoned half-way.
 *
 * Honest limits: zeroing covers the buffers WE allocated. JavaScript strings (the
 * base64 sent to the provider) cannot be overwritten, only released for garbage
 * collection, and memory owned by Chromium's own image objects is outside our reach.
 * What is guaranteed is: nothing is saved to a file, and nothing is kept in a long-lived reference.
 */
export class TemporaryImages {
  private readonly buffers = new Set<Buffer>();
  private expiryTimer: NodeJS.Timeout | null = null;

  /** Registers a buffer so it will be zeroed on wipe(). Returns the same buffer. */
  hold(buffer: Buffer): Buffer {
    this.buffers.add(buffer);
    return buffer;
  }

  get heldCount(): number {
    return this.buffers.size;
  }

  /** Wipes everything after `milliseconds` unless wipe() happens first. Safety net, not the main path. */
  wipeAfter(milliseconds: number): void {
    this.clearTimer();
    this.expiryTimer = setTimeout(() => this.wipe(), milliseconds);
    this.expiryTimer.unref?.(); // never keep the app alive just for this
  }

  /** Overwrites every held buffer with zeros and releases it. Safe to call repeatedly. */
  wipe(): void {
    this.clearTimer();
    for (const buffer of this.buffers) buffer.fill(0);
    this.buffers.clear();
  }

  private clearTimer(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
  }
}
