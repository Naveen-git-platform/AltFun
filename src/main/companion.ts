import type { ScreenCapture } from "./capture";
import type { ChatExchange, ChatProvider, Providers } from "./providers/types";
import { boxCentreInPixels, screenshotPointToDisplayLocal, type Point } from "../shared/geometry";
import { shouldRefine, wipeCapturePixels, type ZoomRefineInput } from "./pointing/zoomRefine";
import { elementListBlock } from "./pointing/uiaPrompt";
import type { PixelRect, UiaSnapshot } from "./pointing/uiaProtocol";
import type {
  EngineRecordingReady,
  EngineSpeakRequest,
  PanelStatus,
  PointCommand,
  VoiceState,
} from "../shared/ipc";
import { parsePointTag, type PointParseResult } from "../shared/pointTag";
import { ASK_SELECTION_SYSTEM_PROMPT, COMPANION_SYSTEM_PROMPT } from "../shared/prompt";
import type { AnswerPopupPort } from "./ask/answerPort";
import type { SelectionPort, SelectionResult } from "./ask/selectionService";

const MAX_REMEMBERED_EXCHANGES = 10;
const TRANSIENT_HIDE_DELAY_MS = 1000;

/** What Companion needs from the overlay windows. `OverlayManager` implements it. */
export interface OverlayPort {
  setBuddyVisible(isVisible: boolean): void;
  setVoiceState(state: VoiceState): void;
  setAudioLevel(level: number): void;
  /** While on, the overlays draw the path the cursor takes (the circle being drawn). */
  setTrailMode(isOn: boolean): void;
  pointAt(displayId: number, command: PointCommand): boolean;
  /** Glow around exact rectangles (display-local) on one display, until cleared or it fades by itself. */
  highlight?(displayId: number, rects: Array<{ x: number; y: number; width: number; height: number }>): void;
  clearHighlight?(): void;
  readonly isPointing: boolean;
}

/** What Companion needs from the hidden audio window. `EngineBridge` implements it. */
export interface EnginePort {
  /** Open the microphone early (key held alone for a moment); a later startListening takes it over. */
  arm(): void;
  /** Release an armed microphone that no recording took over. */
  disarm(): void;
  startListening(sessionId: number): void;
  stopListening(): void;
  cancelListening(): void;
  speak(request: EngineSpeakRequest): Promise<void>;
  stopSpeaking(): void;
}

/**
 * Exact positions from Windows UI Automation. Optional: without it (or when it fails) AltFun points from the
 * screenshot alone. Injected so the companion stays free of Electron and PowerShell.
 */
export interface UiaMapPort {
  /** The controls of the foreground window right now, or null. Never throws. */
  snapshot(): Promise<UiaSnapshot | null>;
  /** Where these words appear in the foreground window's text (physical pixels); empty when unknown. */
  findText(phrase: string): Promise<PixelRect[]>;
  /** Physical screen pixels to the display that holds the rectangle, in that display's own coordinates. */
  toDisplayLocal(rect: PixelRect): { displayId: number; rect: PixelRect } | null;
}

export interface CompanionSettings {
  /** Fallback system-wide toggle shortcut, used only when hold-to-talk keys cannot be read. */
  hotkey: string;
  /** Label of the hold-to-talk keys (for example "Alt"), or null when the keyboard reader is unavailable. */
  holdKeysLabel: string | null;
  /** Label of the keys held to circle something and ask about it (for example "Alt+Space"), or null. */
  askKeysLabel: string | null;
  /** When true AltFun ignores all input and the buddy is hidden. */
  paused: boolean;
  alwaysShowBuddy: boolean;
  chatProvider: "gemini" | "openrouter";
  openRouterModel: string | null;
}

