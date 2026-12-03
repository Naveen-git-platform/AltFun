import {
  Channels,
  type EngineRecordingReady,
  type EngineSpeakRequest,
  type EngineStartListeningRequest,
} from "../shared/ipc";
import { PCM_WORKLET_SOURCE } from "../shared/pcmWorklet";
import { PreRollBuffer } from "../shared/preRoll";
import { RECORDING_SAMPLE_RATE, RecordingBuffer } from "../shared/recording";

// ---------------------------------------------------------------------------
// Microphone recording: capture until told to stop, then hand main a WAV file.
// (Transcription happens in the main process, where the API key lives.)
// ---------------------------------------------------------------------------

/**
 * The audio graph (AudioContext + recording worklet) is built ONCE and kept alive, with no microphone
 * attached. Measured (issue #3): when the context was created and closed for every question, the audio
 * system went cold between questions and a press after 8 s idle took 0.8 s and after 20 s idle 2.6 s to
 * start recording; with a context that stays alive it took about 0.2 s after any idle time. Keeping a
 * silent context alive does not open the microphone: no input is connected until a question is asked.
 */
let warmContextPromise: Promise<AudioContext> | null = null;

function warmAudioContext(): Promise<AudioContext> {
  warmContextPromise ??= (async () => {
    const context = new AudioContext({ sampleRate: RECORDING_SAMPLE_RATE });
    const workletUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
    return context;
  })().catch((error: unknown) => {
    warmContextPromise = null; // let the next question try again instead of failing forever
    throw error;
  });
  return warmContextPromise;
}

/** Returns a running context; rebuilds it if the system closed it (for example after a device change). */
async function readyAudioContext(): Promise<AudioContext> {
  let context = await warmAudioContext();
  if (context.state === "closed") {
    warmContextPromise = null;
    context = await warmAudioContext();
  }
  if (context.state !== "running") await context.resume();
  return context;
}

const MICROPHONE_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
};
/** About 1.2 s of 100 ms frames: far more than the gap between "armed" and "hold confirmed". */
const PRE_ROLL_MAX_FRAMES = 12;
/** An armed microphone nobody took over is released after this long, even if "disarm" never arrives. */
const ARM_TIMEOUT_MS = 3000;

/**
 * One open microphone feeding the recording worklet. Frames go to a small in-memory pre-roll until a
 * recording takes the capture over (`adopt`); then they flow straight to it. `close()` releases the
 * microphone and zeroes anything still buffered.
 */
class MicCapture {
  readonly ready: Promise<void>;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private framer: AudioWorkletNode | null = null;
  private closed = false;
  private sink: ((frame: Int16Array, rms: number) => void) | null = null;
  private readonly preRoll = new PreRollBuffer(PRE_ROLL_MAX_FRAMES);

  constructor() {
    this.ready = this.open();
    this.ready.catch(() => {}); // an armed capture nobody awaits must not raise "unhandled rejection"
  }

  private async open(): Promise<void> {
    const startedAt = performance.now();
    // The microphone and the (already warm) audio graph are prepared at the same time.
    const streamPromise = navigator.mediaDevices.getUserMedia(MICROPHONE_CONSTRAINTS);
    let audioContext: AudioContext;
    try {
      audioContext = await readyAudioContext();
    } catch (error) {
      // The microphone request is still in flight: whatever it returns must be released, never left open.
      void streamPromise.then((late) => late.getTracks().forEach((track) => track.stop()), () => {});
      throw error;
    }
    const stream = await streamPromise;
    if (this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    this.source = audioContext.createMediaStreamSource(stream);
    this.framer = new AudioWorkletNode(audioContext, "pcm-framer");
    this.framer.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      if (this.closed) return;
      const frame = new Int16Array(event.data.pcm);
      if (this.sink) this.sink(frame, event.data.rms);
      else this.preRoll.push(frame, event.data.rms);
    };
    this.source.connect(this.framer);
    console.log(`[engine-timing] microphone and audio graph ready in ${Math.round(performance.now() - startedAt)}ms`);
  }

  /** A recording takes over: it first receives the buffered frames (oldest first), then every new one. */
  adopt(sink: (frame: Int16Array, rms: number) => void): void {
    this.sink = sink;
    for (const buffered of this.preRoll.drain()) sink(buffered.frame, buffered.rms);
  }

  /** Releases the MICROPHONE and disconnects the nodes. The shared audio context stays alive. */
  close(): void {
    this.closed = true;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.source?.disconnect();
    this.source = null;
    if (this.framer) this.framer.port.onmessage = null;
    this.framer?.disconnect();
    this.framer = null;
    this.sink = null;
    this.preRoll.clear();
  }
}

/** The microphone opened early by "arm" and not yet taken over by a recording. */
let armedCapture: MicCapture | null = null;
let armTimer: ReturnType<typeof setTimeout> | null = null;

function arm(): void {
  if (armedCapture) return;
  armedCapture = new MicCapture();
  armTimer = setTimeout(disarm, ARM_TIMEOUT_MS);
}

function disarm(): void {
  if (armTimer) clearTimeout(armTimer);
  armTimer = null;
  armedCapture?.close();
  armedCapture = null;
}

/** The armed capture if there is one (then it is no longer armed), otherwise a fresh one. */
function takeCapture(): MicCapture {
  const capture = armedCapture ?? new MicCapture();
  if (armTimer) clearTimeout(armTimer);
  armTimer = null;
  armedCapture = null;
  return capture;
}

class RecordingSession {
  private readonly recording = new RecordingBuffer();
  private hasDelivered = false;

