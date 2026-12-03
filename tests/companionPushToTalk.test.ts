import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness } from "./helpers/companionHarness";

afterEach(() => vi.useRealTimers());

describe("Companion: hold to talk", () => {
  it("holding starts a recording; releasing sends it, and the clip is answered", async () => {
    const harness = makeHarness();
    harness.setTranscript("where is the save button");
    harness.companion.beginPushToTalk();
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.companion.getStatus().listeningMode).toBe("hold");

    harness.companion.endPushToTalk();
    expect(harness.engineLog).toContain("stop");
    expect(harness.companion.currentState).toBe("processing");
    expect(harness.captureCalls()).toBe(1); // screenshot taken at release

    await harness.companion.handleRecording(harness.clip());
    expect(harness.chatCalls.map((call) => call.userPrompt)).toEqual(["where is the save button"]);
  });

  it("releasing does nothing if no hold recording is running", () => {
    const harness = makeHarness();
    harness.companion.endPushToTalk();
    expect(harness.engineLog).toEqual([]);
    expect(harness.companion.currentState).toBe("idle");
  });

  it("holding talks over the buddy: speech is stopped the moment the hold starts", async () => {
    const harness = makeHarness();
    harness.holdSpeech();
    const reply = harness.companion.handleUserUtterance("tell me a story");
    await vi.waitFor(() => expect(harness.speakCalls).toHaveLength(1));
    const speakAt = harness.engineLog.lastIndexOf("speak");

    harness.companion.beginPushToTalk();
    expect(harness.engineLog.slice(speakAt + 1)).toContain("stopSpeaking");
    expect(harness.companion.currentState).toBe("listening");
    await reply;
  });

  it("another key during the hold throws the recording away: nothing is sent and the late clip is ignored", async () => {
    const harness = makeHarness();
    harness.companion.beginPushToTalk();
    const session = harness.lastSessionId();
    harness.companion.cancelPushToTalk();

    expect(harness.engineLog).toContain("cancel");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().listeningMode).toBeNull();

    await harness.companion.handleRecording(harness.clip(session));
    expect(harness.chatCalls).toHaveLength(0);
  });

  it("a hold that arrives while already recording hands-free adds nothing and does not end it on release", () => {
    const harness = makeHarness();
    harness.companion.toggleHandsFree();
    const session = harness.lastSessionId();
    expect(harness.companion.getStatus().listeningMode).toBe("hands-free");

    harness.companion.beginPushToTalk(); // user holds the key while hands-free is on
    expect(harness.lastSessionId()).toBe(session); // no new session
    harness.companion.endPushToTalk(); // release must not end the hands-free recording
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.engineLog).not.toContain("stop");
  });

  it("without a speech key, holding explains why and does not start a recording", () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.companion.beginPushToTalk();
    expect(harness.engineLog).not.toContain("start");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toMatch(/GEMINI_API_KEY/);
  });
});

describe("Companion: hands-free (double-tap)", () => {
  it("first double-tap starts recording; the next double-tap sends it", async () => {
    const harness = makeHarness();
    harness.setTranscript("hands free question");
    harness.companion.toggleHandsFree();
    expect(harness.companion.currentState).toBe("listening");

    harness.companion.toggleHandsFree();
    expect(harness.companion.currentState).toBe("processing");
    expect(harness.engineLog).toContain("stop");

    await harness.companion.handleRecording(harness.clip());
    expect(harness.chatCalls.map((call) => call.userPrompt)).toEqual(["hands free question"]);
  });

  it("hands-free recording stays on until stopped: releasing a key does not end it", () => {
    const harness = makeHarness();
    harness.companion.toggleHandsFree();
    harness.companion.endPushToTalk();
    harness.companion.cancelPushToTalk(); // a hold-cancel must not kill a hands-free recording either
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.engineLog).not.toContain("cancel");
  });

  it("the panel's talk button behaves like hands-free: press to start, press to send", () => {
    const harness = makeHarness();
    harness.companion.toggleListening();
    expect(harness.companion.getStatus().listeningMode).toBe("hands-free");
    harness.companion.toggleListening();
    expect(harness.companion.currentState).toBe("processing");
  });

  it("the status shows no listening mode once recording ended", () => {
    const harness = makeHarness();
    harness.companion.toggleHandsFree();
    harness.companion.toggleHandsFree();
    expect(harness.companion.getStatus().listeningMode).toBeNull();
  });
});

