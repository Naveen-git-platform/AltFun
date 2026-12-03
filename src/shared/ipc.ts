/**
 * IPC contract between the main process and the three renderer windows:
 *   panel   - the tray dropdown (settings, text input, diagnostics)
 *   overlay - one transparent click-through window per display (the buddy)
 *   engine  - a hidden window that owns the microphone and audio playback,
 *             because those are browser APIs unavailable in the main process
 */

export const Channels = {
  // main -> overlay
  overlayCursor: "overlay:cursor",
  overlayState: "overlay:state",
  overlayAudioLevel: "overlay:audio-level",
  overlayPoint: "overlay:point",
  overlayVisible: "overlay:visible",
  overlayCancelPoint: "overlay:cancel-point",
  overlayTrailMode: "overlay:trail-mode",
  overlayHighlight: "overlay:highlight",
  overlayClearHighlight: "overlay:clear-highlight",
  // overlay -> main
  overlayPointFinished: "overlay:point-finished",

  // main -> engine
  engineStartListening: "engine:start-listening",
  engineStopListening: "engine:stop-listening",
  engineCancelListening: "engine:cancel-listening",
  engineArm: "engine:arm",
  engineDisarm: "engine:disarm",
  engineSpeak: "engine:speak",
  engineStopSpeaking: "engine:stop-speaking",
  // engine -> main
  engineRecordingReady: "engine:recording-ready",
  engineAudioLevel: "engine:audio-level",
  engineSpeechStarted: "engine:speech-started",
  engineSpeechEnded: "engine:speech-ended",
  engineError: "engine:error",

  // panel <-> main
  panelGetStatus: "panel:get-status",
  panelStatus: "panel:status",
  panelAsk: "panel:ask",
  panelToggleListening: "panel:toggle-listening",
  panelSetAlwaysShowBuddy: "panel:set-always-show-buddy",
  panelQuit: "panel:quit",
  panelSetPaused: "panel:set-paused",
  panelSetLaunchAtLogin: "panel:set-launch-at-login",
  panelSetHotkey: "panel:set-hotkey",
  panelResetHotkey: "panel:reset-hotkey",
  panelSaveKey: "panel:save-key",
  panelRemoveKey: "panel:remove-key",
  panelOpenKeyPage: "panel:open-key-page",

  // main -> answer pop-up, and pop-up -> main
  answerState: "answer:state",
  answerCopy: "answer:copy",
  answerClose: "answer:close",
  panelRunDiagnostics: "panel:run-diagnostics",
  panelListModels: "panel:list-models",
  panelSetChatProvider: "panel:set-chat-provider",
  panelSetOpenRouterModel: "panel:set-openrouter-model",
} as const;

export type Channel = (typeof Channels)[keyof typeof Channels];

export type VoiceState = "idle" | "listening" | "processing" | "responding";

/** Display-local point (device-independent pixels, top-left origin). */
export interface PointCommand {
  x: number;
  y: number;
  label: string | null;
}

export interface OverlayCursorUpdate {
  /** Cursor position local to this overlay's display. */
  x: number;
  y: number;
  /** Whether the buddy should currently be drawn on this display. */
  isActiveDisplay: boolean;
}

