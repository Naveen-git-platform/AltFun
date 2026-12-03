import { vi } from "vitest";
import { Companion, type CompanionDependencies, type EnginePort, type OverlayPort } from "../../src/main/companion";
import type { ScreenCapture } from "../../src/main/capture";
import type { ChatProvider, Providers, SpeechProvider, StreamChatRequest, TranscriptionProvider } from "../../src/main/providers/types";
import type { AnswerPopupPort } from "../../src/main/ask/answerPort";
import type { SelectionPort, SelectionResult } from "../../src/main/ask/selectionService";
import type { AnswerPopupState, EngineRecordingReady, EngineSpeakRequest, PointCommand } from "../../src/shared/ipc";

// ---- fakes ----------------------------------------------------------------

export function capture(overrides: Partial<{ withPixels: boolean; id: number; width: number; height: number; isCursor: boolean; bounds: { x: number; y: number; width: number; height: number } }> = {}): ScreenCapture {
  const bounds = overrides.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    display: { id: overrides.id ?? 1 },
    jpegBase64: "JPEG",
    screenshotWidth: overrides.width ?? 1280,
    screenshotHeight: overrides.height ?? 720,
    displayBounds: bounds,
    isCursorScreen: overrides.isCursor ?? true,
    label: "user's screen (cursor is here)",
    ...(overrides.withPixels ? { pixels: { bitmap: Buffer.alloc(64, 7), width: 4, height: 4 } } : {}),
  } as unknown as ScreenCapture;
}

export interface Harness {
  companion: Companion;
  chatCalls: StreamChatRequest[];
  speakCalls: EngineSpeakRequest[];
  points: Array<{ displayId: number; command: PointCommand }>;
  engineLog: string[];
  buddyVisibility: boolean[];
  /** "Circle to ask": what the selection and the pop-up were asked to do, in order. */
  selectionLog: string[];
  trailModes: boolean[];
  popupEvents: Array<{ kind: "show" | "update" | "hide"; state?: AnswerPopupState; anchor?: unknown }>;
  /** How many cutouts were released (zeroed). Every cutout handed out must end up here. */
  releasedCutouts: () => number;
  cutoutsHandedOut: () => number;
  /** Makes the next selection finish() resolve to null (a failed grab) or reject. */
  setSelectionOutcome(outcome: "ok" | "null" | "throw"): void;
  /** Makes selection.finish() wait until releaseSelection() is called. */
  holdSelection(): void;
  releaseSelection(): void;
  /** Every value savePaused() was called with, and every onPausedChanged() notification. */
  pausedSaved: boolean[];
  pausedChanged: boolean[];
  /** Every highlight the overlay was asked to draw, and how many times highlights were cleared. */
  highlights: Array<{ displayId: number; rects: Array<{ x: number; y: number; width: number; height: number }> }>;
  highlightClears: number[];
  captureCalls: () => number;
  /** The id Companion gave the most recent recording session. */
  lastSessionId: () => number;
  setChatReply(reply: string | (() => Promise<string>)): void;
  setSpeech(result: Awaited<ReturnType<SpeechProvider["synthesize"]>>): void;
  setTranscript(text: string | (() => Promise<string>)): void;
  resolveSpeech(): void;
  holdSpeech(): void;
  /** A recording clip as the engine would report it for the given session. */
  clip(sessionId?: number, overrides?: Partial<EngineRecordingReady>): EngineRecordingReady;
}

