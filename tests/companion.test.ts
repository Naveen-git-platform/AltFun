import { afterEach, describe, expect, it, vi } from "vitest";
import { capture, makeHarness, type Harness } from "./helpers/companionHarness";

afterEach(() => {
  vi.useRealTimers();
});

// ---- tests ----------------------------------------------------------------

describe("Companion: typed questions", () => {
  it("sends screenshots with labelled dimensions, the system prompt and the question", async () => {
    const harness = makeHarness();
    await harness.companion.handleUserUtterance("  where is save?  ");

    const request = harness.chatCalls[0];
    expect(request.userPrompt).toBe("where is save?");
    expect(request.images).toHaveLength(1);
    expect(request.images[0].label).toContain("image dimensions: 1280x720 pixels");
    expect(request.systemPrompt).toContain("[BOX:ymin,xmin,ymax,xmax:label]");
    expect(harness.companion.currentState).toBe("idle");
  });

  it("ignores a blank question without calling the model", async () => {
    const harness = makeHarness();
    await harness.companion.handleUserUtterance("   ");
    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.companion.currentState).toBe("idle");
  });

  it("a blank question does NOT disturb a recording that is underway", async () => {
    const harness = makeHarness();
    harness.companion.toggleListening();
    await harness.companion.handleUserUtterance("   ");
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.engineLog).not.toContain("cancel");
  });

  it("truncates an absurdly long question before it reaches the provider or history", async () => {
    const harness = makeHarness();
    await harness.companion.handleUserUtterance("x".repeat(10_000));
    expect(harness.chatCalls[0].userPrompt).toHaveLength(4000);
  });

  it("strips the point tag before speaking and before saving to history", async () => {
    const harness = makeHarness();
    harness.setChatReply("click it. [POINT:640,360:save button]");
    await harness.companion.handleUserUtterance("one");
    expect(harness.speakCalls[0].text).toBe("click it.");

    harness.setChatReply("ok. [POINT:none]");
    await harness.companion.handleUserUtterance("two");
    expect(harness.chatCalls[1].history).toEqual([{ userText: "one", assistantText: "click it." }]);
  });

  it("maps screenshot pixels to display coordinates and points on the right display", async () => {
    const harness = makeHarness();
    harness.setChatReply("there. [POINT:640,360:save button]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.points).toEqual([{ displayId: 1, command: { x: 960, y: 540, label: "save button" } }]);
  });

  it("honours :screenN and clamps out-of-range coordinates", async () => {
    const second = capture({ id: 2, isCursor: false, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, width: 1280, height: 720 });
    const harness = makeHarness({ captures: [capture({ id: 1 }), second] });
    harness.setChatReply("over there. [POINT:5000,360:terminal:screen2]");
    await harness.companion.handleUserUtterance("where");
    // x clamped to 1280 -> 1280 * (1280/1280) = 1280 display-local on screen 2
    expect(harness.points).toEqual([{ displayId: 2, command: { x: 1280, y: 360, label: "terminal" } }]);
  });

  it("does not point for [POINT:none] or when no tag is present", async () => {
    const harness = makeHarness();
    harness.setChatReply("html is the skeleton. [POINT:none]");
    await harness.companion.handleUserUtterance("a");
    harness.setChatReply("no tag at all");
    await harness.companion.handleUserUtterance("b");
    expect(harness.points).toHaveLength(0);
  });

  it("never reads a malformed point tag aloud", async () => {
    const harness = makeHarness();
    harness.setChatReply("it's up top [POINT:-5,10:menu]");
    await harness.companion.handleUserUtterance("where");
    expect(harness.points).toHaveLength(0);
    expect(harness.speakCalls[0].text).toBe("it's up top");
  });

  it("falls back to the Windows voice (audio: null) when the speech provider returns nothing", async () => {
    const harness = makeHarness();
    harness.setSpeech(null);
    await harness.companion.handleUserUtterance("hi");
    expect(harness.speakCalls[0].audio).toBeNull();
  });

  it("passes provider audio and its mime type to the engine", async () => {
    const harness = makeHarness();
    harness.setSpeech({ audioBytes: new Uint8Array([1, 2]), mimeType: "audio/wav" });
    await harness.companion.handleUserUtterance("hi");
    expect(harness.speakCalls[0].audio).toEqual({ bytes: new Uint8Array([1, 2]), mimeType: "audio/wav" });
  });

  it("caps remembered history at 10 exchanges, dropping the oldest", async () => {
    const harness = makeHarness();
    for (let index = 1; index <= 12; index++) await harness.companion.handleUserUtterance(`q${index}`);
    const lastRequestHistory = harness.chatCalls[11].history;
    expect(lastRequestHistory).toHaveLength(10);
    expect(lastRequestHistory[0].userText).toBe("q2");
    expect(lastRequestHistory.at(-1)?.userText).toBe("q11");
  });

  it("reports a provider failure, returns to idle and keeps no history for it", async () => {
    const harness = makeHarness();
    harness.setChatReply(async () => {
      throw new Error("HTTP 429 rate limited");
    });
    await harness.companion.handleUserUtterance("hi");
    expect(harness.companion.getStatus().lastError).toContain("429");
    expect(harness.companion.currentState).toBe("idle");

    harness.setChatReply("fine. [POINT:none]");
    await harness.companion.handleUserUtterance("again");
    expect(harness.chatCalls.at(-1)?.history).toEqual([]);
  });

  it("a tag-only reply points but must not put an EMPTY assistant turn into history", async () => {
    const harness = makeHarness();
    harness.setChatReply("[POINT:640,360:save]");
    await harness.companion.handleUserUtterance("where is save");
    expect(harness.points).toHaveLength(1);
    expect(harness.speakCalls).toHaveLength(0);

    harness.setChatReply("ok. [POINT:none]");
    await harness.companion.handleUserUtterance("and now");
    // An empty assistant message replayed for 10 turns is rejected by many providers.
    expect(harness.chatCalls[1].history).toEqual([]);
  });

  it("an empty model reply is an error the user sees, not silence, and leaves history untouched", async () => {
    const harness = makeHarness();
    harness.setChatReply("   ");
    await harness.companion.handleUserUtterance("hello?");
    expect(harness.companion.getStatus().lastError).toMatch(/empty reply/i);
    expect(harness.speakCalls).toHaveLength(0);
    expect(harness.companion.currentState).toBe("idle");

    harness.setChatReply("hi. [POINT:none]");
    await harness.companion.handleUserUtterance("again");
    expect(harness.chatCalls[1].history).toEqual([]);
  });

  it("scrubs secrets from the error shown in the panel", async () => {
    const harness = makeHarness({ redact: (text) => text.split("sk-live-secret-1").join("[redacted]") });
    harness.setChatReply(async () => {
      throw new Error("provider said: bad key sk-live-secret-1");
    });
    await harness.companion.handleUserUtterance("hi");
    expect(harness.companion.getStatus().lastError).toBe("provider said: bad key [redacted]");
  });
});

