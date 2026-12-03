import { RECORDING_SAMPLE_RATE } from "./recording";

/** Audio is framed at 100 ms; this is also how often the level meter updates. */
export const SAMPLES_PER_FRAME = RECORDING_SAMPLE_RATE / 10;

/** AudioWorklet that batches mic input into 100 ms Int16 PCM frames plus an RMS level. */
export const PCM_WORKLET_SOURCE = `
class PcmFramer extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(${SAMPLES_PER_FRAME}); this.filled = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.filled++] = channel[i];
      if (this.filled === this.buffer.length) {
        const pcm = new Int16Array(this.buffer.length);
        let sumSquares = 0;
        for (let j = 0; j < this.buffer.length; j++) {
          const sample = Math.max(-1, Math.min(1, this.buffer[j]));
          sumSquares += sample * sample;
          pcm[j] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        }
        this.port.postMessage({ pcm: pcm.buffer, rms: Math.sqrt(sumSquares / this.buffer.length) }, [pcm.buffer]);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-framer', PcmFramer);
`;