  constructor(
    private readonly sessionId: number,
    private readonly capture: MicCapture,
  ) {}

  /**
   * The await below is a window in which stop/cancel can arrive; `hasDelivered` is re-checked after it,
   * so a cancel during start-up still releases the microphone.
   */
  async start(): Promise<void> {
    await this.capture.ready;
    if (this.hasDelivered) return this.capture.close();
    this.capture.adopt((frame, rms) => {
      if (this.hasDelivered) return;
      window.altfun.send(Channels.engineAudioLevel, Math.min(1, rms * 6));
      this.recording.addFrame(frame, rms);
      // Hitting the length cap behaves like the user pressing stop.
      if (this.recording.isFull) this.finish();
    });
  }

  /** Stops the mic and delivers the clip to main (once). */
  finish(): void {
    if (this.hasDelivered) return;
    this.hasDelivered = true;
    this.capture.close();
    const payload: EngineRecordingReady = { sessionId: this.sessionId, ...this.recording.finish() };
    window.altfun.send(Channels.engineRecordingReady, payload);
  }

  /** Stops the mic and discards everything. */
  cancel(): void {
    this.hasDelivered = true;
    this.capture.close();
  }
}

let activeRecordingSession: RecordingSession | null = null;

window.altfun.on(Channels.engineArm, arm);
window.altfun.on(Channels.engineDisarm, disarm);

window.altfun.on(Channels.engineStartListening, async (payload) => {
  activeRecordingSession?.cancel();
  const session = new RecordingSession((payload as EngineStartListeningRequest).sessionId, takeCapture());
  activeRecordingSession = session;
  try {
    await session.start();
  } catch (error) {
    session.cancel();
    window.altfun.send(Channels.engineError, `Microphone unavailable: ${String(error)}`);
  }
});

window.altfun.on(Channels.engineStopListening, () => activeRecordingSession?.finish());
window.altfun.on(Channels.engineCancelListening, () => {
  activeRecordingSession?.cancel();
  activeRecordingSession = null;
});

/**
 * Pays the one-time cost of the very first microphone request (measured 0.4 to 1.2 s, against about 0.2 s
 * afterwards) at start-up instead of on the first key press: the microphone is requested and released again
 * straight away. Nothing is connected to it, so no audio is read, kept or sent. The Windows microphone
 * indicator may flash for a moment when AltFun starts.
 */
async function warmMicrophone(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia(MICROPHONE_CONSTRAINTS);
    stream.getTracks().forEach((track) => track.stop());
  } catch {
    // Not available now (no permission, no device): the first real question reports it properly.
  }
}
void warmMicrophone();

// Build the audio graph now, while nobody is waiting for it. A failure is not reported here: the
// first question retries and reports a real error if the audio system is genuinely unavailable.
void warmAudioContext().catch(() => {});

// ---------------------------------------------------------------------------
// Speech playback: provider audio when we have it, otherwise the Windows voice
// ---------------------------------------------------------------------------

let currentAudioElement: HTMLAudioElement | null = null;
let currentAudioUrl: string | null = null;
/** Only events from THIS utterance may report "speech ended"; cancelling an old one fires its handlers late. */
let currentUtterance: SpeechSynthesisUtterance | null = null;

function stopSpeaking(): void {
  currentUtterance = null; // detach first so cancel()'s late onerror/onend from the old utterance is ignored
  window.speechSynthesis.cancel();
  if (currentAudioElement) {
    currentAudioElement.onended = null;
    currentAudioElement.onerror = null;
    currentAudioElement.pause();
    currentAudioElement = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
}

function speakWithSystemVoice(text: string): void {
  const utterance = new SpeechSynthesisUtterance(text);
  const englishVoice = window.speechSynthesis.getVoices().find((voice) => voice.lang.startsWith("en"));
  if (englishVoice) utterance.voice = englishVoice;
  const ifCurrent = (action: () => void) => () => {
    if (currentUtterance === utterance) action();
  };
  utterance.onstart = ifCurrent(() => window.altfun.send(Channels.engineSpeechStarted));
  utterance.onend = ifCurrent(() => window.altfun.send(Channels.engineSpeechEnded));
  utterance.onerror = ifCurrent(() => window.altfun.send(Channels.engineSpeechEnded));
  currentUtterance = utterance;
  window.speechSynthesis.speak(utterance);
}

window.altfun.on(Channels.engineSpeak, (payload) => {
  const request = payload as EngineSpeakRequest;
  stopSpeaking();

  if (!request.audio) {
    speakWithSystemVoice(request.text);
    return;
  }

  currentAudioUrl = URL.createObjectURL(new Blob([request.audio.bytes as BlobPart], { type: request.audio.mimeType }));
  const audioElement = new Audio(currentAudioUrl);
  currentAudioElement = audioElement;

  // A decode failure can surface through both onerror and the play() rejection;
  // the fallback voice must start exactly once.
  let fellBack = false;
  const fallBackToSystemVoice = () => {
    if (fellBack || currentAudioElement !== audioElement) return;
    fellBack = true;
    stopSpeaking();
    speakWithSystemVoice(request.text);
  };

  audioElement.onplaying = () => window.altfun.send(Channels.engineSpeechStarted);
  audioElement.onended = () => {
    stopSpeaking();
    window.altfun.send(Channels.engineSpeechEnded);
  };
  audioElement.onerror = fallBackToSystemVoice;
  void audioElement.play().catch(fallBackToSystemVoice);
});

window.altfun.on(Channels.engineStopSpeaking, stopSpeaking);
