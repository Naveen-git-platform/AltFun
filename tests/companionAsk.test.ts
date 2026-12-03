import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/companionHarness";

afterEach(() => vi.useRealTimers());

/** Every cutout handed out must have been released (zeroed): the privacy invariant of the whole feature. */
const expectNoCutoutLeft = (harness: Harness) => expect(harness.releasedCutouts()).toBe(harness.cutoutsHandedOut());

const lastPopup = (harness: Harness) => harness.popupEvents.at(-1);
const popupShows = (harness: Harness) => harness.popupEvents.filter((event) => event.kind === "show");

/** Holds the ask keys, then releases them. With voice off there is no clip to wait for. */
async function circleAndRelease(harness: Harness) {
  harness.companion.beginAskSelection();
  harness.companion.endAskSelection();
  await vi.waitFor(() => expect(harness.companion.currentState).toBe("idle"));
}

describe("Companion: circle something and ask (no voice)", () => {
  it("follows the cursor while held, cuts out the circle on release, and shows the answer in the pop-up", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setChatReply("Reply: Sounds good, see you Friday.");

    harness.companion.beginAskSelection();
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.companion.getStatus().listeningMode).toBe("ask");
    expect(harness.selectionLog).toEqual(["begin"]);
    expect(harness.trailModes).toEqual([true]);
    expect(harness.engineLog).not.toContain("start"); // no key for speech: circling alone still works

    harness.companion.endAskSelection();
    expect(harness.trailModes).toEqual([true, false]);
    await vi.waitFor(() => expect(harness.companion.currentState).toBe("idle"));

    expect(harness.selectionLog).toEqual(["begin", "finish"]);
    expect(lastPopup(harness)).toMatchObject({ kind: "update", state: { phase: "done", text: "Reply: Sounds good, see you Friday." } });
    expectNoCutoutLeft(harness);
  });

  it("sends ONLY the circled cutout to the model (not the whole screen), with the ask prompt and no history", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    await harness.companion.handleUserUtterance("an earlier normal question"); // creates history
    await circleAndRelease(harness);

    const request = harness.chatCalls.at(-1)!;
    expect(request.images).toHaveLength(1);
    expect(request.images[0].jpegBase64).toBe("CUTOUT-JPEG");
    expect(request.images[0].label).toContain("circled");
    expect(request.images[0].label).toContain("300x200");
    expect(request.systemPrompt).toContain("circled");
    expect(request.history).toEqual([]); // selection questions are standalone and private
    expect(request.userPrompt).toBe("Help me with what I circled.");
    expect(harness.captureCalls()).toBe(1); // only the earlier normal question captured the full screen
  });

  it("does not speak, does not point, and does not touch the conversation history", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setChatReply("A long answer. [POINT:10,10:x]");
    await circleAndRelease(harness);
    expect(harness.speakCalls).toHaveLength(0);
    expect(harness.points).toHaveLength(0);

    await harness.companion.handleUserUtterance("normal question afterwards");
    expect(harness.chatCalls.at(-1)!.history).toEqual([]); // the circled content was not remembered
  });

  it("opens the pop-up next to the circled area as soon as the cutout exists, then streams into it", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    await circleAndRelease(harness);
    const first = popupShows(harness)[0];
    expect(first.anchor).toEqual({ x: 100, y: 120, width: 300, height: 200 });
    expect(first.state).toMatchObject({ phase: "thinking" });
    expect(harness.popupEvents.map((event) => event.kind)).toEqual(["hide", "show", "update"]); // hide = clear any old answer
  });

  it("a failed cut-out becomes a visible error in the pop-up, not silence", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setSelectionOutcome("null");
    await circleAndRelease(harness);
    expect(harness.chatCalls).toHaveLength(0);
    expect(lastPopup(harness)).toMatchObject({ kind: "show", state: { phase: "error" } });
    expect(harness.companion.getStatus().lastError).toMatch(/circled/i);
  });

  it("a crashing cut-out is reported the same way", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setSelectionOutcome("throw");
    await circleAndRelease(harness);
    expect(lastPopup(harness)).toMatchObject({ state: { phase: "error", text: expect.stringContaining("crop exploded") } });
  });

  it("a provider error is shown in the pop-up, and the cutout is STILL released", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setChatReply(async () => {
      throw new Error("HTTP 429 rate limited");
    });
    await circleAndRelease(harness);
    expect(lastPopup(harness)).toMatchObject({ state: { phase: "error", text: expect.stringContaining("429") } });
    expect(harness.cutoutsHandedOut()).toBe(1);
    expectNoCutoutLeft(harness);
  });

  it("an empty model reply is an error, and the cutout is released", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.setChatReply("   ");
    await circleAndRelease(harness);
    expect(lastPopup(harness)).toMatchObject({ state: { phase: "error", text: expect.stringMatching(/empty reply/i) } });
    expectNoCutoutLeft(harness);
  });

  it("secrets in an error are scrubbed before they reach the pop-up", async () => {
    const harness = makeHarness({ transcriptionConfigured: false, redact: (text) => text.split("sk-secret-9").join("[redacted]") });
    harness.setChatReply(async () => {
      throw new Error("bad key sk-secret-9");
    });
    await circleAndRelease(harness);
    expect(lastPopup(harness)).toMatchObject({ state: { text: "bad key [redacted]" } });
  });
});