describe("Companion: interruption", () => {
  it("a newer question aborts the in-flight one: stale reply is never spoken or pointed", async () => {
    const harness = makeHarness();
    let releaseFirst: (text: string) => void = () => {};
    harness.setChatReply(() => new Promise<string>((resolve) => (releaseFirst = resolve)));
    const first = harness.companion.handleUserUtterance("slow question");
    await vi.waitFor(() => expect(harness.chatCalls).toHaveLength(1));

    harness.setChatReply("second answer. [POINT:none]");
    await harness.companion.handleUserUtterance("fast question");
    releaseFirst("STALE ANSWER. [POINT:10,10:old]");
    await first;

    expect(harness.speakCalls.map((call) => call.text)).toEqual(["second answer."]);
    expect(harness.points).toHaveLength(0);
    expect(harness.companion.getStatus().lastReplyText).toBe("second answer.");
    expect(harness.companion.currentState).toBe("idle");
  });

  it("a new question while a reply is being SPOKEN stops that speech, after it had started", async () => {
    const harness = makeHarness();
    harness.holdSpeech();
    const first = harness.companion.handleUserUtterance("one");
    await vi.waitFor(() => expect(harness.speakCalls).toHaveLength(1));
    const speakAt = harness.engineLog.lastIndexOf("speak");

    const second = harness.companion.handleUserUtterance("two");
    // The interruption itself must have stopped speech: a stopSpeaking AFTER the first speak began.
    expect(harness.engineLog.slice(speakAt + 1)).toContain("stopSpeaking");

    await vi.waitFor(() => expect(harness.speakCalls).toHaveLength(2));
    harness.resolveSpeech();
    await Promise.all([first, second]);
    expect(harness.speakCalls.map((call) => call.text)).toEqual(["hello.", "hello."]);
  });
});

