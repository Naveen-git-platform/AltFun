import { BrowserWindow, desktopCapturer, globalShortcut, screen, type Display } from "electron";
import { captureAllScreens } from "../capture";
import type { OverlayManager } from "../overlays";
import { PCM_WORKLET_SOURCE } from "../../shared/pcmWorklet";
import { RECORDING_SAMPLE_RATE, encodePcm16Wav } from "../../shared/recording";
import { chordNeedsSystemMenuBlock, createSystemMenuBlocker } from "../keys/blocker";
import { createWindowsKeyReader } from "../keys/keyboard";
import { launchPowerShellHelper, UiaService } from "../pointing/uiaService";
import { parseChord, type Chord } from "../keys/virtualKeys";
import type { Check } from "./framework";

/**
 * Checks that need a real Windows desktop. They run in Electron's main process
 * (or in a hidden renderer for browser-only APIs) and need no API key.
 */

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// ---- screen capture ----------------------------------------------------------

export function screenCaptureCheck(): Check {
  return {
    id: "desktop-capture",
    title: "Screen capture",
    group: "desktop",
    timeoutMs: 15000,
    async run() {
      const displays = screen.getAllDisplays();
      const captures = await captureAllScreens();
      if (captures.length < displays.length) {
        return {
          status: "warn",
          detail: `captured ${captures.length} of ${displays.length} displays`,
          fix: "Some display could not be matched to a capture source; multi-monitor pointing may be wrong.",
        };
      }
      const smallest = Math.min(...captures.map((capture) => (capture.jpegBase64.length * 3) / 4));
      const summary = captures.map((capture) => `${capture.screenshotWidth}x${capture.screenshotHeight}`).join(", ");
      // A JPEG of a real desktop is rarely under ~6 KiB; a black frame (protected content, GPU issue) is.
      if (smallest < 6 * 1024) {
        return {
          status: "warn",
          detail: `captured ${captures.length} display(s) (${summary}) but an image is suspiciously small`,
          fix: "The capture may be black. Try a different GPU driver/hardware-acceleration setting, or close DRM/protected windows.",
        };
      }
      return { status: "pass", detail: `${captures.length} display(s) captured as ${summary} JPEG` };
    },
  };
}

// ---- are our windows hidden from screenshots? ----------------------------------

/** Mean colour of a small block at the centre of a display's captured thumbnail. */
async function sampleCentreColour(display: Display): Promise<{ red: number; green: number; blue: number }> {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 320, height: 320 } });
  const source = sources.find((candidate) => candidate.display_id === String(display.id)) ?? sources[0];
  const { width, height } = source.thumbnail.getSize();
  const bitmap = source.thumbnail.toBitmap(); // BGRA, 4 bytes per pixel
  let red = 0, green = 0, blue = 0, count = 0;
  for (let offsetY = -3; offsetY < 3; offsetY++) {
    for (let offsetX = -3; offsetX < 3; offsetX++) {
      const index = ((Math.floor(height / 2) + offsetY) * width + Math.floor(width / 2) + offsetX) * 4;
      blue += bitmap[index];
      green += bitmap[index + 1];
      red += bitmap[index + 2];
      count++;
    }
  }
  return { red: red / count, green: green / count, blue: blue / count };
}

const isMagenta = (colour: { red: number; green: number; blue: number }) =>
  colour.red > 200 && colour.green < 90 && colour.blue > 200;

/**
 * Proves the privacy claim "the model never sees the buddy": show a magenta
 * square at screen centre with capture-exclusion ON and take a screenshot (must
 * not see it), then turn exclusion OFF and screenshot again as a *control* (must
 * see it). Without the control, "didn't see it" could just mean the test is broken.
 */