export interface CompanionDependencies {
  settings: CompanionSettings;
  /** `chat` can be swapped at runtime from the panel (see `setChatProvider`). */
  providers: Providers;
  overlays: OverlayPort;
  engine: EnginePort | null;
  /** Captures every display, cursor display first. Injected so tests don't need a desktop. */
  captureScreens: () => Promise<ScreenCapture[]>;
  /** Exact control positions from Windows; see UiaMapPort. */
  uiaMap?: UiaMapPort;
  /**
   * Second, close-up look that places the arrow precisely (see pointing/zoomRefine.ts). Optional:
   * without it, or if it fails, the arrow goes to the first (coarse) answer.
   */
  refinePoint?: (input: Omit<ZoomRefineInput, "encodeJpeg">) => Promise<Point | null>;
  /** "Circle something and ask": cursor trail + temporary cutout. Null disables the feature. */
  selection?: SelectionPort | null;
  /** The small answer window. Null disables the feature. */
  answerPopup?: AnswerPopupPort | null;
  saveAlwaysShowBuddy: (alwaysShow: boolean) => void;
  /** Persist the Pause choice so AltFun starts paused next time if it was left paused. */
  savePaused?: (paused: boolean) => void;
  /** Lets the app switch the keyboard listener off while paused (saves CPU, and nothing can trigger). */
  onPausedChanged?: (paused: boolean) => void;
  /** Scrubs secrets from text shown in the panel (provider errors can echo request details). */
  redact?: (text: string) => string;
}

/** Used when the user circles something without saying anything. */
const DEFAULT_ASK_QUESTION = "Help me with what I circled.";

/** A typed question longer than this is truncated before it reaches history or a provider. */
const MAX_QUESTION_CHARACTERS = 4000;

/**
 * The central state machine: idle -> listening -> processing -> responding.
 *
 * One request is in flight at a time. Starting a new interaction (hotkey or
 * typed question) aborts whatever the previous one was doing, including
 * speech, because the user talking over the buddy always wins.
 */
export class Companion {
  private state: VoiceState = "idle";
  private history: ChatExchange[] = [];
  private currentRequestAbort: AbortController | null = null;
  private transientHideTimer: NodeJS.Timeout | null = null;
  private lastUserText: string | null = null;
  private lastReplyText: string | null = null;
  private lastError: string | null = null;
  private onStatusChanged: () => void = () => {};
  private engine: EnginePort | null;
  /**
   * Each recording gets an id; a clip is accepted only if it carries the id of
   * the session we are still waiting for. This is what stops a late clip from an
   * abandoned recording from hijacking a newer request or cancelling a newer mic.
   */
  private recordingSessionCounter = 0;
  private activeRecordingSession: number | null = null;
  /** Screenshot taken when the user pressed stop, so it shows what they were looking at while speaking. */
  private pendingCapture: Promise<ScreenCapture[]> | null = null;
  /** The control map of the window in front, taken at the same moment as the pre-capture. */
  private pendingUia: Promise<UiaSnapshot | null> | null = null;
  /** How the current recording was started: held key (release sends) or hands-free (a double-tap sends). */
  private listeningMode: "hold" | "hands-free" | "ask" | null = null;
  /** The ask hotkey is currently held: the cursor trail and screen grab are in progress. */
  private askHolding = false;
  /** The ask hotkey was released; the cutout is being produced while we wait for the spoken question's audio. */
  private pendingAsk: Promise<SelectionResult | null> | null = null;
  /** An ask answer is being produced (its pop-up is open): a new interaction closes it. */
  private askInFlight = false;

  constructor(private readonly deps: CompanionDependencies) {
    this.engine = deps.engine;
  }

  attachEngine(engine: EnginePort): void {
    this.engine = engine;
  }

  setStatusListener(listener: () => void): void {
    this.onStatusChanged = listener;
  }

  // ---- status ------------------------------------------------------------

  getStatus(): PanelStatus {
    const { chat, transcription, speech } = this.deps.providers;
    return {
      state: this.state,
      paused: this.deps.settings.paused,
      listeningMode: this.state === "listening" ? this.listeningMode : null,
      askKeys: this.deps.settings.askKeysLabel,
      pushToTalk: { holdKeys: this.deps.settings.holdKeysLabel, fallbackHotkey: this.deps.settings.hotkey },
      hotkey: this.deps.settings.hotkey,
      alwaysShowBuddy: this.deps.settings.alwaysShowBuddy,
      settings: {
        chatProvider: this.deps.settings.chatProvider,
        openRouterModel: this.deps.settings.openRouterModel,
      },
      lastUserText: this.lastUserText,
      lastReplyText: this.lastReplyText,
      lastError: this.lastError,
      providers: {
        chat: { label: `${chat.id} / ${chat.modelName}`, ready: chat.isConfigured() },
        speechToText: { label: transcription.modelName, ready: transcription.isConfigured() },
        // Text-to-speech is never "not ready": the Windows voice is the fallback.
        textToSpeech: {
          label: speech.isConfigured() ? speech.modelName : "Windows system voice",
          ready: true,
        },
      },
    };
  }

