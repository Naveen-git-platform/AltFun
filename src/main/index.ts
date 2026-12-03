import {
  app,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  session,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captureAllScreens } from "./capture";
import { Companion } from "./companion";
import { runDoctor } from "./doctor/run";
import { AnswerPopup } from "./ask/answerPopup";
import { createSelectionDependencies } from "./ask/electronAdapters";
import { refineByZoom } from "./pointing/zoomRefine";
import { createVoiceProbe } from "./devtools/voiceTest";
import { SelectionService } from "./ask/selectionService";
import { chordNeedsSystemMenuBlock, createSystemMenuBlocker, type SystemMenuBlocker } from "./keys/blocker";
import { LaunchAtLogin } from "./loginItem";
import { physicalRectToDisplayLocal } from "./pointing/uiaCoordinates";
import { launchPowerShellHelper, UiaService } from "./pointing/uiaService";
import { electronCipher, electronKeyFile } from "./keys/keyFile";
import { describeKeyStatus, isPlausibleApiKey, KeyStore, type StoredKeyName } from "./keys/keyStore";
import { verifyApiKey, type KeyProvider } from "./keys/keyTest";
import { HotkeyManager } from "./keys/hotkeyManager";
import { checkHotkey, DEFAULT_HOTKEYS, HOTKEY_NAMES } from "./keys/hotkeyRules";
import { createWindowsKeyReader } from "./keys/keyboard";
import { runAskTest } from "./devtools/askTest";
import { runKeyProbe } from "./keys/probe";
import { parseChord } from "./keys/virtualKeys";
import { parseDoctorArgs } from "./doctor/options";
import { loadConfig, persistSettings } from "./config";
import { EngineBridge } from "./engine";
import { OverlayManager } from "./overlays";
import { PanelWindow } from "./panel";
import { createChatProvider, createProviders } from "./providers/registry";
import { fetchOpenRouterVisionModels, type OpenRouterModelInfo } from "./providers/openrouter/catalog";
import { isChatProviderId, isPlausibleModelId } from "./providerConfig";
import { screenCaptureCheck } from "./doctor/desktopChecks";
import { createRedactor, runChecks, type Check } from "./doctor/framework";
import { geminiKeyCheck, openRouterKeyCheck, openRouterModelCheck } from "./doctor/liveChecks";
import {
  geminiReachabilityCheck,
  keyPresenceChecks,
  openRouterCatalogCheck,
  openRouterReachabilityCheck,
} from "./doctor/networkChecks";
import {
  Channels,
  type DiagnosticItem,
  type HotkeyId,
  type HotkeyInfo,
  type ModelChoice,
  type PanelMessage,
  type SaveKeyResult,
  type SetHotkeyResult,
} from "../shared/ipc";

// esbuild emits dist/main/index.js, so renderer assets sit one level up.
const distRoot = path.join(__dirname, "..");
const preloadScriptPath = path.join(distRoot, "preload", "preload.js");
const rendererFile = (name: string) => path.join(distRoot, "renderer", name);
const isSelfTest = process.argv.includes("--selftest");
const isDoctor = process.argv.includes("--doctor");
const isKeyProbe = process.argv.includes("--keyprobe");
const isAskTest = process.argv.includes("--asktest");
const isPointTest = process.argv.includes("--pointtest");
const isRealAppTest = process.argv.includes("--realapptest");
const isDisplayTest = process.argv.includes("--displaytest");
const isVoiceTest = process.argv.includes("--voicetest");

// The self-test changes settings through the panel; never let that touch the user's real settings file.
if (isSelfTest || isAskTest || isPointTest || isRealAppTest || isDisplayTest || isVoiceTest) app.setPath("userData", path.join(os.tmpdir(), "altfun-selftest"));
// The ask test must start from default settings, not whatever an earlier self-test left behind.
if (isAskTest || isPointTest || isRealAppTest || isVoiceTest) fs.rmSync(path.join(os.tmpdir(), "altfun-selftest", "settings.json"), { force: true });

app.setAppUserModelId("com.altfun.app");