export function captureExcludesOwnWindowsCheck(): Check {
  return {
    id: "desktop-capture-exclusion",
    title: "Our windows are hidden from screen capture",
    group: "desktop",
    timeoutMs: 20000,
    async run() {
      const display = screen.getPrimaryDisplay();
      const marker = new BrowserWindow({
        x: Math.round(display.bounds.x + display.bounds.width / 2 - 100),
        y: Math.round(display.bounds.y + display.bounds.height / 2 - 100),
        width: 200,
        height: 200,
        frame: false,
        show: false,
        alwaysOnTop: true,
        focusable: false,
        skipTaskbar: true,
        resizable: false,
        backgroundColor: "#ff00ff",
      });
      try {
        await marker.loadURL('data:text/html,<body style="margin:0;background:%23ff00ff"></body>');
        marker.setAlwaysOnTop(true, "screen-saver");
        marker.setContentProtection(true);
        marker.showInactive();
        await sleep(500);
        const protectedColour = await sampleCentreColour(display);

        marker.setContentProtection(false);
        await sleep(500);
        const controlColour = await sampleCentreColour(display);

        if (!isMagenta(controlColour)) {
          return {
            status: "warn",
            detail: "could not verify: even an unprotected test window did not show up in a screenshot",
            fix: "Another window may have covered the screen centre, or capture is not seeing windows. Re-run with the desktop idle.",
          };
        }
        if (isMagenta(protectedColour)) {
          return {
            status: "fail",
            detail: "a protected window STILL appeared in the screenshot, so the model would see the buddy and panel",
            fix: "Capture exclusion needs Windows 10 version 2004 or newer. Update Windows, or tell me and I'll hide the overlay during capture instead.",
          };
        }
        return { status: "pass", detail: "protected window absent from the screenshot; unprotected control window present" };
      } finally {
        marker.destroy();
      }
    },
  };
}

// ---- overlays ---------------------------------------------------------------

export function overlayCheck(overlays: OverlayManager): Check {
  return {
    id: "desktop-overlays",
    title: "Overlay window on every display",
    group: "desktop",
    timeoutMs: 15000,
    async run() {
      const displays = screen.getAllDisplays();
      if (overlays.overlayCount !== displays.length) {
        return { status: "fail", detail: `${overlays.overlayCount} overlays for ${displays.length} displays` };
      }
      for (const display of displays) {
        let state: { triangleRect?: { w: number } } | null = null;
        for (let attempt = 0; attempt < 30 && !state; attempt++) {
          try {
            const raw = await overlays.inspectOverlay(display.id);
            if (raw) state = JSON.parse(raw);
          } catch {
            // page still loading
          }
          if (!state) await sleep(100);
        }
        if (!state?.triangleRect || state.triangleRect.w <= 0) {
          return {
            status: "fail",
            detail: `overlay on display ${display.id} never rendered its buddy`,
            fix: "The overlay page failed to load; run `npm run selftest` and read the renderer errors it prints.",
          };
        }
      }
      return { status: "pass", detail: `${displays.length} overlay window(s) loaded and rendering` };
    },
  };
}

// ---- hotkey ---------------------------------------------------------------------

export function hotkeyCheck(hotkey: string): Check {
  return {
    id: "desktop-hotkey",
    title: `Fallback toggle hotkey ${hotkey}`,
    group: "desktop",
    async run() {
      const registered = globalShortcut.register(hotkey, () => {});
      const confirmed = registered && globalShortcut.isRegistered(hotkey);
      globalShortcut.unregister(hotkey);
      return confirmed
        ? { status: "pass", detail: "can be registered system-wide" }
        : {
            status: "fail",
            detail: "another app already owns this shortcut (or it is invalid)",
            fix: "Choose a different combination with ALTFUN_HOTKEY, e.g. ALTFUN_HOTKEY=Control+Alt+J",
          };
    },
  };
}

// ---- renderer-side audio (needs a real browser context) ----------------------------

async function evaluate<T>(window: BrowserWindow, script: string): Promise<T> {
  return (await window.webContents.executeJavaScript(script, false)) as T;
}