  get currentState(): VoiceState {
    return this.state;
  }

  private setState(state: VoiceState): void {
    this.state = state;
    this.deps.overlays.setVoiceState(state);
    this.onStatusChanged();
  }

  private reportError(message: string): void {
    const safeMessage = this.deps.redact ? this.deps.redact(message) : message;
    console.error(`[companion] ${safeMessage}`);
    this.lastError = safeMessage;
    this.onStatusChanged();
  }

  /** For problems found at startup (e.g. the hotkey is taken), shown in the panel. */
  reportStartupProblem(message: string): void {
    this.reportError(message);
  }

  /** Something the user should know that is not a fault (e.g. a silent recording). */
  private reportNotice(message: string): void {
    this.lastError = message;
    this.onStatusChanged();
  }

  /** Replaces all three providers (after an API key was added or removed); in-flight requests finish on the old ones. */
  setProviders(providers: Providers): void {
    this.deps.providers = providers;
    this.lastError = null;
    this.onStatusChanged();
  }

  /** Swaps the chat backend for the next question; a request already in flight finishes on the old one. */
  setChatProvider(chat: ChatProvider): void {
    this.deps.providers = { ...this.deps.providers, chat };
    this.lastError = null;
    this.onStatusChanged();
  }

  setAlwaysShowBuddy(alwaysShow: boolean): void {
    this.deps.settings.alwaysShowBuddy = alwaysShow;
    this.deps.saveAlwaysShowBuddy(alwaysShow);
    if (alwaysShow) {
      // A pending "fade out soon" timer must not undo the user's choice.
      if (this.transientHideTimer) clearTimeout(this.transientHideTimer);
      this.transientHideTimer = null;
      this.deps.overlays.setBuddyVisible(true);
    } else if (this.state === "idle") this.scheduleTransientHide();
    this.onStatusChanged();
  }

  // ---- push-to-talk ------------------------------------------------------

  /**
   * Fallback hotkey and the panel's talk button: start recording, press again to send.
   * (This is the hands-free style: nothing needs to be held.)
   */
  toggleListening(): void {
    if (this.deps.settings.paused) return this.refuseWhilePaused();
    if (this.state === "listening" && this.listeningMode === "ask") return; // the ask hotkey owns this recording
    if (this.state === "listening") this.finishListening();
    else this.beginListening("hands-free");
  }

  /**
   * The talk key has been held alone for a moment, so a hold is likely: open the microphone ahead of time.
   * Nothing is recorded or sent from this; if the press turns out to be a tap or a shortcut, disarm releases it.
   */
  armMicrophone(): void {
    if (this.deps.settings.paused) return;
    if (this.state === "listening") return;
    if (!this.deps.providers.transcription.isConfigured()) return;
    this.engine?.arm();
  }

  /** The press that armed the microphone did not become a recording: release it. */
  disarmMicrophone(): void {
    this.engine?.disarm();
  }

  /** Hold gesture began: start recording (and talk over anything the buddy was saying). */
  beginPushToTalk(): void {
    if (this.deps.settings.paused) return;
    if (this.state === "listening") return; // already recording (e.g. hands-free): holding adds nothing
    this.beginListening("hold");
  }

  /** Hold gesture ended: send what was said. Ignored unless THIS recording was started by a hold. */
  endPushToTalk(): void {
    if (this.state === "listening" && this.listeningMode === "hold") this.finishListening();
  }

  /** Another key joined the chord mid-hold (it was a shortcut, not speech): throw the recording away. */
  cancelPushToTalk(): void {
    if (this.state === "listening" && this.listeningMode === "hold") this.abandonListening();
  }

  /** Double-tap gesture: start hands-free recording, or send it if one is already running. */
  toggleHandsFree(): void {
    if (this.deps.settings.paused) return;
    if (this.state === "listening" && this.listeningMode === "ask") return;
    if (this.state === "listening") this.finishListening();
    else this.beginListening("hands-free");
  }