// The doctor is a one-shot diagnostic that must work even while AltFun is running.
if (!isDoctor && !isKeyProbe && !isPointTest && !isRealAppTest && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app
    .whenReady()
    .then(isDoctor ? startDoctor : isKeyProbe ? startKeyProbe : isPointTest ? startPointTest : isRealAppTest ? startRealAppTest : start)
    .catch((error) => {
      // A throw during startup would otherwise leave an invisible process holding the single-instance lock.
      console.error("AltFun failed to start:", error);
      app.exit(1);
    });
}

// A tray app has no main window, so closing windows must not quit it.
app.on("window-all-closed", () => {});

/** `npm run pointtest`: measures pointing accuracy (see devtools/pointTest.ts). Needs a real key; uses AltFun's own test page. */
async function startPointTest(): Promise<void> {
  const flag = (name: string) => process.argv.find((argument) => argument.startsWith("--" + name + "="))?.split("=")[1];
  const config = loadConfig();
  const exitCode = await (async () => {
    try {
      const { runPointTestOnTestPage } = await import("./devtools/pointTest");
      await runPointTestOnTestPage(config, {
        variantIds: (flag("variants") ?? "box,shipped").split(","),
        models: (flag("models") ?? config.geminiChatModel).split(","),
        offsetPx: Number(flag("offset") ?? 0),
        limit: flag("limit") ? Number(flag("limit")) : null,
        reportDirectory: path.join(app.getAppPath(), "docs", "measurements"),
      });
      return 0;
    } catch (error) {
      console.error("pointtest failed:", error);
      return 1;
    }
  })();
  app.exit(exitCode);
}

/** `npm run realapptest`: measures pointing accuracy on real apps with Windows UI Automation as ground truth (see devtools/realAppTest.ts). */
async function startRealAppTest(): Promise<void> {
  const flag = (name: string) => process.argv.find((argument) => argument.startsWith("--" + name + "="))?.split("=")[1];
  const config = loadConfig();
  const exitCode = await (async () => {
    try {
      const { runRealAppTest } = await import("./devtools/realAppTest");
      await runRealAppTest(config, {
        variantIds: (flag("variants") ?? "shipped,uia").split(","),
        models: (flag("models") ?? config.geminiChatModel).split(","),
        perApp: Number(flag("per-app") ?? 15),
        onlyApps: flag("apps") ? flag("apps")!.split(",") : [],
        offsetPx: Number(flag("offset") ?? 0),
        dry: flag("dry") === "1",
        reportDirectory: path.join(app.getAppPath(), "docs", "measurements"),
        scriptPath: path.join(app.getAppPath(), "scripts", "uia.ps1"),
      });
      return 0;
    } catch (error) {
      console.error("realapptest failed:", error);
      return 1;
    }
  })();
  app.exit(exitCode);
}

/** `npm run keyprobe`: shows which keys Windows reports (to find out what Fn+Alt really sends). */
async function startKeyProbe(): Promise<void> {
  const reader = createWindowsKeyReader();
  if (!reader) {
    console.log("The Windows keyboard reader could not start, so keys cannot be probed.");
    app.exit(1);
    return;
  }
  const secondsFlag = process.argv.find((argument) => argument.startsWith("--seconds="));
  const seconds = Math.min(120, Math.max(5, Number(secondsFlag?.split("=")[1]) || 20));
  await runKeyProbe((code) => reader.isDown(code), seconds, console.log);
  app.exit(0);
}

async function startDoctor(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "media");
  });
  let exitCode = 1;
  try {
    exitCode = await runDoctor({
      config: loadConfig(),
      options: parseDoctorArgs(process.argv),
      preloadScriptPath,
      rendererFile,
    });
  } catch (error) {
    console.error("doctor crashed:", error);
  }
  app.exit(exitCode);
}