describe("Companion: pause", () => {
  it("pausing while listening cancels the recording, hides the buddy and goes idle", async () => {
    const harness = makeHarness();
    harness.companion.beginPushToTalk();
    const session = harness.lastSessionId();

    harness.companion.setPaused(true);
    expect(harness.engineLog).toContain("cancel");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().paused).toBe(true);
    expect(harness.buddyVisibility.at(-1)).toBe(false);
    expect(harness.pausedSaved).toEqual([true]);
    expect(harness.pausedChanged).toEqual([true]);

    await harness.companion.handleRecording(harness.clip(session)); // a late clip must not wake it up
    expect(harness.chatCalls).toHaveLength(0);
  });

  it("pausing mid-answer stops the speech and the stale reply is never spoken or pointed", async () => {
    const harness = makeHarness();
    let release: (text: string) => void = () => {};
    harness.setChatReply(() => new Promise<string>((resolve) => (release = resolve)));
    const answer = harness.companion.handleUserUtterance("slow question");
    await vi.waitFor(() => expect(harness.chatCalls).toHaveLength(1));

    harness.companion.setPaused(true);
    release("TOO LATE. [POINT:10,10:x]");
    await answer;

    expect(harness.speakCalls).toHaveLength(0);
    expect(harness.points).toHaveLength(0);
    expect(harness.engineLog).toContain("stopSpeaking");
    expect(harness.companion.currentState).toBe("idle");
  });

  it("while paused, typed questions, the talk button, hold and double-tap all do nothing", async () => {
    const harness = makeHarness({ paused: true });
    await harness.companion.handleUserUtterance("hello?");
    harness.companion.toggleListening();
    harness.companion.beginPushToTalk();
    harness.companion.toggleHandsFree();

    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.engineLog).not.toContain("start");
    expect(harness.companion.currentState).toBe("idle");
    expect(harness.companion.getStatus().lastError).toMatch(/paused/i);
  });

  it("resuming brings the buddy back and lets everything work again", async () => {
    const harness = makeHarness({ paused: true });
    harness.companion.setPaused(false);
    expect(harness.buddyVisibility.at(-1)).toBe(true);
    expect(harness.pausedSaved).toEqual([false]);
    expect(harness.pausedChanged).toEqual([false]);

    await harness.companion.handleUserUtterance("hello again");
    expect(harness.chatCalls).toHaveLength(1);
    harness.companion.beginPushToTalk();
    expect(harness.companion.currentState).toBe("listening");
  });

  it("resuming keeps the buddy hidden when 'always show' is off (it reappears on the next question)", () => {
    const harness = makeHarness({ paused: true, alwaysShowBuddy: false });
    harness.companion.setPaused(false);
    expect(harness.buddyVisibility).not.toContain(true);
  });

  it("pausing twice (or resuming when not paused) is a harmless no-op", () => {
    const harness = makeHarness();
    harness.companion.setPaused(false);
    expect(harness.pausedSaved).toEqual([]);
    harness.companion.setPaused(true);
    harness.companion.setPaused(true);
    expect(harness.pausedSaved).toEqual([true]);
    expect(harness.pausedChanged).toEqual([true]);
  });

  it("the status the panel shows reflects paused, with no listening mode", () => {
    const harness = makeHarness();
    harness.companion.beginPushToTalk();
    harness.companion.setPaused(true);
    const status = harness.companion.getStatus();
    expect(status.paused).toBe(true);
    expect(status.listeningMode).toBeNull();
    expect(status.pushToTalk.holdKeys).toBe("Alt");
  });
});