export function makeHarness(
  options: {
    captures?: ScreenCapture[];
    transcriptionConfigured?: boolean;
    alwaysShowBuddy?: boolean;
    redact?: (text: string) => string;
    paused?: boolean;
    refinePoint?: CompanionDependencies["refinePoint"];
    uiaMap?: CompanionDependencies["uiaMap"];
  } = {},
): Harness {
  const chatCalls: StreamChatRequest[] = [];
  const speakCalls: EngineSpeakRequest[] = [];
  const points: Harness["points"] = [];
  const highlights: Array<{ displayId: number; rects: Array<{ x: number; y: number; width: number; height: number }> }> = [];
  const highlightClears: number[] = [];
  const engineLog: string[] = [];
  const buddyVisibility: boolean[] = [];
  const selectionLog: string[] = [];
  const trailModes: boolean[] = [];
  const popupEvents: Harness["popupEvents"] = [];
  let cutoutsReleased = 0;
  let cutoutsGiven = 0;
  let selectionOutcome: "ok" | "null" | "throw" = "ok";
  let selectionGate: Promise<void> | null = null;
  let openSelectionGate: () => void = () => {};
  const pausedSaved: boolean[] = [];
  const pausedChanged: boolean[] = [];
  let captureCount = 0;
  let sessionId = 0;
  let chatReply: string | (() => Promise<string>) = "hello. [POINT:none]";
  let transcript: string | (() => Promise<string>) = "typed words";
  let speech: Awaited<ReturnType<SpeechProvider["synthesize"]>> = null;
  // Like the real EngineBridge: stopping speech settles every pending speak() promise.
  let pendingSpeech: Array<() => void> = [];
  const settleSpeech = () => {
    const resolvers = pendingSpeech;
    pendingSpeech = [];
    resolvers.forEach((resolve) => resolve());
  };
  let holdSpeechOpen = false;

  const chat: ChatProvider = {
    id: "gemini",
    modelName: "fake-chat",
    isConfigured: () => true,
    streamChat: async (request) => {
      chatCalls.push(request);
      return typeof chatReply === "string" ? chatReply : chatReply();
    },
  };
  const transcription: TranscriptionProvider = {
    modelName: "fake-stt",
    isConfigured: () => options.transcriptionConfigured ?? true,
    transcribe: async () => (typeof transcript === "string" ? transcript : transcript()),
  };
  const speechProvider: SpeechProvider = {
    modelName: "fake-tts",
    isConfigured: () => true,
    synthesize: async () => speech,
  };
  const providers: Providers = { chat, transcription, speech: speechProvider };

  const selection: SelectionPort = {
    begin: () => selectionLog.push("begin"),
    discard: () => selectionLog.push("discard"),
    finish: async () => {
      selectionLog.push("finish");
      if (selectionGate) await selectionGate;
      if (selectionOutcome === "throw") throw new Error("crop exploded");
      if (selectionOutcome === "null") return null;
      cutoutsGiven++;
      const result: SelectionResult = {
        jpegBase64: "CUTOUT-JPEG",
        width: 300,
        height: 200,
        anchor: { x: 100, y: 120, width: 300, height: 200 },
        isFallback: false,
        release: () => {
          cutoutsReleased++;
        },
      };
      return result;
    },
  };
  const answerPopup: AnswerPopupPort = {
    show: (anchor, state) => popupEvents.push({ kind: "show", anchor, state }),
    update: (state) => popupEvents.push({ kind: "update", state }),
    hide: () => popupEvents.push({ kind: "hide" }),
  };

  const overlays: OverlayPort = {
    setTrailMode: (isOn) => trailModes.push(isOn),
    setBuddyVisible: (isVisible) => buddyVisibility.push(isVisible),
    setVoiceState: () => {},
    setAudioLevel: () => {},
    pointAt: (displayId, command) => {
      points.push({ displayId, command });
      return true;
    },
    highlight: (displayId, rects) => highlights.push({ displayId, rects }),
    clearHighlight: () => void highlightClears.push(1),
    isPointing: false,
  };
  const engine: EnginePort = {
    arm: () => engineLog.push("arm"),
    disarm: () => engineLog.push("disarm"),
    startListening: (id) => {
      sessionId = id;
      engineLog.push("start");
    },
    stopListening: () => engineLog.push("stop"),
    cancelListening: () => engineLog.push("cancel"),
    stopSpeaking: () => {
      engineLog.push("stopSpeaking");
      settleSpeech();
    },
    speak: (request) => {
      speakCalls.push(request);
      engineLog.push("speak");
      if (!holdSpeechOpen) return Promise.resolve();
      return new Promise<void>((resolve) => pendingSpeech.push(resolve));
    },
  };

  const dependencies: CompanionDependencies = {
    settings: {
      hotkey: "Control+Alt+W",
      alwaysShowBuddy: options.alwaysShowBuddy ?? true,
      holdKeysLabel: "Alt",
      askKeysLabel: "Alt+Space",
      paused: options.paused ?? false,
      chatProvider: "gemini",
      openRouterModel: null,
    },
    providers,
    overlays,
    engine,
    selection,
    answerPopup,
    captureScreens: async () => {
      captureCount++;
      return options.captures ?? [capture()];
    },
    saveAlwaysShowBuddy: () => {},
    redact: options.redact,
    refinePoint: options.refinePoint,
    uiaMap: options.uiaMap,
    savePaused: (paused) => pausedSaved.push(paused),
    onPausedChanged: (paused) => pausedChanged.push(paused),
  };

  return {
    companion: new Companion(dependencies),
    chatCalls,
    speakCalls,
    points,
    highlights,
    highlightClears,
    engineLog,
    buddyVisibility,
    pausedSaved,
    pausedChanged,
    selectionLog,
    trailModes,
    popupEvents,
    releasedCutouts: () => cutoutsReleased,
    cutoutsHandedOut: () => cutoutsGiven,
    setSelectionOutcome: (outcome) => (selectionOutcome = outcome),
    holdSelection: () => {
      selectionGate = new Promise<void>((resolve) => (openSelectionGate = resolve));
    },
    releaseSelection: () => {
      selectionGate = null;
      openSelectionGate();
    },
    captureCalls: () => captureCount,
    lastSessionId: () => sessionId,
    setChatReply: (reply) => (chatReply = reply),
    setSpeech: (result) => (speech = result),
    setTranscript: (text) => (transcript = text),
    resolveSpeech: settleSpeech,
    holdSpeech: () => (holdSpeechOpen = true),
    clip: (id = sessionId, overrides = {}) => ({
      sessionId: id,
      wavBytes: new Uint8Array(44),
      durationSeconds: 2,
      isSilentOrTooShort: false,
      wasTruncated: false,
      ...overrides,
    }),
  };
}