async function start(): Promise<void> {
  // Keys typed into the panel are kept encrypted (Windows DPAPI); keys from the environment still win.
  const keyStore = new KeyStore(electronCipher(), electronKeyFile());
  let storedKeys = keyStore.load();
  const config = loadConfig(storedKeys);

  if (isSelfTest || isVoiceTest) {
    // Surface renderer errors (including CSP violations) in the terminal.
    app.on("web-contents-created", (_event, webContents) => {
      webContents.on("console-message", (event: any) => {
        console.log(`[renderer:${event.level}] ${event.message}`);
      });
    });
  }

  // Only our own local pages ever run here; allow the microphone for them.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "media");
  });

  const overlays = new OverlayManager(preloadScriptPath, rendererFile("overlay.html"));
  // Declared first so the Pause callback below can start/stop it.
  let hotkeys: HotkeyManager | null = null;
  let refreshTrayMenu: () => void = () => {};
  const answerPopup = new AnswerPopup(preloadScriptPath, rendererFile("answer.html"));
  // `npm run voicetest` times each stage of the spoken round trip (see devtools/voiceTest.ts).
  const voiceProbe = isVoiceTest ? createVoiceProbe() : null;
  // Windows UI Automation: exact positions of buttons and text. The helper starts now so the first question
  // does not wait for it; if it cannot run, AltFun simply points from the screenshot alone.
  const uia = new UiaService(launchPowerShellHelper, process.pid);
  uia.warmUp();
  const selectionDependencies = createSelectionDependencies();
  const selection = new SelectionService(selectionDependencies);
  const companion = new Companion({
    settings: config,
    providers: voiceProbe ? voiceProbe.wrapProviders(createProviders(config)) : createProviders(config),
    overlays,
    engine: null,
    // Full-resolution pixels are kept in memory only so the arrow can be placed from a close-up;
    // the Companion zeroes them as soon as the reply is done.
    captureScreens: () => captureAllScreens({ retainPixels: true }),
    uiaMap: {
      snapshot: () => uia.snapshot(1500),
      findText: (phrase) => uia.findText(phrase),
      // UI Automation reports physical pixels; the overlay works in display-local DIPs.
      toDisplayLocal: (rect) => physicalRectToDisplayLocal(screen, rect),
    },
    refinePoint: (input) => refineByZoom({ ...input, encodeJpeg: selectionDependencies.encodeJpeg }),
    selection,
    answerPopup,
    saveAlwaysShowBuddy: (alwaysShowBuddy) => persistSettings({ alwaysShowBuddy }),
    savePaused: (paused) => persistSettings({ paused }),
    onPausedChanged: (paused) => {
      // While paused nothing may react to the keyboard at all (except the pause shortcut, to resume).
      hotkeys?.setPaused(paused);
      refreshTrayMenu();
    },
    redact: createRedactor(() => [config.geminiApiKey, config.openRouterApiKey]),
  });

  const engine = new EngineBridge(preloadScriptPath, rendererFile("engine.html"), {
    onRecordingReady: (recording) => {
      voiceProbe?.noteRecording(recording);
      void companion.handleRecording(recording);
    },
    onAudioLevel: (level) => {
      voiceProbe?.noteAudioLevel(level);
      companion.handleAudioLevel(level);
    },
    onSpeechStarted: () => {
      voiceProbe?.noteSpeechStarted();
      companion.handleSpeechStarted();
    },
    onSpeechEnded: () => {},
    onError: (message) => companion.handleEngineError(message),
  });
  voiceProbe?.instrumentEngine(engine);
  companion.attachEngine(engine);

  // ---- keyboard shortcuts: talk (hold / double-tap), circle and ask, pause ----
  // The Alt+Space blocker swallows Space, which hides it from Windows' key table; it reports it back here.
  const keyReader = createWindowsKeyReader((virtualKey) => hotkeys?.isVirtualKeyHeld(virtualKey) ?? false);
  const currentBindings = (): Record<HotkeyId, string> => ({ talk: config.holdKeys, ask: config.askKeys, pause: config.pauseKeys });
  /** Makes the labels the panel and the companion show match the shortcuts that are really being watched. */
  const syncHotkeyLabels = () => {
    config.holdKeysLabel = hotkeys?.label("talk") ?? null;
    config.askKeysLabel = hotkeys?.label("ask") ?? null;
  };
  if (keyReader) {
    hotkeys = new HotkeyManager({
      keyReader,
      onTalkGesture: (gesture) => {
        if (gesture === "hold-start") companion.beginPushToTalk();
        else if (gesture === "hold-end") companion.endPushToTalk();
        else if (gesture === "hold-cancel") companion.cancelPushToTalk();
        else if (gesture === "arm") companion.armMicrophone();
        else if (gesture === "disarm") companion.disarmMicrophone();
        else companion.toggleHandsFree();
      },
      onAskGesture: (gesture) => {
        if (gesture === "hold-start") companion.beginAskSelection();
        else if (gesture === "hold-end") companion.endAskSelection();
        else if (gesture === "hold-cancel") companion.cancelAskSelection();
        // a double-tap of the ask keys has no meaning
      },
      onPauseKey: () => companion.setPaused(!config.paused),
      createBlocker: createSystemMenuBlocker,
      reportProblem: (message) => companion.reportStartupProblem(message),
    });
    hotkeys.apply(currentBindings(), config.paused);
    syncHotkeyLabels();
  }

  overlays.rebuildForCurrentDisplays();
  overlays.setBuddyVisible(config.alwaysShowBuddy && !config.paused);
  // Windows fires several display events in a burst (plug, resolution, DPI, work area):
  // rebuild once after it settles instead of destroying windows mid-flight each time.
  let rebuildTimer: NodeJS.Timeout | null = null;
  const rebuildOverlays = () => {
    if (rebuildTimer) clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => overlays.rebuildForCurrentDisplays(), 400);
  };
  screen.on("display-added", rebuildOverlays);
  screen.on("display-removed", rebuildOverlays);
  screen.on("display-metrics-changed", rebuildOverlays);

  // ---- tray + panel ------------------------------------------------------
  const tray = new Tray(nativeImage.createFromPath(path.join(distRoot, "..", "assets", "tray.png")));
  tray.setToolTip("AltFun");
  const panel = new PanelWindow(preloadScriptPath, rendererFile("panel.html"), tray);
  tray.on("click", () => panel.toggle());
  refreshTrayMenu = () => {
    tray.setToolTip(config.paused ? "AltFun (paused)" : "AltFun");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: config.paused ? "Resume AltFun" : "Pause AltFun", click: () => companion.setPaused(!config.paused) },
        { type: "separator" },
        { label: "Quit AltFun", click: () => app.quit() },
      ]),
    );
  };
  refreshTrayMenu();

  // Windows remembers the launch-at-login choice itself; only the installed app may register.
  const launchAtLogin = new LaunchAtLogin(app, app.isPackaged);
  const hotkeyInfo = (): Record<HotkeyId, HotkeyInfo> => {
    const bindings = currentBindings();
    const info = (id: HotkeyId, optional: boolean): HotkeyInfo => ({
      chord: bindings[id],
      name: HOTKEY_NAMES[id],
      isDefault: bindings[id] === DEFAULT_HOTKEYS[id],
      optional,
    });
    return { talk: info("talk", false), ask: info("ask", true), pause: info("pause", true) };
  };
  const panelMessage = (): PanelMessage => ({
    ...companion.getStatus(),
    launchAtLogin: launchAtLogin.state(),
    // Where each key comes from, never the key itself.
    keys: describeKeyStatus(storedKeys, { gemini: config.geminiApiKey, openrouter: config.openRouterApiKey }, keyStore.canStore),
    hotkeys: hotkeyInfo(),
  });
  const pushStatusToPanel = () => {
    if (!panel.webContents.isDestroyed()) panel.webContents.send(Channels.panelStatus, panelMessage());
  };
  companion.setStatusListener(pushStatusToPanel);

  // Every window shares one preload bridge, so the channel allow-list alone can't tell windows apart.
  // Panel-only actions (ask, quit, settings, diagnostics) are accepted from the panel window and no other.
  const fromPanel =
    <Args extends unknown[]>(handler: (...args: Args) => void) =>
    (event: IpcMainEvent, ...args: Args) => {
      if (event.sender === panel.webContents) handler(...args);
    };
  const invokeFromPanel =
    <Result>(handler: () => Result) =>
    (event: IpcMainInvokeEvent): Result => {
      if (event.sender !== panel.webContents) throw new Error("Not allowed from this window.");
      return handler();
    };

  ipcMain.handle(Channels.panelGetStatus, invokeFromPanel(() => panelMessage()));
  ipcMain.on(
    Channels.panelAsk,
    fromPanel((text: unknown) => {
      if (typeof text === "string") void companion.handleUserUtterance(text);
    }),
  );
  ipcMain.on(Channels.panelToggleListening, fromPanel(() => companion.toggleListening()));
  ipcMain.on(
    Channels.panelSetAlwaysShowBuddy,
    fromPanel((value: unknown) => companion.setAlwaysShowBuddy(value === true)),
  );
  ipcMain.on(Channels.panelQuit, fromPanel(() => app.quit()));
  ipcMain.on(Channels.panelSetPaused, fromPanel((value: unknown) => companion.setPaused(value === true)));
  // ---- API keys typed into the panel ------------------------------------------
  const KEY_PROVIDERS: Record<KeyProvider, { name: StoredKeyName; page: string }> = {
    gemini: { name: "GEMINI_API_KEY", page: "https://aistudio.google.com/apikey" },
    openrouter: { name: "OPENROUTER_API_KEY", page: "https://openrouter.ai/keys" },
  };
  const isKeyProvider = (value: unknown): value is KeyProvider => value === "gemini" || value === "openrouter";
  /** Re-reads the effective keys (environment still wins) and rebuilds the providers so the change is live. */
  const applyKeys = () => {
    const fresh = loadConfig(storedKeys);
    config.geminiApiKey = fresh.geminiApiKey;
    config.openRouterApiKey = fresh.openRouterApiKey;
    companion.setProviders(createProviders(config));
    pushStatusToPanel();
  };
  ipcMain.handle(Channels.panelSaveKey, async (event, payload: unknown): Promise<SaveKeyResult> => {
    if (event.sender !== panel.webContents) throw new Error("Not allowed from this window.");
    const request = payload as { provider?: unknown; key?: unknown } | null;
    const provider = request?.provider;
    const key = typeof request?.key === "string" ? request.key.trim() : request?.key;
    if (!isKeyProvider(provider) || !isPlausibleApiKey(key)) {
      return { saved: false, accepted: false, message: "That does not look like an API key. Paste the whole key, with no spaces." };
    }
    if (!keyStore.canStore) {
      return { saved: false, accepted: false, message: "Windows cannot encrypt keys for this account, so AltFun will not save it. Put the key in a .env file instead (see README)." };
    }
    const outcome = await verifyApiKey(provider, key);
    if (outcome.rejected) return { saved: false, accepted: false, message: outcome.message };
    if (!keyStore.set(KEY_PROVIDERS[provider].name, key)) {
      return { saved: false, accepted: false, message: "The key could not be saved." };
    }
    storedKeys = keyStore.load();
    applyKeys();
    return { saved: true, accepted: outcome.accepted, message: outcome.message };
  });
  ipcMain.on(
    Channels.panelRemoveKey,
    fromPanel((provider: unknown) => {
      if (!isKeyProvider(provider)) return;
      keyStore.remove(KEY_PROVIDERS[provider].name);
      storedKeys = keyStore.load();
      applyKeys();
    }),
  );
  ipcMain.on(
    Channels.panelOpenKeyPage,
    fromPanel((provider: unknown) => {
      // The address comes from this table, never from the window.
      if (isKeyProvider(provider)) void shell.openExternal(KEY_PROVIDERS[provider].page);
    }),
  );

  // ---- shortcuts changed in the panel (input from a window is untrusted: it is validated) ----
  const isHotkeyId = (value: unknown): value is HotkeyId => value === "talk" || value === "ask" || value === "pause";
  const setBinding = (id: HotkeyId, chord: string): void => {
    const next = { ...currentBindings(), [id]: chord };
    config.holdKeys = next.talk;
    config.askKeys = next.ask;
    config.pauseKeys = next.pause;
    persistSettings({ hotkeys: next });
    hotkeys?.apply(next, config.paused);
    syncHotkeyLabels();
    pushStatusToPanel();
  };
  ipcMain.handle(Channels.panelSetHotkey, (event, payload: unknown): SetHotkeyResult => {
    if (event.sender !== panel.webContents) throw new Error("Not allowed from this window.");
    const request = payload as { id?: unknown; chord?: unknown } | null;
    if (!isHotkeyId(request?.id) || typeof request?.chord !== "string" || request.chord.length > 60) {
      return { ok: false, error: "That shortcut was not understood." };
    }
    if (!hotkeys) return { ok: false, error: "Keyboard shortcuts are unavailable on this system." };
    const check = checkHotkey(request.id, request.chord, currentBindings());
    if (!check.ok) return { ok: false, error: check.error };
    setBinding(request.id, check.chord ?? "");
    return { ok: true };
  });
  ipcMain.on(
    Channels.panelResetHotkey,
    fromPanel((id: unknown) => {
      if (isHotkeyId(id) && hotkeys) setBinding(id, DEFAULT_HOTKEYS[id]);
    }),
  );

  ipcMain.on(
    Channels.panelSetLaunchAtLogin,
    fromPanel((value: unknown) => {
      if (typeof value !== "boolean") return; // input from a window is untrusted
      launchAtLogin.setEnabled(value);
      pushStatusToPanel();
    }),
  );

  // The answer pop-up: copy puts MAIN's copy of the text on the clipboard (the page never supplies it).
  const fromAnswerPopup =
    (handler: () => void) =>
    (event: IpcMainEvent) => {
      if (answerPopup.webContents && event.sender === answerPopup.webContents) handler();
    };
  ipcMain.on(Channels.answerCopy, fromAnswerPopup(() => void clipboard.writeText(answerPopup.textToCopy)));
  ipcMain.on(Channels.answerClose, fromAnswerPopup(() => answerPopup.hide()));

  // ---- provider settings (input from a window is untrusted: validate it) ------
  ipcMain.on(
    Channels.panelSetChatProvider,
    fromPanel((value: unknown) => {
      if (!isChatProviderId(value)) return;
      config.chatProvider = value;
      persistSettings({ chatProvider: value });
      companion.setChatProvider(createChatProvider(config));
    }),
  );
  ipcMain.on(
    Channels.panelSetOpenRouterModel,
    fromPanel((value: unknown) => {
      if (!isPlausibleModelId(value)) return;
      config.openRouterModel = value;
      persistSettings({ openRouterModel: value });
      companion.setChatProvider(createChatProvider(config)); // rebuild so the new model is used
    }),
  );

  // The public catalog changes slowly; cache it so opening the dropdown is instant.
  let catalogCache: { fetchedAt: number; models: OpenRouterModelInfo[] } | null = null;
  ipcMain.handle(Channels.panelListModels, async (event): Promise<ModelChoice[]> => {
    if (event.sender !== panel.webContents) throw new Error("Not allowed from this window.");
    if (!catalogCache || Date.now() - catalogCache.fetchedAt > 10 * 60_000) {
      catalogCache = { fetchedAt: Date.now(), models: await fetchOpenRouterVisionModels() };
    }
    return catalogCache.models.map(({ id, name, isFree }) => ({ id, name, isFree }));
  });

  // The panel's "Run checks" button: the checks that are safe to run inside the live app.
  ipcMain.handle(Channels.panelRunDiagnostics, async (event): Promise<DiagnosticItem[]> => {
    if (event.sender !== panel.webContents) throw new Error("Not allowed from this window.");
    const checks: Check[] = [
      ...keyPresenceChecks(config),
      geminiReachabilityCheck(),
      openRouterReachabilityCheck(),
      openRouterCatalogCheck(),
      screenCaptureCheck(),
      geminiKeyCheck(config),
      openRouterKeyCheck(config),
      openRouterModelCheck(config),
    ];
    const reports = await runChecks(checks, { redact: createRedactor(() => [config.geminiApiKey, config.openRouterApiKey]) });
    return reports.map(({ id, title, status, detail, fix }) => ({ id, title, status, detail, fix }));
  });
  ipcMain.on(Channels.overlayPointFinished, (_event, sequence: unknown) => {
    if (typeof sequence === "number") overlays.notifyPointFinished(sequence);
    pushStatusToPanel();
  });

  // ---- fallback hotkey ---------------------------------------------------
  // Only used when the keyboard-state reader could not start. Electron's globalShortcut reports
  // key-DOWN only, so this fallback is a plain toggle: press once to listen, again to send.
  if (!hotkeys?.hasTalk) {
    let hotkeyRegistered = false;
    try {
      // register() returns false when taken and THROWS on a malformed accelerator (bad ALTFUN_HOTKEY).
      hotkeyRegistered = globalShortcut.register(config.hotkey, () => companion.toggleListening());
    } catch (error) {
      console.warn(`[altfun] invalid hotkey "${config.hotkey}": ${String(error)}`);
    }
    if (!hotkeyRegistered) {
      // Tell the user in the panel, not just a console nobody sees.
      companion.reportStartupProblem(
        `Hold-to-talk is unavailable and the fallback hotkey ${config.hotkey} could not be registered. Use the panel's talk button, or set ALTFUN_HOTKEY.`,
      );
    }
  }

  app.on("will-quit", () => {
    hotkeys?.stopAll();
    uia.dispose();
    selection.discard();
    answerPopup.destroy();
    globalShortcut.unregisterAll();
    overlays.destroy();
    engine.destroy();
  });

  if (isSelfTest) await runSelfTest(overlays, panel, companion);
  if (isVoiceTest && voiceProbe) {
    // Spoken end-to-end test through the real microphone (devtools/voiceTest.ts). Chat is a stub: no screen content is sent.
    const { runVoiceTest } = await import("./devtools/voiceTest");
    const flagValue = process.argv.find((argument) => argument.startsWith("--phrases="))?.split("=")[1];
    const passed = await runVoiceTest({
      companion,
      probe: voiceProbe,
      reportDirectory: path.join(app.getAppPath(), "docs", "measurements"),
      phraseLimit: flagValue ? Number(flagValue) : null,
      autoOnly: process.argv.includes("--auto=1"),
    });
    app.exit(passed ? 0 : 1);
  }
  if (isDisplayTest) {
    // Hardware check of the multi-monitor logic: reports, then flies the arrow across every display (devtools/displayTest.ts).
    const { runDisplayTest } = await import("./devtools/displayTest");
    app.exit((await runDisplayTest(overlays)) ? 0 : 1);
  }
  if (isAskTest) {
    // End-to-end test of circle-to-ask with real keys, cursor, capture and model (see devtools/askTest.ts).
    const passed = await runAskTest({ companion, answerPopup, selection, overlays, snapshotDirectory: distRoot });
    app.exit(passed ? 0 : 1);
  }
}