describe("Companion: circle something and ask (with a spoken question)", () => {
  it("records while circling; the spoken question goes to the model with the cutout, and is shown in the pop-up", async () => {
    const harness = makeHarness();
    harness.setTranscript("say no politely");
    harness.companion.beginAskSelection();
    expect(harness.engineLog).toContain("start");
    const session = harness.lastSessionId();

    harness.companion.endAskSelection();
    expect(harness.engineLog).toContain("stop");
    await harness.companion.handleRecording(harness.clip(session));

    const request = harness.chatCalls[0];
    expect(request.userPrompt).toBe("say no politely");
    expect(request.images).toHaveLength(1);
    expect(popupShows(harness)[0].state).toMatchObject({ phase: "thinking", question: null });
    expect(harness.popupEvents.some((event) => event.state?.question === "say no politely")).toBe(true);
    expectNoCutoutLeft(harness);
  });

  it("circling without saying anything (silent clip) asks the default question", async () => {
    const harness = makeHarness();
    harness.companion.beginAskSelection();
    const session = harness.lastSessionId();
    harness.companion.endAskSelection();
    await harness.companion.handleRecording(harness.clip(session, { isSilentOrTooShort: true }));
    expect(harness.chatCalls[0].userPrompt).toBe("Help me with what I circled.");
    expectNoCutoutLeft(harness);
  });

  it("an empty transcript also falls back to the default question", async () => {
    const harness = makeHarness();
    harness.setTranscript("   ");
    harness.companion.beginAskSelection();
    const session = harness.lastSessionId();
    harness.companion.endAskSelection();
    await harness.companion.handleRecording(harness.clip(session));
    expect(harness.chatCalls[0].userPrompt).toBe("Help me with what I circled.");
  });

  it("a transcription failure is shown in the pop-up and the cutout is released", async () => {
    const harness = makeHarness();
    harness.setTranscript(async () => {
      throw new Error("stt exploded");
    });
    harness.companion.beginAskSelection();
    const session = harness.lastSessionId();
    harness.companion.endAskSelection();
    await harness.companion.handleRecording(harness.clip(session));
    expect(lastPopup(harness)).toMatchObject({ state: { phase: "error", text: expect.stringContaining("stt exploded") } });
    expect(harness.chatCalls).toHaveLength(0);
    expectNoCutoutLeft(harness);
  });
});