export function microphoneCheck(window: BrowserWindow): Check {
  return {
    id: "desktop-mic-access",
    title: "Microphone access",
    group: "desktop",
    timeoutMs: 20000,
    async run() {
      const result = await evaluate<{ ok: boolean; reason?: string; inputs?: number; label?: string; muted?: boolean }>(
        window,
        `(async () => {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const inputs = devices.filter((device) => device.kind === 'audioinput');
          if (inputs.length === 0) return { ok: false, reason: 'no microphone devices found' };
          let stream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
          } catch (error) {
            return { ok: false, reason: error.name + ': ' + error.message, inputs: inputs.length };
          }
          const track = stream.getAudioTracks()[0];
          const info = { ok: track.readyState === 'live', muted: track.muted, label: track.label, inputs: inputs.length };
          stream.getTracks().forEach((candidate) => candidate.stop());
          return info;
        })()`,
      );
      if (!result.ok) {
        return {
          status: "fail",
          detail: result.reason ?? "microphone track not live",
          fix: "Windows Settings -> Privacy & security -> Microphone: allow desktop apps. Also confirm a default input device exists.",
        };
      }
      return {
        status: result.muted ? "warn" : "pass",
        detail: `${result.inputs} input device(s); using "${result.label}"${result.muted ? " (reports muted)" : ""}`,
        fix: result.muted ? "The device is muted at the OS level; unmute it in Windows sound settings." : undefined,
      };
    },
  };
}

/**
 * Runs the REAL recording worklet against the real microphone. The audio graph is built first, the way
 * the app keeps it warm between questions (issue #3); then the clock starts, the microphone is requested,
 * and the check waits for the first audio and reports how long that took (a slow start loses the first
 * words of every question). It then counts frames for one second: that measures the delivery RATE, which
 * is what "is the microphone working" means.
 */
export function recordingPipelineCheck(window: BrowserWindow): Check {
  return {
    id: "desktop-recording",
    title: "Recording pipeline (AudioWorklet, 16 kHz frames)",
    group: "desktop",
    timeoutMs: 20000,
    async run() {
      const result = await evaluate<{ ok: boolean; reason?: string; frames?: number; samplesPerFrame?: number; peakRms?: number; firstAudioMs?: number }>(
        window,
        `(async () => {
          let stream, context;
          try {
            context = new AudioContext({ sampleRate: ${RECORDING_SAMPLE_RATE} });
            const url = URL.createObjectURL(new Blob([${JSON.stringify(PCM_WORKLET_SOURCE)}], { type: 'text/javascript' }));
            await context.audioWorklet.addModule(url);
            URL.revokeObjectURL(url);
            const startedAt = performance.now();
            stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
            const node = new AudioWorkletNode(context, 'pcm-framer');
            let frames = 0, samplesPerFrame = 0, peakRms = 0, firstAt = null;
            node.port.onmessage = (event) => {
              if (firstAt === null) firstAt = performance.now();
              frames++;
              samplesPerFrame = new Int16Array(event.data.pcm).length;
              peakRms = Math.max(peakRms, event.data.rms);
            };
            context.createMediaStreamSource(stream).connect(node);
            const waitUntil = performance.now() + 5000;
            while (firstAt === null && performance.now() < waitUntil) await new Promise((resolve) => setTimeout(resolve, 20));
            if (firstAt === null) return { ok: false, reason: 'no audio arrived within 5 seconds' };
            frames = 0; // count the delivery rate from the first audio onwards
            await new Promise((resolve) => setTimeout(resolve, 1000));
            return { ok: true, frames, samplesPerFrame, peakRms, firstAudioMs: Math.round(firstAt - startedAt) };
          } catch (error) {
            return { ok: false, reason: error.name + ': ' + error.message };
          } finally {
            if (stream) stream.getTracks().forEach((track) => track.stop());
            if (context) context.close();
          }
        })()`,
      );
      if (!result.ok) {
        return {
          status: "fail",
          detail: result.reason ?? "recording pipeline failed",
          fix: "If this mentions the AudioWorklet or a CSP, the engine page's Content-Security-Policy is blocking the worklet.",
        };
      }
      const expectedSamples = RECORDING_SAMPLE_RATE / 10;
      if ((result.frames ?? 0) < 8 || result.samplesPerFrame !== expectedSamples) {
        return {
          status: "fail",
          detail: `got ${result.frames} frames of ${result.samplesPerFrame} samples in the second after the first audio (expected >= 8 frames of ${expectedSamples})`,
          fix: "The microphone stream is not delivering audio at the expected rate.",
        };
      }
      if ((result.peakRms ?? 0) === 0) {
        return {
          status: "warn",
          detail: `${result.frames} frames received but the signal is exactly zero`,
          fix: "The mic is delivering pure silence: it may be muted in Windows privacy settings or the wrong default device is selected.",
        };
      }
      if ((result.firstAudioMs ?? 0) > 1000) {
        return {
          status: "warn",
          detail: `works (${result.frames} frames of ${result.samplesPerFrame} samples), but the first audio took ${result.firstAudioMs} ms to arrive`,
          fix: "A slow microphone start means the first words after pressing the key are lost. Pause briefly after pressing, or see the build journal (Phase 11c).",
        };
      }
      return {
        status: "pass",
        detail: `first audio after ${result.firstAudioMs} ms; ${result.frames} frames of ${result.samplesPerFrame} samples in the next second; peak level ${(result.peakRms ?? 0).toFixed(3)}`,
      };
    },
  };
}