  /** Stop recording and send it for transcription. */
  private finishListening(): void {
    this.listeningMode = null;
    this.engine?.stopListening(); // the engine answers with engineRecordingReady
    // Grab the screen now, in parallel with transcription (1-3 s): the user
    // is asking about what is on screen as they stop talking, not seconds later.
    this.pendingCapture = this.deps.captureScreens();
    this.pendingCapture.catch(() => {}); // a failure is reported when the capture is awaited
    // The window in front right now is the one the question is about; ask Windows about it while the
    // clip is being transcribed (about 3 s), so the control list adds no waiting.
    this.pendingUia = this.deps.uiaMap ? this.deps.uiaMap.snapshot().catch(() => null) : null;
    this.setState("processing");
  }

  /** Stop recording and discard it; nothing is sent anywhere. */
  private abandonListening(): void {
    this.listeningMode = null;
    this.engine?.cancelListening();
    this.activeRecordingSession = null;
    this.setState("idle");
    this.scheduleTransientHide();
  }

  private beginListening(mode: "hold" | "hands-free"): void {
    this.interruptEverything();
    this.lastError = null;
    this.showBuddyForInteraction();

    if (!this.deps.providers.transcription.isConfigured()) {
      this.reportError("Voice input needs GEMINI_API_KEY. Type your question in the panel instead.");
      this.setState("idle");
      this.scheduleTransientHide();
      return;
    }
    const sessionId = ++this.recordingSessionCounter;
    this.activeRecordingSession = sessionId;
    this.listeningMode = mode;
    this.engine?.startListening(sessionId);
    this.setState("listening");
  }

  // ---- circle something and ask ------------------------------------------

  /**
   * The ask hotkey went down: start following the cursor (the user is "circling"), grab the
   * screen temporarily, and, if speech input is available, start recording an optional
   * spoken question. Voice is optional: circling alone asks for help with what is circled.
   */
  beginAskSelection(): void {
    if (this.deps.settings.paused) return;
    const { selection, answerPopup } = this.deps;
    if (!selection || !answerPopup) return;
    if (this.state === "listening") return; // another recording is already running

    this.interruptEverything();
    answerPopup.hide(); // a new question replaces the previous answer
    this.lastError = null;
    this.showBuddyForInteraction();

    selection.begin();
    this.askHolding = true;
    this.deps.overlays.setTrailMode(true);

    if (this.deps.providers.transcription.isConfigured()) {
      const sessionId = ++this.recordingSessionCounter;
      this.activeRecordingSession = sessionId;
      this.engine?.startListening(sessionId);
    }
    this.listeningMode = "ask";
    this.setState("listening");
  }

  /** The ask hotkey was released: cut out what was circled and answer it. */
  endAskSelection(): void {
    if (this.state !== "listening" || this.listeningMode !== "ask" || !this.deps.selection) return;
    this.askHolding = false;
    this.listeningMode = null;
    this.deps.overlays.setTrailMode(false);
    this.setState("processing");

    // Cut out the circled area now; it is produced while the audio clip (if any) comes back.
    const cutout = this.deps.selection.finish();
    if (this.activeRecordingSession !== null) {
      this.pendingAsk = cutout;
      this.engine?.stopListening(); // handleRecording() continues from here
    } else {
      void this.answerSelection(cutout, null);
    }
  }

  /** Another key joined the ask chord (for example Esc): abandon it, keep nothing. */
  cancelAskSelection(): void {
    if (this.state !== "listening" || this.listeningMode !== "ask") return;
    this.discardAskArtifacts();
    this.engine?.cancelListening();
    this.activeRecordingSession = null;
    this.listeningMode = null;
    this.setState("idle");
    this.scheduleTransientHide();
  }

  /** Stops the trail, wipes the grabbed screen, and releases a cutout still being produced. */
  private discardAskArtifacts(): void {
    if (this.askHolding) {
      this.askHolding = false;
      this.deps.overlays.setTrailMode(false);
      this.deps.selection?.discard();
    }
    if (this.pendingAsk) {
      const abandoned = this.pendingAsk;
      this.pendingAsk = null;
      void abandoned.then((result) => result?.release()).catch(() => {});
    }
  }

