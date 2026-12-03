import { BrowserWindow, screen } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { Companion } from "../companion";
import type { EngineBridge } from "../engine";
import type { Providers } from "../providers/types";
import type { EngineRecordingReady } from "../../shared/ipc";
import { SpeechEndDetector, median, scoreUtterance, summarizeVoice, type UtteranceScore } from "./voiceScoring";

/**
 * `npm run voicetest`: the spoken, end-to-end check through YOUR microphone.
 *
 *   injected real Alt key events -> the real key reader and hold detection -> the real hidden audio
 *   window records your voice -> the clip is sent to Gemini for transcription -> the transcript is
 *   compared with what you were asked to say (word error rate) -> AltFun speaks back through your speakers.
 *
 * What leaves the computer: ONLY the audio of the test phrases, to Gemini, for transcription (and
 * the short echo sentence to text-to-speech). The chat model is replaced by a stub that repeats
 * what it heard, so no screenshot and no screen content is ever sent. Audio is never saved.
 * Numbers and the scripted phrases are.
 *
 * It presses Alt for you, so leave the keyboard alone and just talk at the beep.
 */
export interface VoiceProbe {
  /** Wraps the providers: transcription and speech are timed; chat is the stub described above. */
  wrapProviders(real: Providers): Providers;
  /** Times the engine calls (start/stop recording, playback). */
  instrumentEngine(engine: EngineBridge): void;
  noteAudioLevel(level: number): void;
  noteRecording(recording: EngineRecordingReady): void;
  noteSpeechStarted(): void;
}

interface Stamp {
  name: string;
  at: number;
}

class ProbeImpl implements VoiceProbe {
  stamps: Stamp[] = [];
  transcripts: string[] = [];
  recordings: EngineRecordingReady[] = [];
  levels: Array<{ level: number; at: number }> = [];
  transcribeCalls = 0;
  onLevel: ((level: number, at: number) => void) | null = null;

  mark(name: string): void {
    this.stamps.push({ name, at: performance.now() });
  }
  reset(): void {
    this.stamps = [];
    this.levels = [];
    this.recordings = [];
  }
  first(name: string): number | null {
    return this.stamps.find((stamp) => stamp.name === name)?.at ?? null;
  }

  wrapProviders(real: Providers): Providers {
    return {
      transcription: {
        modelName: real.transcription.modelName,
        isConfigured: () => real.transcription.isConfigured(),
        transcribe: async (wav, signal) => {
          this.transcribeCalls++;
          this.mark("transcribeStart");
          try {
            const text = await real.transcription.transcribe(wav, signal);
            this.transcripts.push(text);
            return text;
          } finally {
            this.mark("transcribeEnd");
          }
        },
      },
      chat: {
        id: real.chat.id,
        modelName: "voicetest stub (repeats what it heard)",
        isConfigured: () => true,
        streamChat: async (request) => {
          this.mark("chat");
          return `i heard: ${request.userPrompt}. [POINT:none]`;
        },
      },
      speech: {
        modelName: real.speech.modelName,
        isConfigured: () => real.speech.isConfigured(),
        synthesize: async (text, signal) => {
          this.mark("synthStart");
          try {
            return await real.speech.synthesize(text, signal);
          } finally {
            this.mark("synthEnd");
          }
        },
      },
    };
  }

  instrumentEngine(engine: EngineBridge): void {
    const start = engine.startListening.bind(engine);
    const stop = engine.stopListening.bind(engine);
    const speak = engine.speak.bind(engine);
    engine.startListening = (id) => {
      this.mark("engineStart");
      start(id);
    };
    engine.stopListening = () => {
      this.mark("engineStop");
      stop();
    };
    engine.speak = (request) => {
      this.mark("speakCalled");
      return speak(request).then(() => this.mark("speakEnded"));
    };
  }

  noteAudioLevel(level: number): void {
    const at = performance.now();
    this.levels.push({ level, at });
    this.onLevel?.(level, at);
  }
  noteRecording(recording: EngineRecordingReady): void {
    this.mark("clipReady");
    this.recordings.push(recording);
  }
  noteSpeechStarted(): void {
    this.mark("speechStarted");
  }
}

export function createVoiceProbe(): VoiceProbe {
  return new ProbeImpl();
}

const PHRASES = [
  "where is the save button",
  "how do I change the brightness",
  "what is the capital of France",
  "open the settings menu please",
  "can you explain what a pivot table is",
  "turn the volume down a little",
];
const HANDS_FREE_PHRASE = "what is the tallest mountain in the world";

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