/** Plays 0.2 s of silence through an <audio> element with no user gesture, exactly as replies are played. */
export function audioPlaybackCheck(window: BrowserWindow): Check {
  const silentWavBase64 = Buffer.from(encodePcm16Wav(new Int16Array(3200), RECORDING_SAMPLE_RATE)).toString("base64");
  return {
    id: "desktop-audio-playback",
    title: "Audio playback without a user click",
    group: "desktop",
    timeoutMs: 15000,
    async run() {
      const result = await evaluate<{ ok: boolean; reason?: string }>(
        window,
        `(async () => {
          const bytes = Uint8Array.from(atob('${silentWavBase64}'), (character) => character.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
          const audio = new Audio(url);
          try {
            await audio.play();
            await new Promise((resolve) => setTimeout(resolve, 350));
            return { ok: true };
          } catch (error) {
            return { ok: false, reason: error.name + ': ' + error.message };
          } finally {
            URL.revokeObjectURL(url);
          }
        })()`,
      );
      return result.ok
        ? { status: "pass", detail: "an <audio> element played with no user gesture" }
        : {
            status: "fail",
            detail: result.reason ?? "playback rejected",
            fix: "NotAllowedError means the autoplay policy is blocking spoken replies; the engine window needs autoplayPolicy 'no-user-gesture-required'.",
          };
    },
  };
}

/** The Windows-voice fallback: voices installed, and speaking actually starts. */
export function systemVoiceCheck(window: BrowserWindow): Check {
  return {
    id: "desktop-system-voice",
    title: "Windows system voice (fallback)",
    group: "desktop",
    timeoutMs: 15000,
    async run() {
      const result = await evaluate<{ voices: number; english: number; first: string[]; started: boolean }>(
        window,
        `(async () => {
          const readVoices = () => speechSynthesis.getVoices();
          if (readVoices().length === 0) {
            await new Promise((resolve) => { speechSynthesis.onvoiceschanged = resolve; setTimeout(resolve, 2500); });
          }
          const voices = readVoices();
          const utterance = new SpeechSynthesisUtterance('check');
          utterance.volume = 0;
          const started = await new Promise((resolve) => {
            utterance.onstart = () => resolve(true);
            utterance.onend = () => resolve(true);
            utterance.onerror = () => resolve(false);
            setTimeout(() => resolve(false), 4000);
            speechSynthesis.speak(utterance);
          });
          speechSynthesis.cancel();
          return { voices: voices.length, english: voices.filter((voice) => voice.lang.startsWith('en')).length, first: voices.slice(0, 2).map((voice) => voice.name), started };
        })()`,
      );
      if (result.voices === 0) {
        return {
          status: "fail",
          detail: "no system voices are installed",
          fix: "Windows Settings -> Time & language -> Speech: install a voice. Without one, spoken replies can't fall back when Gemini TTS is unavailable.",
        };
      }
      return {
        status: result.started ? "pass" : "warn",
        detail: `${result.voices} voices (${result.english} English, e.g. ${result.first.join(", ")}); speaking ${result.started ? "starts" : "did NOT start"}`,
        fix: result.started ? undefined : "Voices exist but speech did not start; check the Windows audio output device.",
      };
    },
  };
}