describe("Companion: cancelling and interrupting an ask", () => {
  it("another key during the hold (Esc) abandons everything: nothing is sent, the screen grab is discarded", async () => {
    const harness = makeHarness();
    harness.companion.beginAskSelection();
    const session = harness.lastSessionId();
    harness.companion.cancelAskSelection();

    expect(harness.selectionLog).toEqual(["begin", "discard"]);
    expect(harness.trailModes).toEqual([true, false]);
    expect(harness.engineLog).toContain("cancel");
    expect(harness.companion.currentState).toBe("idle");
    await harness.companion.handleRecording(harness.clip(session)); // a late clip must be ignored
    expect(harness.chatCalls).toHaveLength(0);
    expect(harness.cutoutsHandedOut()).toBe(0);
  });

  it("a new typed question while the clip is still being awaited releases the pending cutout (nothing leaks)", async () => {
    const harness = makeHarness();
    harness.companion.beginAskSelection();
    harness.companion.endAskSelection(); // cutout is being produced, clip not back yet
    await harness.companion.handleUserUtterance("a typed question instead");
    await vi.waitFor(() => expect(harness.cutoutsHandedOut()).toBe(1));
    await vi.waitFor(() => expectNoCutoutLeft(harness));
    expect(harness.chatCalls.map((call) => call.userPrompt)).toEqual(["a typed question instead"]);
  });

  it("a newer interaction while an answer is being produced closes the pop-up; the stale answer never appears; cutout released", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    let releaseFirst: (text: string) => void = () => {};
    harness.setChatReply(() => new Promise<string>((resolve) => (releaseFirst = resolve)));
    harness.companion.beginAskSelection();
    harness.companion.endAskSelection();
    await vi.waitFor(() => expect(harness.chatCalls).toHaveLength(1));

    harness.setChatReply("fresh answer. [POINT:none]");
    await harness.companion.handleUserUtterance("new question");
    expect(harness.popupEvents.some((event) => event.kind === "hide")).toBe(true);

    releaseFirst("STALE POP-UP ANSWER");
    await vi.waitFor(() => expectNoCutoutLeft(harness));
    const texts = harness.popupEvents.map((event) => event.state?.text ?? "");
    expect(texts).not.toContain("STALE POP-UP ANSWER");
  });

  it("holding the ask keys again replaces the previous answer (the old pop-up is closed first)", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    await circleAndRelease(harness);
    harness.popupEvents.length = 0;
    harness.companion.beginAskSelection();
    expect(harness.popupEvents[0]).toEqual({ kind: "hide" });
    harness.companion.cancelAskSelection();
  });

  it("pausing during the hold discards the grab and stops the trail; pausing during an answer closes the pop-up", async () => {
    const holding = makeHarness({ transcriptionConfigured: false });
    holding.companion.beginAskSelection();
    holding.companion.setPaused(true);
    expect(holding.selectionLog).toContain("discard");
    expect(holding.trailModes.at(-1)).toBe(false);
    expect(holding.companion.currentState).toBe("idle");

    const answering = makeHarness({ transcriptionConfigured: false });
    let release: (text: string) => void = () => {};
    answering.setChatReply(() => new Promise<string>((resolve) => (release = resolve)));
    answering.companion.beginAskSelection();
    answering.companion.endAskSelection();
    await vi.waitFor(() => expect(answering.chatCalls).toHaveLength(1));
    answering.companion.setPaused(true);
    release("too late");
    await vi.waitFor(() => expectNoCutoutLeft(answering));
    expect(answering.popupEvents.some((event) => event.kind === "hide")).toBe(true);
    expect(answering.popupEvents.map((event) => event.state?.text)).not.toContain("too late");
  });

  it("a slow cut-out does not break the order: the pop-up only opens once the cutout exists", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    harness.holdSelection();
    harness.companion.beginAskSelection();
    harness.companion.endAskSelection();
    await Promise.resolve();
    expect(popupShows(harness)).toHaveLength(0);
    expect(harness.chatCalls).toHaveLength(0);
    harness.releaseSelection();
    await vi.waitFor(() => expect(harness.companion.currentState).toBe("idle"));
    expect(popupShows(harness)).toHaveLength(1);
    expectNoCutoutLeft(harness);
  });
});

describe("Companion: ask gating", () => {
  it("does nothing while paused", () => {
    const harness = makeHarness({ paused: true });
    harness.companion.beginAskSelection();
    expect(harness.selectionLog).toEqual([]);
    expect(harness.companion.currentState).toBe("idle");
  });

  it("does not start while another recording is running", () => {
    const harness = makeHarness();
    harness.companion.beginPushToTalk();
    harness.companion.beginAskSelection();
    expect(harness.selectionLog).toEqual([]);
    expect(harness.companion.getStatus().listeningMode).toBe("hold");
  });

  it("while an ask is held, the voice toggles and a released Alt do not end or hijack it", () => {
    const harness = makeHarness();
    harness.companion.beginAskSelection();
    harness.companion.toggleListening();
    harness.companion.toggleHandsFree();
    harness.companion.endPushToTalk();
    harness.companion.cancelPushToTalk();
    expect(harness.companion.currentState).toBe("listening");
    expect(harness.companion.getStatus().listeningMode).toBe("ask");
    expect(harness.engineLog.filter((entry) => entry === "stop" || entry === "cancel")).toEqual([]);
    harness.companion.cancelAskSelection();
  });

  it("releasing or cancelling the ask keys when no ask is running is a no-op", () => {
    const harness = makeHarness();
    harness.companion.endAskSelection();
    harness.companion.cancelAskSelection();
    expect(harness.selectionLog).toEqual([]);
    expect(harness.trailModes).toEqual([]);
  });

  it("an engine error while circling cancels the ask and discards the grab", () => {
    const harness = makeHarness();
    harness.companion.beginAskSelection();
    harness.companion.handleEngineError("Microphone unavailable");
    expect(harness.selectionLog).toContain("discard");
    expect(harness.trailModes.at(-1)).toBe(false);
    expect(harness.companion.currentState).toBe("idle");
  });

  it("the panel status shows the ask keys", () => {
    expect(makeHarness().companion.getStatus().askKeys).toBe("Alt+Space");
  });

  it("every flow in this file ends with zero cutouts outstanding", async () => {
    const harness = makeHarness({ transcriptionConfigured: false });
    for (let index = 0; index < 4; index++) await circleAndRelease(harness);
    expect(harness.cutoutsHandedOut()).toBe(4);
    expectNoCutoutLeft(harness);
  });
});