  /**
   * Turns a cutout (and an optional spoken question) into an answer shown in the pop-up.
   * The cutout is a temporary holder: it is released in the finally block, so it is zeroed
   * whether the request succeeds, fails or is abandoned. Selection questions are standalone:
   * they are not added to the conversation history (the circled content can be private).
   */
  private async answerSelection(
    cutoutPromise: Promise<SelectionResult | null>,
    recording: EngineRecordingReady | null,
  ): Promise<void> {
    const popup = this.deps.answerPopup;
    const requestAbort = this.beginRequest();
    this.askInFlight = true;
    this.setState("processing");

    let cutout: SelectionResult | null = null;
    let spokenQuestion: string | null = null;
    try {
      cutout = await cutoutPromise;
      if (requestAbort.signal.aborted) return;
      if (!cutout) throw new Error("Could not capture the area you circled. Try again.");

      popup?.show(cutout.anchor, { phase: "thinking", question: null, text: "" });

      if (recording && !recording.isSilentOrTooShort) {
        const transcript = await this.deps.providers.transcription.transcribe(recording.wavBytes, requestAbort.signal);
        if (requestAbort.signal.aborted) return;
        spokenQuestion = transcript.trim() || null;
        popup?.update({ phase: "thinking", question: spokenQuestion, text: "" });
      }

      const replyText = await this.deps.providers.chat.streamChat({
        images: [
          {
            jpegBase64: cutout.jpegBase64,
            label: "the area the user circled (image dimensions: " + cutout.width + "x" + cutout.height + " pixels)",
          },
        ],
        systemPrompt: ASK_SELECTION_SYSTEM_PROMPT,
        history: [],
        userPrompt: spokenQuestion ?? DEFAULT_ASK_QUESTION,
        signal: requestAbort.signal,
        onTextSoFar: (textSoFar) => {
          if (!requestAbort.signal.aborted) popup?.update({ phase: "streaming", question: spokenQuestion, text: textSoFar });
        },
      });
      if (requestAbort.signal.aborted) return;
      if (!replyText.trim()) throw new Error("The model returned an empty reply. Try again, or pick another model.");

      popup?.update({ phase: "done", question: spokenQuestion, text: replyText.trim() });
    } catch (error) {
      if (requestAbort.signal.aborted) return;
      this.reportError(error instanceof Error ? error.message : String(error));
      popup?.show(cutout?.anchor ?? null, { phase: "error", question: spokenQuestion, text: this.lastError ?? "Something went wrong." });
    } finally {
      cutout?.release(); // ALWAYS: the cutout never outlives the request
      if (this.currentRequestAbort === requestAbort) this.askInFlight = false;
      this.finishRequest(requestAbort);
    }
  }

  // ---- pause -------------------------------------------------------------

  /**
   * Pause makes AltFun completely inert: whatever is happening stops, the buddy
   * is hidden, voice keys and typed questions are ignored. Resume restores it.
   */
  setPaused(paused: boolean): void {
    if (this.deps.settings.paused === paused) return;
    this.deps.settings.paused = paused;
    this.deps.savePaused?.(paused);
    if (paused) {
      this.interruptEverything();
      this.listeningMode = null;
      this.lastError = null;
      this.setState("idle");
      this.deps.overlays.setBuddyVisible(false);
    } else if (this.deps.settings.alwaysShowBuddy) {
      this.deps.overlays.setBuddyVisible(true);
    }
    this.deps.onPausedChanged?.(paused);
    this.onStatusChanged();
  }

  private refuseWhilePaused(): void {
    this.reportNotice("AltFun is paused. Press Resume in the panel to use it.");
  }

  handleAudioLevel(level: number): void {
    if (this.state === "listening") this.deps.overlays.setAudioLevel(level);
  }

  handleEngineError(message: string): void {
    this.reportError(message);
    this.discardAskArtifacts();
    this.engine?.cancelListening();
    this.activeRecordingSession = null;
    this.dropPendingCapture();
    this.listeningMode = null;
    this.setState("idle");
    this.scheduleTransientHide();
  }