// ---- UI Automation (exact button and text positions) ----------------------------------------

/**
 * Starts the real UI Automation helper and asks it about whatever window is in front. It reports how long
 * the helper took to start and how many controls it found, never their names. A warning (not a failure)
 * when it is unavailable: AltFun then points using the screenshot alone.
 */
export function uiAutomationCheck(): Check {
  return {
    id: "desktop-uia",
    title: "UI Automation (exact button and text positions)",
    group: "desktop",
    timeoutMs: 20000,
    async run() {
      const service = new UiaService(launchPowerShellHelper, process.pid);
      try {
        const startedAt = Date.now();
        const first = await service.snapshot(8000);
        const firstMs = Date.now() - startedAt;
        if (first === null) {
          return {
            status: "warn",
            detail: "no element map came back (no other window in front, or PowerShell/UI Automation is blocked)",
            fix: "Bring another app (for example Notepad) to the front and run the check again. Without it AltFun points from the screenshot alone.",
          };
        }
        const again = Date.now();
        await service.snapshot(8000);
        return {
          status: "pass",
          detail: `helper ready and ${first.elements.length} controls read from the front window (first request ${firstMs} ms including start-up, next ${Date.now() - again} ms)`,
        };
      } finally {
        service.dispose();
      }
    },
  };
}

// ---- hold-to-talk keys ------------------------------------------------------------------

/**
 * Proves the Windows keyboard reader loads and the configured keys parse. It cannot
 * press the key for you; `npm run keyprobe` and the self-test's key test do that.
 */
export function pushToTalkKeysCheck(holdKeys: string): Check {
  return {
    id: "desktop-ptt-keys",
    title: `Hold-to-talk keys (${holdKeys})`,
    group: "desktop",
    async run() {
      let chord: Chord;
      try {
        chord = parseChord(holdKeys);
      } catch (error) {
        return {
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
          fix: "Fix ALTFUN_HOLD_KEYS (for example Alt, or Ctrl+Alt).",
        };
      }
      const reader = createWindowsKeyReader();
      if (!reader) {
        return {
          status: "fail",
          detail: "the Windows keyboard reader could not load, so hold-to-talk is unavailable",
          fix: "Run npm install (the koffi package provides it). Until then AltFun falls back to the toggle hotkey.",
        };
      }
      if (chord.keyCodes.every((code) => reader.isDown(code))) {
        return {
          status: "warn",
          detail: `${chord.label} looks held down right now`,
          fix: "Release the key and run the check again.",
        };
      }
      return {
        status: "pass",
        detail: `can read ${chord.label} (not pressed now). Hold it to talk, release to send, double-tap for hands-free`,
      };
    },
  };
}

/**
 * "Circle to ask" needs its keys to parse and, for Alt+Space, the keyboard blocker that stops
 * Windows opening a window menu. This installs the blocker for an instant and removes it.
 */
export function askKeysCheck(askKeys: string): Check {
  return {
    id: "desktop-ask-keys",
    title: `Circle-to-ask keys (${askKeys})`,
    group: "desktop",
    async run() {
      let chord: Chord;
      try {
        chord = parseChord(askKeys);
      } catch (error) {
        return {
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
          fix: "Fix ALTFUN_ASK_KEYS (for example Alt+Space, or Alt+Q).",
        };
      }
      if (!chordNeedsSystemMenuBlock(chord)) {
        return { status: "pass", detail: `${chord.label} parses; it does not clash with a Windows system shortcut` };
      }
      const blocker = createSystemMenuBlocker();
      if (!blocker || !blocker.start()) {
        blocker?.stop();
        return {
          status: "warn",
          detail: `${chord.label} would open a window menu: the keyboard blocker could not start`,
          fix: "Choose another combination with ALTFUN_ASK_KEYS, e.g. Alt+Q.",
        };
      }
      blocker.stop();
      return { status: "pass", detail: `${chord.label} parses and the Alt+Space menu blocker can be installed and removed` };
    },
  };
}