/**
 * `electron . --selftest`: exercises the parts that need a real desktop
 * (display enumeration, capture, overlay flight) without any API keys, prints
 * a JSON report and exits.
 */
async function runSelfTest(overlays: OverlayManager, panel: PanelWindow, companion: Companion): Promise<void> {
  try {
    const captures = await captureAllScreens();
    const report = {
      displays: screen.getAllDisplays().map((display) => ({
        id: display.id,
        bounds: display.bounds,
        scaleFactor: display.scaleFactor,
      })),
      captures: captures.map((capture) => ({
        label: capture.label,
        screenshot: `${capture.screenshotWidth}x${capture.screenshotHeight}`,
        jpegKiB: Math.round((capture.jpegBase64.length * 3) / 4 / 1024),
      })),
      overlayCount: overlays.overlayCount,
    };
    console.log(`SELFTEST ${JSON.stringify(report)}`);

    // Fly the buddy to the centre of the primary display so it can be seen.
    const primary = captures[0];
    overlays.pointAt(primary.display.id, {
      x: primary.displayBounds.width / 2,
      y: primary.displayBounds.height / 2,
      label: "self test",
    });
    // Flight takes <=1.4s, then the label types out; snapshot once it has landed.
    await new Promise((resolve) => setTimeout(resolve, 2800));
    console.log(`SELFTEST overlay dom: ${await overlays.inspectOverlay(primary.display.id)}`);
    const snapshot = await overlays.snapshotOverlay(primary.display.id);
    if (snapshot) {
      const snapshotPath = path.join(distRoot, "selftest-overlay.png");
      fs.writeFileSync(snapshotPath, snapshot);
      console.log(`SELFTEST overlay snapshot: ${snapshotPath}`);
    }
    // The exact-control glow (issue #9): frame a made-up rectangle under the arrow and snapshot AltFun's own overlay.
    overlays.highlight(primary.display.id, [
      { x: primary.displayBounds.width / 2 - 140, y: primary.displayBounds.height / 2 + 40, width: 220, height: 56 },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    console.log(`SELFTEST highlight dom: ${await overlays.inspectOverlay(primary.display.id)}`);
    const highlightSnapshot = await overlays.snapshotOverlay(primary.display.id);
    if (highlightSnapshot) {
      const highlightPath = path.join(distRoot, "selftest-highlight.png");
      fs.writeFileSync(highlightPath, highlightSnapshot);
      console.log(`SELFTEST highlight snapshot: ${highlightPath}`);
    }
    // The Siri-style edge light (issue #13): look at it, and measure what it costs in CPU/GPU on THIS machine.
    overlays.clearHighlight();
    const sampleCpu = async (label: string, milliseconds: number) => {
      app.getAppMetrics(); // resets the counters
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
      const byType: Record<string, number> = {};
      for (const metric of app.getAppMetrics()) byType[metric.type] = (byType[metric.type] ?? 0) + metric.cpu.percentCPUUsage;
      const total = Object.values(byType).reduce((sum, value) => sum + value, 0);
      console.log(`SELFTEST cpu ${label}: total ${total.toFixed(1)}% of one core; ${JSON.stringify(Object.fromEntries(Object.entries(byType).map(([type, value]) => [type, Number(value.toFixed(1))])))}`);
    };
    overlays.setVoiceState("idle");
    await sampleCpu("edge light off", 3000);
    overlays.setVoiceState("listening");
    overlays.setAudioLevel(0.6);
    await new Promise((resolve) => setTimeout(resolve, 900));
    const auraSnapshot = await overlays.snapshotOverlay(primary.display.id);
    if (auraSnapshot) {
      const auraPath = path.join(distRoot, "selftest-aura.png");
      fs.writeFileSync(auraPath, auraSnapshot);
      console.log(`SELFTEST aura snapshot: ${auraPath}`);
    }
    await sampleCpu("edge light listening", 4000);
    overlays.setVoiceState("processing");
    await sampleCpu("edge light thinking", 3000);
    overlays.setVoiceState("idle");
    overlays.setAudioLevel(0);
    await selfTestPanel(panel, companion);
    await new Promise((resolve) => setTimeout(resolve, 300));
    app.exit(0);
  } catch (error) {
    console.error("SELFTEST FAILED", error);
    app.exit(1);
  }
}

/**
 * Drives the real panel page: switch provider to OpenRouter (which fetches the
 * live public catalog through main), then press "Run checks". Reads results
 * back from the DOM, so it proves the IPC wiring, not just that the HTML loads.
 */
async function selfTestPanel(panel: PanelWindow, companion: Companion): Promise<void> {
  panel.toggle(); // shows the window so it can be captured
  await new Promise((resolve) => setTimeout(resolve, 800));

  const dom = await panel.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const provider = document.getElementById('provider');
    provider.value = 'openrouter';
    provider.dispatchEvent(new Event('change'));
    await wait(3500);
    const groups = [...document.querySelectorAll('#orModel optgroup')].map((group) => group.label + ':' + group.children.length);
    const modelFieldHidden = document.getElementById('orModelField').hidden;
    document.getElementById('runChecks').click();
    await wait(9000);
    const rows = [...document.querySelectorAll('#diag div')].map((row) => row.textContent.slice(0, 110));
    // Pause / Resume through the real button, reading the page back each time.
    const snapshot = () => ({
      pill: document.getElementById('pill').textContent,
      pauseLabel: document.getElementById('pause').textContent,
      bannerShown: !document.getElementById('pausedBanner').hidden,
      askDisabled: document.getElementById('ask').disabled,
      hint: document.getElementById('hint').textContent.slice(0, 70),
    });
    const before = snapshot();
    document.getElementById('pause').click();
    await wait(600);
    const whilePaused = snapshot();
    document.getElementById('pause').click();
    await wait(600);
    const afterResume = snapshot();
    return JSON.stringify({ providerValue: provider.value, modelFieldHidden, groups, diagRows: rows.length, before, whilePaused, afterResume });
  })()`);
  console.log(`SELFTEST panel dom: ${dom}`);
  console.log(`SELFTEST companion settings: ${JSON.stringify(companion.getStatus().settings)}`);

  const image = await panel.webContents.capturePage();
  const shotPath = path.join(distRoot, "selftest-panel.png");
  fs.writeFileSync(shotPath, image.toPNG());
  console.log(`SELFTEST panel snapshot: ${shotPath}`);
}