describe("Companion: voice", () => {
  const stopRecording = (harness: Harness) => {
    harness.companion.toggleListening();
    harness.companion.toggleListening();
  };

  it("first hotkey press starts recording; second asks the engine to stop", () => {
    const harness = makeHarness();
    harness.companion.toggleListening();
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.engineLog).toContain("start");

    harness.companion.toggleListening();
    expect(harness.engineLog).toContain("stop");
    expect(harness.companion.currentState).toBe("processing");
  });

  it("refuses to listen without a speech-to-text key and tells the user to type", () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.companion.toggleListening();
    expect(harness.engineLog).not.toContain("start");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toMatch(/GEMINI_API_KEY/);
  });

  it("transcribes the recording and answers it", async () => {
    const harness = makeHarness();
    harness.setTranscript("  how do i save  ");
    stopRecording(harness);
    await harness.companion.handleRecording(harness.clip());
    expect(harness.chatCalls[0].userPrompt).toBe("how do i save");
    expect(harness.companion.getStatus().lastUserText).toBe("how do i save");
  });

  it("takes the screenshot when the user presses STOP (in parallel with transcription), not after it", async () => {
    const harness = makeHarness();
    harness.companion.toggleListening();
    expect(harness.captureCalls()).toBe(0); // nothing captured while merely listening
    harness.companion.toggleListening();
    expect(harness.captureCalls()).toBe(1); // captured at stop, before any clip or transcript exists

    await harness.companion.handleRecording(harness.clip());
    expect(harness.captureCalls()).toBe(1); // the pre-captured screens were reused
    expect(harness.chatCalls).toHaveLength(1);
  });

  it("a silent or too-short recording sends nothing anywhere, and tells the user why", async () => {
    const harness = makeHarness();
    stopRecording(harness);
    await harness.companion.handleRecording(harness.clip(undefined, { isSilentOrTooShort: true }));
    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toMatch(/Didn't catch any speech/);
  });

  it("an empty transcript does not call the chat model, and tells the user", async () => {
    const harness = makeHarness();
    harness.setTranscript("   ");
    stopRecording(harness);
    await harness.companion.handleRecording(harness.clip());
    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toMatch(/make out any words/);
  });

  it("ignores a stray recording that arrives while idle (e.g. after cancellation)", async () => {
    const harness = makeHarness();
    await harness.companion.handleRecording(harness.clip(999));
    expect(harness.chatCalls).toHaveLength(0);
  });

  it("RACE: a clip from an abandoned recording cannot hijack a question the user typed meanwhile", async () => {
    const harness = makeHarness();
    stopRecording(harness); // waiting for the clip of session 1
    const abandonedSession = harness.lastSessionId();

    harness.setChatReply("typed answer. [POINT:none]");
    await harness.companion.handleUserUtterance("typed question"); // typing abandons the recording
    expect(harness.engineLog).toContain("cancel");

    harness.setTranscript("OLD SPOKEN WORDS");
    await harness.companion.handleRecording(harness.clip(abandonedSession)); // the late clip arrives
    expect(harness.chatCalls.map((call) => call.userPrompt)).toEqual(["typed question"]);
    expect(harness.companion.getStatus().lastReplyText).toBe("typed answer.");
  });

  it("RACE: a stale clip cannot cancel or consume a NEWER recording", async () => {
    const harness = makeHarness();
    stopRecording(harness);
    const staleSession = harness.lastSessionId();

    harness.companion.toggleListening(); // third press: a brand-new recording
    const newSession = harness.lastSessionId();
    expect(newSession).not.toBe(staleSession);
    expect(harness.companion.currentState).toBe("listening");
    const cancelsBefore = harness.engineLog.filter((entry) => entry === "cancel").length;

    harness.setTranscript("stale words");
    await harness.companion.handleRecording(harness.clip(staleSession));
    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.companion.currentState).toBe("listening"); // the new recording is untouched
    expect(harness.engineLog.filter((entry) => entry === "cancel").length).toBe(cancelsBefore);

    harness.setTranscript("fresh words");
    harness.companion.toggleListening();
    await harness.companion.handleRecording(harness.clip(newSession));
    expect(harness.chatCalls.map((call) => call.userPrompt)).toEqual(["fresh words"]);
  });

  it("a clip is accepted once only: a duplicate delivery is ignored", async () => {
    const harness = makeHarness();
    stopRecording(harness);
    const clip = harness.clip();
    await harness.companion.handleRecording(clip);
    await harness.companion.handleRecording(clip);
    expect(harness.chatCalls).toHaveLength(1);
  });

  it("a transcription failure is reported and the app returns to idle", async () => {
    const harness = makeHarness();
    harness.setTranscript(async () => {
      throw new Error("stt exploded");
    });
    stopRecording(harness);
    await harness.companion.handleRecording(harness.clip());
    expect(harness.companion.getStatus().lastError).toContain("stt exploded");
    expect(harness.companion.currentState).toBe("idle");
  });

  it("an engine error cancels recording, returns to idle and rejects the clip that may still arrive", async () => {
    const harness = makeHarness();
    harness.companion.toggleListening();
    const session = harness.lastSessionId();
    harness.companion.handleEngineError("Microphone unavailable");
    expect(harness.engineLog).toContain("cancel");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toContain("Microphone");

    await harness.companion.handleRecording(harness.clip(session));
    expect(harness.chatCalls).toHaveLength(0);
  });
});