  /** The engine finished recording (user pressed stop, or the length cap hit). */
  async handleRecording(recording: EngineRecordingReady): Promise<void> {
    // Accept only the clip of the session we are still waiting for. Anything else
    // is a leftover from a recording the user abandoned (typed instead, pressed the
    // hotkey again, or an error cancelled it) and must not start a request.
    if (recording.sessionId !== this.activeRecordingSession) return;
    this.activeRecordingSession = null;
    const preCapturedScreens = this.pendingCapture;
    this.pendingCapture = null;
    const preUia = this.pendingUia;
    this.pendingUia = null;

    // This clip is the spoken question of a circle-and-ask: continue that flow instead.
    if (this.pendingAsk) {
      const cutoutPromise = this.pendingAsk;
      this.pendingAsk = null;
      await this.answerSelection(cutoutPromise, recording);
      return;
    }

    if (recording.isSilentOrTooShort) {
      preCapturedScreens?.then(wipeCapturePixels, () => {}); // nothing will use this capture: zero its pixels now
      this.reportNotice("Didn't catch any speech (too short or silent). Check that your microphone isn't muted.");
      this.setState("idle");
      this.scheduleTransientHide();
      return;
    }

    const requestAbort = this.beginRequest();
    this.setState("processing");
    try {
      const transcript = await this.deps.providers.transcription.transcribe(
        recording.wavBytes,
        requestAbort.signal,
      );
      if (requestAbort.signal.aborted) return;
      if (!transcript.trim()) {
        preCapturedScreens?.then(wipeCapturePixels, () => {});
        this.reportNotice("Couldn't make out any words in that recording.");
        this.finishRequest(requestAbort);
        return;
      }
      await this.respondTo(transcript.trim(), requestAbort, preCapturedScreens ?? undefined, preUia ?? undefined);
    } catch (error) {
      if (requestAbort.signal.aborted) return;
      this.reportError(error instanceof Error ? error.message : String(error));
      this.finishRequest(requestAbort);
    }
  }

  // ---- the response pipeline --------------------------------------------

  /** Entry point for a typed question. */
  async handleUserUtterance(utteranceText: string): Promise<void> {
    if (this.deps.settings.paused) return this.refuseWhilePaused();
    const trimmedUtterance = utteranceText.trim().slice(0, MAX_QUESTION_CHARACTERS);
    // A blank question changes nothing: it must not touch a recording or request already underway.
    if (!trimmedUtterance) return;
    const requestAbort = this.beginRequest();
    await this.respondTo(trimmedUtterance, requestAbort);
  }

  /** Aborts whatever is in flight and registers a new request. */
  private beginRequest(): AbortController {
    this.interruptEverything();
    const requestAbort = new AbortController();
    this.currentRequestAbort = requestAbort;
    this.showBuddyForInteraction();
    return requestAbort;
  }

  private async respondTo(
    userText: string,
    requestAbort: AbortController,
    preCapturedScreens?: Promise<ScreenCapture[]>,
    preUia?: Promise<UiaSnapshot | null>,
  ): Promise<void> {
    this.lastUserText = userText;
    this.lastError = null;
    this.setState("processing");

    let captures: ScreenCapture[] = [];
    // The arrow flight runs while the reply is spoken; it is awaited before the request ends.
    let pointing: Promise<void> = Promise.resolve();
    try {
      const capturing = preCapturedScreens ?? this.deps.captureScreens();
      capturing.then((screens) => (captures = screens), () => {});
      captures = await capturing;
      if (requestAbort.signal.aborted) return;

      // Exact controls of the window in front (null when unavailable: the screenshot alone then has to do).
      const controls = preUia ? await preUia : this.deps.uiaMap ? await this.deps.uiaMap.snapshot().catch(() => null) : null;
      if (requestAbort.signal.aborted) return;
      const controlList = elementListBlock(controls);

      const replyText = await this.deps.providers.chat.streamChat({
        images: captures.map((capture) => ({
          jpegBase64: capture.jpegBase64,
          label: `${capture.label} (image dimensions: ${capture.screenshotWidth}x${capture.screenshotHeight} pixels)`,
        })),
        systemPrompt: COMPANION_SYSTEM_PROMPT,
        history: [...this.history], // snapshot: later turns mutate this.history
        // The list is for this turn only: it is not stored in the history (the screen will have changed).
        userPrompt: controlList ? `${userText}\n\n${controlList}` : userText,
        signal: requestAbort.signal,
      });
      if (requestAbort.signal.aborted) return;
      if (!replyText.trim()) throw new Error("The model returned an empty reply. Try again, or pick another model.");

      const parsedReply = parsePointTag(replyText);
      pointing = this.pointAtTarget(parsedReply, captures, userText, requestAbort.signal, controls);

      // Store the tag-free text so stale coordinates never mislead later turns.
      // A tag-only reply has no text; an empty assistant turn would be replayed to
      // the provider for the next 10 turns and many providers reject empty parts.
      if (parsedReply.spokenText) {
        this.history.push({ userText, assistantText: parsedReply.spokenText });
        if (this.history.length > MAX_REMEMBERED_EXCHANGES) {
          this.history.splice(0, this.history.length - MAX_REMEMBERED_EXCHANGES);
        }
      }
      this.lastReplyText = parsedReply.spokenText;
      this.onStatusChanged();

      if (parsedReply.spokenText) {
        const speech = await this.deps.providers.speech.synthesize(parsedReply.spokenText, requestAbort.signal);
        if (requestAbort.signal.aborted) return;
        // Playback start flips us to "responding"; the promise resolves at the end.
        await this.engine?.speak({
          text: parsedReply.spokenText,
          audio: speech ? { bytes: speech.audioBytes, mimeType: speech.mimeType } : null,
        });
      }
      await pointing;
    } catch (error) {
      if (requestAbort.signal.aborted) return;
      this.reportError(error instanceof Error ? error.message : String(error));
    } finally {
      // The close-up path keeps full-resolution pixels in memory; zero them whatever happened.
      await pointing.catch(() => {});
      wipeCapturePixels(captures);
    }

    this.finishRequest(requestAbort);
  }

