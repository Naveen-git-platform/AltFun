import { BrowserWindow, ipcMain, type IpcMainEvent } from "electron";
import { Channels, type EngineRecordingReady, type EngineSpeakRequest } from "../shared/ipc";
import { parseRecordingPayload } from "./engineValidation";

export interface EngineEvents {
  onRecordingReady(recording: EngineRecordingReady): void;
  onAudioLevel(level: number): void;
  onSpeechStarted(): void;
  onSpeechEnded(): void;
  onError(message: string): void;
}

/**
 * The hidden window that owns microphone and audio output. Shared with the
 * doctor so the preflight tests the exact same window configuration.
 */
export function createEngineWindow(preloadScriptPath: string): BrowserWindow {
  return new BrowserWindow({
    show: false,
    webPreferences: {
      preload: preloadScriptPath,
      contextIsolation: true,
      sandbox: true,
      // A hidden window is throttled by default, which stalls audio capture.
      backgroundThrottling: false,
      // Replies play with no user click in this window. Electron already defaults
      // to this, but it is stated explicitly (and `npm run doctor` verifies it) so a
      // change of defaults can't silently turn spoken replies into NotAllowedError.
      autoplayPolicy: "no-user-gesture-required",
    },
  });
}

/**
 * Main-process handle on the hidden "engine" window, which owns the
 * microphone and audio playback (both browser APIs). Everything crossing this
 * boundary is plain data.
 */
export class EngineBridge {
  private readonly engineWindow: BrowserWindow;
  private pendingSpeechResolvers: Array<() => void> = [];

  constructor(preloadScriptPath: string, engineHtmlPath: string, events: EngineEvents) {
    this.engineWindow = createEngineWindow(preloadScriptPath);
    void this.engineWindow.loadFile(engineHtmlPath);

    // Only accept messages from our own engine window.
    const fromEngine =
      (handler: (payload: any) => void) => (event: IpcMainEvent, payload: unknown) => {
        if (event.sender === this.engineWindow.webContents) handler(payload);
      };

    ipcMain.on(
      Channels.engineRecordingReady,
      fromEngine((payload) => {
        const recording = parseRecordingPayload(payload);
        if (recording) events.onRecordingReady(recording);
        else events.onError("The audio window sent a malformed recording.");
      }),
    );
    ipcMain.on(Channels.engineAudioLevel, fromEngine((level) => events.onAudioLevel(level)));
    ipcMain.on(Channels.engineError, fromEngine((message) => events.onError(String(message))));
    ipcMain.on(Channels.engineSpeechStarted, fromEngine(() => events.onSpeechStarted()));
    ipcMain.on(
      Channels.engineSpeechEnded,
      fromEngine(() => {
        this.settleSpeechPromises();
        events.onSpeechEnded();
      }),
    );
  }

  startListening(sessionId: number): void {
    this.engineWindow.webContents.send(Channels.engineStartListening, { sessionId });
  }

  /**
   * The talk key has been held alone for a moment: open the microphone now, ahead of the confirmed hold, so
   * recording starts without waiting. Frames are kept in memory only; the engine drops them again on
   * disarm (or by itself after a few seconds) if no recording follows.
   */
  arm(): void {
    this.engineWindow.webContents.send(Channels.engineArm);
  }

  /** The key press turned out not to be a request to talk: release the armed microphone. */
  disarm(): void {
    this.engineWindow.webContents.send(Channels.engineDisarm);
  }

  /** Stops the microphone; the engine then sends `engineRecordingReady`. */
  stopListening(): void {
    this.engineWindow.webContents.send(Channels.engineStopListening);
  }

  /** Stops the microphone and discards the clip. */
  cancelListening(): void {
    this.engineWindow.webContents.send(Channels.engineCancelListening);
  }

  /** Resolves when playback ends (or is stopped). */
  speak(request: EngineSpeakRequest): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pendingSpeechResolvers.push(resolve);
      this.engineWindow.webContents.send(Channels.engineSpeak, request);
    });
  }

  stopSpeaking(): void {
    this.engineWindow.webContents.send(Channels.engineStopSpeaking);
    this.settleSpeechPromises();
  }

  private settleSpeechPromises(): void {
    const resolvers = this.pendingSpeechResolvers;
    this.pendingSpeechResolvers = [];
    for (const resolve of resolvers) resolve();
  }

  destroy(): void {
    this.settleSpeechPromises();
    this.engineWindow.destroy();
  }
}