describe("Companion: transient buddy", () => {
  it("re-enabling 'always show' cancels a pending fade-out so the buddy is not hidden against the setting", async () => {
    vi.useFakeTimers();
    const harness = makeHarness({ alwaysShowBuddy: false });
    await harness.companion.handleUserUtterance("hi"); // finishes -> schedules a hide ~1 s later
    harness.companion.setAlwaysShowBuddy(true);
    harness.buddyVisibility.length = 0;

    await vi.advanceTimersByTimeAsync(3000);
    expect(harness.buddyVisibility).not.toContain(false);
  });

  it("with 'always show' off the buddy does hide shortly after an answer", async () => {
    vi.useFakeTimers();
    const harness = makeHarness({ alwaysShowBuddy: false });
    await harness.companion.handleUserUtterance("hi");
    await vi.advanceTimersByTimeAsync(3000);
    expect(harness.buddyVisibility.at(-1)).toBe(false);
  });
});

describe("Companion: status", () => {
  it("shows the Windows voice as ready TTS when no speech provider is configured", () => {
    const harness = makeHarness();
    const status = harness.companion.getStatus();
    expect(status.providers.chat).toEqual({ label: "gemini / fake-chat", ready: true });
    expect(status.providers.textToSpeech.ready).toBe(true);
  });
});