  /** Forgets a capture started for a recording that will not be used, zeroing any full-resolution pixels it holds. */
  private dropPendingCapture(): void {
    const pending = this.pendingCapture;
    this.pendingCapture = null;
    this.pendingUia = null;
    pending?.then(wipeCapturePixels, () => {});
  }

  /** Returns to idle, but only if this request is still the current one. */
  private finishRequest(requestAbort: AbortController): void {
    if (this.currentRequestAbort !== requestAbort) return;
    this.currentRequestAbort = null;
    this.setState("idle");
    this.scheduleTransientHide();
  }

  /**
   * Resolves what the model pointed at and flies the arrow there. A [BOX] answer is refined by a
   * second, close-up look when the full-resolution pixels are available; any failure falls back to
   * the first answer, so pointing can only get better, never disappear.
   */
  private async pointAtTarget(
    parsedReply: PointParseResult,
    captures: ScreenCapture[],
    question: string,
    signal: AbortSignal,
    controls: UiaSnapshot | null = null,
  ): Promise<void> {
    if (!parsedReply.coordinate && !parsedReply.box && parsedReply.elementId === null && parsedReply.phrase === null) return;

    // 1. Exact: a control (or words) that Windows itself located. Falls through to the screenshot answer if not found.
    if (await this.pointAtExact(parsedReply, controls, signal)) return;
    if (!parsedReply.coordinate && !parsedReply.box) return;

    const requestedScreen =
      parsedReply.screenNumber !== null && parsedReply.screenNumber >= 1 && parsedReply.screenNumber <= captures.length
        ? captures[parsedReply.screenNumber - 1]
        : undefined;
    const targetCapture = requestedScreen ?? captures.find((capture) => capture.isCursorScreen);
    if (!targetCapture) return;

    const screenshotSize = { width: targetCapture.screenshotWidth, height: targetCapture.screenshotHeight };
    const coarseInScreenshot = parsedReply.box
      ? boxCentreInPixels(parsedReply.box, screenshotSize)
      : (parsedReply.coordinate as Point);
    let displayLocalPoint = screenshotPointToDisplayLocal(coarseInScreenshot, screenshotSize, targetCapture.displayBounds);

    const { displayBounds } = targetCapture;
    if (
      parsedReply.box &&
      targetCapture.pixels &&
      this.deps.refinePoint &&
      shouldRefine(parsedReply.box, { width: displayBounds.width, height: displayBounds.height })
    ) {
      try {
        const refined = await this.deps.refinePoint({
          chat: this.deps.providers.chat,
          frame: targetCapture.pixels,
          displayBounds,
          coarse: { x: displayBounds.x + displayLocalPoint.x, y: displayBounds.y + displayLocalPoint.y },
          question,
          signal,
        });
        if (refined) displayLocalPoint = { x: refined.x - displayBounds.x, y: refined.y - displayBounds.y };
      } catch {
        // keep the coarse answer
      }
    }
    if (signal.aborted) return;

    this.deps.overlays.pointAt(targetCapture.display.id, {
      x: displayLocalPoint.x,
      y: displayLocalPoint.y,
      label: parsedReply.label && parsedReply.label !== "none" ? parsedReply.label : null,
    });
  }

