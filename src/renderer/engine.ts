import {
  Channels,
  type EngineRecordingReady,
  type EngineSpeakRequest,
  type EngineStartListeningRequest,
} from "../shared/ipc";
import { PCM_WORKLET_SOURCE } from "../shared/pcmWorklet";
import { RECORDING_SAMPLE_RATE, RecordingBuffer } from "../shared/recording";

// ---------------------------------------------------------------------------
// Microphone recording: capture until told to stop, then hand main a WAV file.
// (Transcription happens in the main process, where the API key lives.)
// ---------------------------------------------------------------------------

class RecordingSession {
  private audioContext: AudioContext | null = null;
  private microphoneStream: MediaStream | null = null;
  private readonly recording = new RecordingBuffer();
  private hasDelivered = false;

  constructor(private readonly sessionId: number) {}

  /**
   * Each await below is a window in which stop/cancel can arrive. Resources are
   * stored the moment they exist and `hasDelivered` is re-checked after every
   * await, so a cancel during start-up still releases the microphone.
   */
  async start(): Promise<void> {
    const startedAt = performance.now();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const gotMicrophoneAt = performance.now();
    this.microphoneStream = stream;
    if (this.hasDelivered) return this.releaseAudioResources();

    this.audioContext = new AudioContext({ sampleRate: RECORDING_SAMPLE_RATE });
    const workletUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "text/javascript" }));
    try {
      await this.audioContext.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
    if (this.hasDelivered) return this.releaseAudioResources();

    const microphoneSource = this.audioContext.createMediaStreamSource(stream);
    const framer = new AudioWorkletNode(this.audioContext, "pcm-framer");
    framer.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      if (this.hasDelivered) return;
      window.altfun.send(Channels.engineAudioLevel, Math.min(1, event.data.rms * 6));
      this.recording.addFrame(new Int16Array(event.data.pcm), event.data.rms);
      // Hitting the length cap behaves like the user pressing stop.
      if (this.recording.isFull) this.finish();
    };
    microphoneSource.connect(framer);
    const readyAt = performance.now();
    console.log(
      `[engine-timing] microphone opened in ${Math.round(gotMicrophoneAt - startedAt)}ms, audio context + worklet in ${Math.round(readyAt - gotMicrophoneAt)}ms`,
    );
  }

  /** Stops the mic and delivers the clip to main (once). */
  finish(): void {
    if (this.hasDelivered) return;
    this.hasDelivered = true;
    this.releaseAudioResources();
    const payload: EngineRecordingReady = { sessionId: this.sessionId, ...this.recording.finish() };
    window.altfun.send(Channels.engineRecordingReady, payload);
  }

  /** Stops the mic and discards everything. */
  cancel(): void {
    this.hasDelivered = true;
    this.releaseAudioResources();
  }

  private releaseAudioResources(): void {
    this.microphoneStream?.getTracks().forEach((track) => track.stop());
    this.microphoneStream = null;
    void this.audioContext?.close();
    this.audioContext = null;
  }
}

let activeRecordingSession: RecordingSession | null = null;

window.altfun.on(Channels.engineStartListening, async (payload) => {
  activeRecordingSession?.cancel();
  const session = new RecordingSession((payload as EngineStartListeningRequest).sessionId);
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