interface VoiceTestContext {
  companion: Companion;
  probe: VoiceProbe;
  reportDirectory: string;
  phraseLimit: number | null;
  /** No speaking needed: only measure how long the microphone takes to start, and the tap / silence cases. */
  autoOnly: boolean;
}

export async function runVoiceTest(context: VoiceTestContext): Promise<boolean> {
  const probe = context.probe as ProbeImpl;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  const keybdEvent = user32.func("void __stdcall keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr dwExtraInfo)");
  const VK_MENU = 0x12;
  const keyDown = () => keybdEvent(VK_MENU, 0, 0, 0);
  const keyUp = () => keybdEvent(VK_MENU, 0, 2, 0);
  const tap = async (heldMs = 70) => {
    keyDown();
    await sleep(heldMs);
    keyUp();
  };

  // ---- the prompt window: big text and a beep ----
  const display = screen.getPrimaryDisplay();
  const prompt = new BrowserWindow({
    x: display.bounds.x + Math.round((display.bounds.width - 980) / 2),
    y: display.bounds.y + 90,
    width: 980,
    height: 360,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: "#101820",
  });
  prompt.setAlwaysOnTop(true, "pop-up-menu");
  await prompt.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<body style="margin:0;padding:34px 44px;font-family:Segoe UI,Arial;color:#fff;background:#101820">
        <div id="h" style="font-size:22px;color:#8fb8ff"></div>
        <div id="p" style="font-size:44px;font-weight:600;margin:26px 0;min-height:110px"></div>
        <div id="s" style="font-size:26px;color:#ffd66b"></div></body>`),
  );
  prompt.showInactive();
  const show = (head: string, phrase: string, status: string) =>
    prompt.webContents.executeJavaScript(
      `document.getElementById('h').textContent=${JSON.stringify(head)};document.getElementById('p').textContent=${JSON.stringify(phrase)};document.getElementById('s').textContent=${JSON.stringify(status)};`,
    );
  const beep = () =>
    prompt.webContents.executeJavaScript(
      `(() => { const c = new AudioContext(); const o = c.createOscillator(); o.frequency.value = 880; o.connect(c.destination); o.start(); setTimeout(() => { o.stop(); c.close(); }, 220); })()`,
    );
  const countdown = async (head: string, phrase: string) => {
    for (const n of [3, 2, 1]) {
      await show(head, phrase, `get ready... ${n}`);
      await sleep(900);
    }
  };
  /** Waits until audio frames are really arriving, so the cue to speak is only given once nothing will be lost. */
  const waitForLiveMicrophone = async (timeoutMs = 6000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (probe.levels.length > 0) return true;
      await sleep(25);
    }
    return false;
  };
  const waitIdle = async (timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    await sleep(250);
    while (Date.now() < deadline) {
      if (context.companion.currentState === "idle") return true;
      await sleep(150);
    }
    return false;
  };

  const report: Record<string, unknown> = { measuredAt: new Date().toISOString(), phrases: [] as unknown[], edges: {} as Record<string, unknown> };
  const scores: UtteranceScore[] = [];
  const delays: Record<string, number[]> = { pressToMic: [], releaseToClip: [], transcribe: [], releaseToTranscript: [], releaseToSpeech: [], clipSeconds: [] };
  const edges = report.edges as Record<string, unknown>;
  let allOk = true;

  try {
    if (context.autoOnly) {
      await show("AltFun voice test (automatic part)", "No need to speak.", "measuring how long the microphone takes to start");
      const startDelays: number[] = [];
      // Real use has pauses between questions, and the audio system goes cold when idle (issue #3), so the
      // rounds are separated by short and by long idle gaps. Seconds of idle BEFORE each round:
      const idleBeforeSeconds = [5, 8, 20, 8, 20, 3, 12];
      for (let round = 1; round <= idleBeforeSeconds.length; round++) {
        await sleep(idleBeforeSeconds[round - 1] * 1000);
        probe.reset();
        probe.mark("press");
        keyDown();
        await sleep(2500);
        keyUp();
        const press = probe.first("press");
        const firstFrame = probe.levels.find((reading) => press !== null && reading.at >= press)?.at ?? null;
        if (press !== null && firstFrame !== null) startDelays.push(Math.round(firstFrame - press));
        await waitIdle(20_000);
        console.log(
          `VOICETEST auto ${round}/${idleBeforeSeconds.length} (idle ${idleBeforeSeconds[round - 1]} s before): audio began ${press !== null && firstFrame !== null ? Math.round(firstFrame - press) : "never"}ms after press`,
        );
      }
      console.log(`VOICETEST auto: press -> first audio, ms: ${JSON.stringify(startDelays)}, median ${median(startDelays)}`);
      return true;
    }
    await show("AltFun voice test", "I will press Alt for you. Talk at the beep, then stop.", "starting in a moment. AltFun answers out loud: stay quiet while it speaks");
    await sleep(6500);

    const phrases = PHRASES.slice(0, context.phraseLimit ?? PHRASES.length);
    for (const [index, phrase] of phrases.entries()) {
      const head = `Phrase ${index + 1} of ${phrases.length}`;
      await countdown(head, `"${phrase}"`);
      probe.reset();
      const transcriptsBefore = probe.transcripts.length;

      // Press Alt at the beep, and release a moment after speech has stopped (the way a person lets go).
      const detector = new SpeechEndDetector();
      let speechEnded = false;
      probe.mark("press");
      keyDown();
      await show(head, `"${phrase}"`, "hold on... waiting for the beep");
      // The cue comes only once the microphone is live, so this measures speech recognition fairly.
      // (How long the microphone takes to start is measured separately: press -> first audio.)
      await waitForLiveMicrophone();
      await beep();
      await show(head, `"${phrase}"`, "SPEAK NOW");
      await sleep(450); // do not mistake the beep itself for speech
      probe.onLevel = (level, at) => {
        if (detector.update(level, at)) speechEnded = true;
      };
      const startedAt = Date.now();
      while (!speechEnded && Date.now() - startedAt < 13_000) await sleep(40);
      await sleep(120); // a natural pause before letting go
      probe.mark("release");
      keyUp();
      probe.onLevel = null;
      await show(head, `"${phrase}"`, "processing, then AltFun answers out loud...");
      const finished = await waitIdle(45_000);

      const transcript = probe.transcripts.length > transcriptsBefore ? probe.transcripts[probe.transcripts.length - 1] : null;
      const score = scoreUtterance(phrase, transcript);
      scores.push(score);
      const press = probe.first("press");
      const release = probe.first("release");
      const firstFrame = probe.levels.find((reading) => press !== null && reading.at >= press)?.at ?? null;
      const clipReady = probe.first("clipReady");
      const transcribeStart = probe.first("transcribeStart");
      const transcribeEnd = probe.first("transcribeEnd");
      const speakCalled = probe.first("speakCalled");
      const row = {
        phrase,
        transcript,
        ...score,
        clipSeconds: probe.recordings[0]?.durationSeconds ?? null,
        silentOrTooShort: probe.recordings[0]?.isSilentOrTooShort ?? null,
        pressToFirstAudioMs: press !== null && firstFrame !== null ? Math.round(firstFrame - press) : null,
        releaseToClipMs: release !== null && clipReady !== null ? Math.round(clipReady - release) : null,
        transcribeMs: transcribeStart !== null && transcribeEnd !== null ? Math.round(transcribeEnd - transcribeStart) : null,
        releaseToSpeechMs: release !== null && speakCalled !== null ? Math.round(speakCalled - release) : null,
        completed: finished,
      };
      (report.phrases as unknown[]).push(row);
      if (row.pressToFirstAudioMs !== null) delays.pressToMic.push(row.pressToFirstAudioMs);
      if (row.releaseToClipMs !== null) delays.releaseToClip.push(row.releaseToClipMs);
      if (row.transcribeMs !== null) delays.transcribe.push(row.transcribeMs);
      if (release !== null && transcribeEnd !== null) delays.releaseToTranscript.push(Math.round(transcribeEnd - release));
      if (row.releaseToSpeechMs !== null) delays.releaseToSpeech.push(row.releaseToSpeechMs);
      if (row.clipSeconds !== null) delays.clipSeconds.push(row.clipSeconds);
      console.log(
        `VOICETEST ${index + 1}/${phrases.length} said "${phrase}" | heard "${transcript ?? "(nothing)"}" | WER ${score.wer.toFixed(2)}${score.firstWordHeard ? "" : " FIRST WORD LOST"}${score.lastWordHeard ? "" : " LAST WORD LOST"} | mic audio began ${row.pressToFirstAudioMs}ms after press | release->clip ${row.releaseToClipMs}ms, transcribe ${row.transcribeMs}ms, release->speech ${row.releaseToSpeechMs}ms`,
      );
      if (!finished) allOk = false;
      await sleep(900);
    }

    // ---- edge behaviours ----
    await show("Edge case 1 of 3", "a quick tap of Alt", "do nothing: AltFun should ignore it");
    probe.reset();
    const callsBeforeTap = probe.transcribeCalls;
    await sleep(1200);
    await tap(80);
    await sleep(1500);
    edges.quickTap = { stateAfter: context.companion.currentState, engineStarted: probe.first("engineStart") !== null, transcriptionCalled: probe.transcribeCalls > callsBeforeTap };
    console.log(`VOICETEST edge quick tap: ${JSON.stringify(edges.quickTap)}`);

    await show("Edge case 2 of 3", "stay SILENT", "Alt is held for 2 seconds with nothing said");
    probe.reset();
    const callsBeforeSilence = probe.transcribeCalls;
    await sleep(1500);
    keyDown();
    await sleep(2300);
    keyUp();
    await waitIdle(8000);
    edges.silentHold = {
      stateAfter: context.companion.currentState,
      clipSilentOrTooShort: probe.recordings[0]?.isSilentOrTooShort ?? null,
      transcriptionCalled: probe.transcribeCalls > callsBeforeSilence,
      message: context.companion.getStatus().lastError,
    };
    console.log(`VOICETEST edge silent hold: ${JSON.stringify(edges.silentHold)}`);

    await countdown("Edge case 3 of 3: hands-free", `"${HANDS_FREE_PHRASE}"`);
    probe.reset();
    const transcriptsBeforeHandsFree = probe.transcripts.length;
    const handsFreeDetector = new SpeechEndDetector();
    let handsFreeEnded = false;
    await show("Edge case 3 of 3: hands-free", `"${HANDS_FREE_PHRASE}"`, "waiting for the beep");
    await tap(80); // a double-tap starts hands-free
    await sleep(140);
    await tap(80);
    const listeningAfterDoubleTap = context.companion.currentState === "listening";
    await waitForLiveMicrophone();
    await beep();
    await show("Edge case 3 of 3: hands-free", `"${HANDS_FREE_PHRASE}"`, "SPEAK NOW (no key held)");
    await sleep(450);
    probe.onLevel = (level, at) => {
      if (handsFreeDetector.update(level, at)) handsFreeEnded = true;
    };
    const handsFreeStart = Date.now();
    while (!handsFreeEnded && Date.now() - handsFreeStart < 14_000) await sleep(40);
    await sleep(150);
    await tap(80); // a double-tap ends and sends, like the one that started it
    await sleep(140);
    await tap(80);
    probe.onLevel = null;
    await show("Edge case 3 of 3: hands-free", `"${HANDS_FREE_PHRASE}"`, "processing, then AltFun answers out loud...");
    const handsFreeFinished = await waitIdle(45_000);
    const handsFreeTranscript = probe.transcripts.length > transcriptsBeforeHandsFree ? probe.transcripts[probe.transcripts.length - 1] : null;
    edges.handsFree = { listeningAfterDoubleTap, transcript: handsFreeTranscript, ...scoreUtterance(HANDS_FREE_PHRASE, handsFreeTranscript), completed: handsFreeFinished };
    console.log(`VOICETEST edge hands-free: ${JSON.stringify(edges.handsFree)}`);

    // ---- summary ----
    report.summary = summarizeVoice(scores);
    report.medians = Object.fromEntries(Object.entries(delays).map(([key, values]) => [key, median(values)]));
    console.log(`VOICETEST summary: ${JSON.stringify(report.summary)}`);
    console.log(`VOICETEST medians (ms): ${JSON.stringify(report.medians)}`);
    fs.mkdirSync(context.reportDirectory, { recursive: true });
    fs.writeFileSync(path.join(context.reportDirectory, "voicetest-latest.json"), JSON.stringify(report, null, 2)); // numbers and the scripted phrases only: no audio
    await show("Voice test finished", "Thank you!", "you can use the keyboard again");
    await sleep(1500);
  } catch (error) {
    console.error("VOICETEST FAILED", error);
    allOk = false;
  } finally {
    keyUp(); // never leave Alt stuck down
    probe.onLevel = null;
    prompt.destroy();
  }
  return allOk;
}