  /** Points at a control the model named by number, or at words found in the window's text. True if it did. */
  private async pointAtExact(parsedReply: PointParseResult, controls: UiaSnapshot | null, signal: AbortSignal): Promise<boolean> {
    const uiaMap = this.deps.uiaMap;
    if (!uiaMap) return false;
    let rects: PixelRect[] = [];
    if (parsedReply.elementId !== null) {
      const control = controls?.elements.find((element) => element.id === parsedReply.elementId); // an invented number finds nothing
      if (control) rects = [control.rect];
    } else if (parsedReply.phrase !== null) {
      rects = await uiaMap.findText(parsedReply.phrase).catch(() => []);
    }
    if (signal.aborted) return true;
    if (rects.length === 0) return false;

    const first = uiaMap.toDisplayLocal(rects[0]);
    if (!first) return false;
    // The arrow goes to the first rectangle; the glow covers all of them that are on the same display.
    const sameDisplay = rects
      .map((rect) => uiaMap.toDisplayLocal(rect))
      .filter((local): local is NonNullable<typeof local> => local !== null && local.displayId === first.displayId)
      .map((local) => local.rect);
    this.deps.overlays.highlight?.(first.displayId, sameDisplay);
    this.deps.overlays.pointAt(first.displayId, {
      x: first.rect.x + first.rect.width / 2,
      y: first.rect.y + first.rect.height / 2,
      label: parsedReply.label && parsedReply.label !== "none" ? parsedReply.label : null,
    });
    return true;
  }

  handleSpeechStarted(): void {
    if (this.state === "processing") this.setState("responding");
  }

  // ---- lifecycle helpers -------------------------------------------------

  /** Aborts any in-flight request, speech or microphone session. */
  private interruptEverything(): void {
    this.deps.overlays.clearHighlight?.(); // a new interaction removes the previous answer's glow
    this.currentRequestAbort?.abort();
    this.currentRequestAbort = null;
    this.discardAskArtifacts();
    if (this.askInFlight) {
      // An answer was still being produced for the pop-up: the newer interaction replaces it.
      this.askInFlight = false;
      this.deps.answerPopup?.hide();
    }
    this.engine?.stopSpeaking();
    // Cancel the recording we are waiting on (listening OR waiting for its clip) and
    // forget it, so its clip can never be accepted later.
    if (this.activeRecordingSession !== null) this.engine?.cancelListening();
    this.activeRecordingSession = null;
    this.listeningMode = null;
    this.dropPendingCapture();
    if (this.transientHideTimer) clearTimeout(this.transientHideTimer);
    this.transientHideTimer = null;
  }

  private showBuddyForInteraction(): void {
    if (this.transientHideTimer) clearTimeout(this.transientHideTimer);
    this.transientHideTimer = null;
    this.deps.overlays.setBuddyVisible(true);
  }

  /**
   * "Transient mode" (always-show off): once speech and any pointing flight
   * have finished, fade the buddy out after a short pause.
   */
  private scheduleTransientHide(): void {
    if (this.deps.settings.alwaysShowBuddy) return;
    if (this.transientHideTimer) clearTimeout(this.transientHideTimer);

    const hideWhenQuiet = () => {
      if (this.state !== "idle") return;
      if (this.deps.overlays.isPointing) {
        this.transientHideTimer = setTimeout(hideWhenQuiet, 200);
        return;
      }
      this.transientHideTimer = setTimeout(() => {
        if (this.state === "idle" && !this.deps.overlays.isPointing) this.deps.overlays.setBuddyVisible(false);
      }, TRANSIENT_HIDE_DELAY_MS);
    };
    hideWhenQuiet();
  }
}