/** main -> overlay: a point command, numbered so a stale "finished" can be told from the current one. */
/** Rectangles to glow around on one display, in that display's own coordinates. */
export interface OverlayHighlightCommand {
  rects: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface OverlayPointCommand extends PointCommand {
  sequence: number;
}

/** main -> engine: begin recording as session `sessionId`. */
export interface EngineStartListeningRequest {
  sessionId: number;
}

/** engine -> main: the finished microphone clip. */
export interface EngineRecordingReady {
  /** Which recording session this clip belongs to; clips from superseded sessions are ignored. */
  sessionId: number;
  wavBytes: Uint8Array;
  durationSeconds: number;
  isSilentOrTooShort: boolean;
  wasTruncated: boolean;
}

export interface EngineSpeakRequest {
  text: string;
  /** Audio from the speech provider, or null to use the Windows system voice. */
  audio: { bytes: Uint8Array; mimeType: string } | null;
}

export interface ProviderReadiness {
  /** Short provider/model label, e.g. "gemini / gemini-3.8-flash". */
  label: string;
  ready: boolean;
}

/** One row of the diagnostics list shown in the panel. */
export interface DiagnosticItem {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  detail: string;
  fix?: string;
}

/** An OpenRouter model the user can pick (image-capable only). */
export interface ModelChoice {
  id: string;
  name: string;
  isFree: boolean;
}

export interface PanelStatus {
  state: VoiceState;
  /** AltFun is paused: it ignores keys and questions and the buddy is hidden. */
  paused: boolean;
  /** Set while recording: "hold" (release sends) or "hands-free" (double-tap sends). */
  listeningMode: "hold" | "hands-free" | "ask" | null;
  /** Keys held to circle something and ask about it (for example "Alt+Space"); null when unavailable. */
  askKeys: string | null;
  pushToTalk: {
    /** The keys to hold, for example "Alt"; null when hold-to-talk is unavailable. */
    holdKeys: string | null;
    /** The fallback toggle shortcut, used only when holdKeys is null. */
    fallbackHotkey: string;
  };
  settings: {
    chatProvider: "gemini" | "openrouter";
    openRouterModel: string | null;
  };
  hotkey: string;
  alwaysShowBuddy: boolean;
  lastUserText: string | null;
  lastReplyText: string | null;
  lastError: string | null;
  providers: {
    chat: ProviderReadiness;
    speechToText: ProviderReadiness;
    textToSpeech: ProviderReadiness;
  };
}

/** "Start AltFun when I sign in to Windows": supported only in the installed app. */
export interface LaunchAtLoginState {
  supported: boolean;
  enabled: boolean;
}

/** The features that have a customizable shortcut. */
export type HotkeyId = "talk" | "ask" | "pause";

export interface HotkeyInfo {
  /** The stored shortcut text, for example "Ctrl+Alt+D"; empty when the feature's shortcut is off. */
  chord: string;
  /** Short name of the feature, for the panel row. */
  name: string;
  /** The shortcut is the built-in default. */
  isDefault: boolean;
  /** This shortcut can be cleared (switched off). */
  optional: boolean;
}

/** Result of asking main to use a new shortcut. */
export interface SetHotkeyResult {
  ok: boolean;
  /** Plain-language reason when not ok. */
  error?: string;
}

/** Where an API key comes from. The panel is told this, never the key itself. */
export type KeySource = "stored" | "environment" | "none";

export interface KeyStatus {
  /** Windows can encrypt keys for this user, so a key typed in the panel can be saved. */
  canStore: boolean;
  gemini: KeySource;
  openrouter: KeySource;
}

/** Result of "save and check this key". The message never contains the key. */
export interface SaveKeyResult {
  /** The key is now in use (saved, or already set another way). */
  saved: boolean;
  accepted: boolean;
  message: string;
}

/** What the panel receives: the companion's status plus system facts that main adds. */
export interface PanelMessage extends PanelStatus {
  launchAtLogin: LaunchAtLoginState;
  keys: KeyStatus;
  hotkeys: Record<HotkeyId, HotkeyInfo>;
}

/** Surface exposed to renderers by the preload script. */
export interface AltFunBridge {
  send(channel: Channel, payload?: unknown): void;
  invoke<T = unknown>(channel: Channel, payload?: unknown): Promise<T>;
  on(channel: Channel, handler: (payload: unknown) => void): () => void;
}

/** What the answer pop-up shows. The pop-up is a dumb view: main owns the text. */
export interface AnswerPopupState {
  phase: "thinking" | "streaming" | "done" | "error";
  /** What the user asked (spoken or the default), shown small above the answer. */
  question: string | null;
  text: string;
}
