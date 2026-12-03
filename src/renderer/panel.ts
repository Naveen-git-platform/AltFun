import { chordTextFromCodes } from "../shared/hotkeyCapture";
import {
  Channels,
  type DiagnosticItem,
  type HotkeyId,
  type HotkeyInfo,
  type KeySource,
  type ModelChoice,
  type PanelMessage,
  type ProviderReadiness,
  type SaveKeyResult,
  type SetHotkeyResult,
} from "../shared/ipc";

// Main adds ?glass=1 only when the window really has the acrylic material.
if (new URLSearchParams(location.search).get("glass") === "1") document.documentElement.dataset.glass = "1";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const questionBox = element<HTMLTextAreaElement>("question");
const alwaysShowCheckbox = element<HTMLInputElement>("alwaysShow");
const launchAtLoginCheckbox = element<HTMLInputElement>("launchAtLogin");

function providerCell(target: HTMLElement, provider: ProviderReadiness): void {
  target.textContent = provider.ready ? provider.label : `${provider.label} (no key)`;
  target.className = provider.ready ? "ok" : "bad";
}

// ---- API keys ---------------------------------------------------------------
const KEY_STATE_TEXT: Record<KeySource, string> = {
  stored: "saved (encrypted)",
  environment: "set outside the app",
  none: "not set",
};

function renderKeys(keys: PanelMessage["keys"]): void {
  for (const provider of ["gemini", "openrouter"] as const) {
    const source = keys[provider];
    const state = element(`${provider}KeyState`);
    state.textContent = KEY_STATE_TEXT[source];
    state.className = source === "none" ? "warn" : "ok";
    element(`${provider}KeyRemove`).hidden = source !== "stored";
    element<HTMLInputElement>(`${provider}KeyInput`).disabled = !keys.canStore;
    element<HTMLButtonElement>(`${provider}KeySave`).disabled = !keys.canStore;
  }
  if (!keys.canStore) {
    element("keyMessage").textContent = "Windows cannot encrypt keys for this account. Put keys in a .env file instead (see README).";
  }
}

function showKeyMessage(text: string, good: boolean): void {
  const message = element("keyMessage");
  message.textContent = text;
  message.className = good ? "ok" : "bad";
}

for (const provider of ["gemini", "openrouter"] as const) {
  const input = element<HTMLInputElement>(`${provider}KeyInput`);
  const save = element<HTMLButtonElement>(`${provider}KeySave`);
  save.addEventListener("click", async () => {
    const key = input.value.trim();
    if (!key) return;
    save.disabled = true;
    showKeyMessage("Checking the key…", true);
    try {
      const result = await window.altfun.invoke<SaveKeyResult>(Channels.panelSaveKey, { provider, key });
      if (result.saved) input.value = ""; // the page keeps nothing once main has it
      showKeyMessage(result.message, result.saved);
    } catch {
      showKeyMessage("Could not save the key.", false);
    } finally {
      save.disabled = false;
    }
  });
  element(`${provider}KeyGet`).addEventListener("click", () => window.altfun.send(Channels.panelOpenKeyPage, provider));
  element(`${provider}KeyRemove`).addEventListener("click", () => {
    window.altfun.send(Channels.panelRemoveKey, provider);
    showKeyMessage("Saved key removed.", true);
  });
}

// ---- shortcuts: click Change, press the keys, let go ----------------------------
let lastHotkeys: Record<HotkeyId, HotkeyInfo> | null = null;
let capturingId: HotkeyId | null = null;
const pressedCodes = new Set<string>();

function showHotkeyMessage(text: string, good: boolean): void {
  const message = element("hotkeyMessage");
  message.textContent = text;
  message.className = good ? "ok" : "bad";
}

function renderHotkeys(hotkeys: Record<HotkeyId, HotkeyInfo>): void {
  lastHotkeys = hotkeys;
  const rows = element("hotkeyRows");
  rows.replaceChildren();
  for (const id of ["talk", "ask", "pause"] as const) {
    const info = hotkeys[id];
    const row = document.createElement("div");
    row.className = "hk";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = info.name;
    const chord = document.createElement("kbd");
    const capturing = capturingId === id;
    chord.textContent = capturing ? "press keys…" : info.chord || "off";
    chord.classList.toggle("capturing", capturing);
    const change = document.createElement("button");
    change.className = "secondary";
    change.textContent = capturing ? "Cancel" : "Change";
    change.addEventListener("click", () => (capturing ? stopCapture() : startCapture(id)));
    row.append(name, chord, change);
    if (info.optional && info.chord !== "") {
      const off = document.createElement("button");
      off.className = "secondary";
      off.textContent = "Off";
      off.addEventListener("click", () => void applyHotkey(id, ""));
      row.append(off);
    }
    if (!info.isDefault) {
      const reset = document.createElement("button");
      reset.className = "secondary";
      reset.textContent = "Reset";
      reset.addEventListener("click", () => {
        window.altfun.send(Channels.panelResetHotkey, id);
        showHotkeyMessage("Back to the default.", true);
      });
      row.append(reset);
    }
    rows.append(row);
  }
}

function startCapture(id: HotkeyId): void {
  capturingId = id;
  pressedCodes.clear();
  showHotkeyMessage("Hold the keys you want, then let go. Esc cancels.", true);
  if (lastHotkeys) renderHotkeys(lastHotkeys);
}

function stopCapture(): void {
  capturingId = null;
  pressedCodes.clear();
  if (lastHotkeys) renderHotkeys(lastHotkeys);
}

async function applyHotkey(id: HotkeyId, chord: string): Promise<void> {
  try {
    const result = await window.altfun.invoke<SetHotkeyResult>(Channels.panelSetHotkey, { id, chord });
    showHotkeyMessage(result.ok ? (chord === "" ? "Shortcut switched off." : "Shortcut changed.") : (result.error ?? "That shortcut cannot be used."), result.ok);
  } catch {
    showHotkeyMessage("Could not change the shortcut.", false);
  }
}

window.addEventListener("keydown", (event) => {
  if (capturingId === null) return;
  event.preventDefault();
  if (event.code === "Escape") return stopCapture();
  pressedCodes.add(event.code);
});
window.addEventListener("keyup", (event) => {
  if (capturingId === null) return;
  event.preventDefault();
  if (pressedCodes.size === 0) return;
  const id = capturingId;
  const chord = chordTextFromCodes(pressedCodes);
  stopCapture();
  if (chord === null) {
    showHotkeyMessage("That key cannot be used in a shortcut.", false);
    return;
  }
  void applyHotkey(id, chord);
});

function render(status: PanelMessage): void {
  renderKeys(status.keys);
  renderHotkeys(status.hotkeys);
  const pill = element("pill");
  const pillState = status.paused ? "paused" : status.state;
  pill.textContent =
    pillState === "listening" && status.listeningMode === "hands-free"
      ? "listening (hands-free)"
      : pillState === "listening" && status.listeningMode === "ask"
        ? "circling…"
        : pillState;
  pill.dataset.state = pillState;

  // Pause: inert AltFun. Dim the controls so it is obvious nothing will happen.
  const pauseButton = element("pause");
  pauseButton.textContent = status.paused ? "Resume" : "Pause";
  pauseButton.classList.toggle("resume", status.paused);
  element("pausedBanner").hidden = !status.paused;
  element("talkCard").classList.toggle("disabled", status.paused);
  questionBox.disabled = status.paused;
  element<HTMLButtonElement>("ask").disabled = status.paused;

  // How to talk: hold-to-talk if the keyboard reader works, else the fallback toggle shortcut.
  const hint = element("hint");
  hint.replaceChildren();
  const key = (text: string) => {
    const keyElement = document.createElement("kbd");
    keyElement.textContent = text;
    return keyElement;
  };
  if (status.pushToTalk.holdKeys) {
    const holdKeys = status.pushToTalk.holdKeys;
    hint.append("Hold ", key(holdKeys), " to talk, release to send.");
    hint.append(document.createElement("br"), "Double-tap ", key(holdKeys), " for hands-free; double-tap again to stop.");
  } else {
    hint.append("Press ", key(status.pushToTalk.fallbackHotkey.replace("Control", "Ctrl")), " to talk, press again to send.");
  }
  if (status.askKeys) {
    hint.append(document.createElement("br"), "Hold ", key(status.askKeys), ", circle something with the cursor, release: the answer pops up next to it (say a question while circling if you like).");
  }
  providerCell(element("chat"), status.providers.chat);
  providerCell(element("stt"), status.providers.speechToText);
  providerCell(element("tts"), status.providers.textToSpeech);

  alwaysShowCheckbox.checked = status.alwaysShowBuddy;
  launchAtLoginCheckbox.checked = status.launchAtLogin.enabled;
  launchAtLoginCheckbox.disabled = !status.launchAtLogin.supported;
  element("launchAtLoginNote").hidden = status.launchAtLogin.supported;
  providerSelect.value = status.settings.chatProvider;
  modelField.hidden = status.settings.chatProvider !== "openrouter";
  if (status.settings.chatProvider === "openrouter") {
    void loadModelsOnce(status.settings.openRouterModel);
    if (modelsLoaded) modelSelect.value = status.settings.openRouterModel ?? "";
  }
  element("reply").textContent = status.lastReplyText ?? "";

  const errorElement = element("error");
  errorElement.textContent = status.lastError ?? "";
  errorElement.style.display = status.lastError ? "block" : "none";
}

// ---- provider + model selection --------------------------------------------
const providerSelect = element<HTMLSelectElement>("provider");
const modelSelect = element<HTMLSelectElement>("orModel");
const modelField = element("orModelField");
let modelsLoaded = false;
let loadingModels = false;

async function loadModelsOnce(chosenModel: string | null): Promise<void> {
  if (modelsLoaded || loadingModels) return;
  loadingModels = true;
  try {
    const models = await window.altfun.invoke<ModelChoice[]>(Channels.panelListModels);
    modelSelect.replaceChildren();
    const addGroup = (label: string, group: ModelChoice[]) => {
      if (group.length === 0) return;
      const groupElement = document.createElement("optgroup");
      groupElement.label = label;
      for (const model of group) {
        const option = document.createElement("option");
        option.value = model.id;
        option.textContent = model.name;
        groupElement.append(option);
      }
      modelSelect.append(groupElement);
    };
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a model…";
    modelSelect.append(placeholder);
    addGroup("Free", models.filter((model) => model.isFree));
    addGroup("Paid", models.filter((model) => !model.isFree));
    modelSelect.value = chosenModel ?? "";
    modelsLoaded = true;
  } catch {
    modelSelect.replaceChildren(new Option("Could not load models (offline?)", ""));
  } finally {
    loadingModels = false;
  }
}

providerSelect.addEventListener("change", () => window.altfun.send(Channels.panelSetChatProvider, providerSelect.value));
modelSelect.addEventListener("change", () => {
  if (modelSelect.value) window.altfun.send(Channels.panelSetOpenRouterModel, modelSelect.value);
});

// ---- diagnostics --------------------------------------------------------------
const diagnosticsBox = element("diag");
element("runChecks").addEventListener("click", async () => {
  diagnosticsBox.textContent = "Running checks…";
  try {
    const items = await window.altfun.invoke<DiagnosticItem[]>(Channels.panelRunDiagnostics);
    diagnosticsBox.replaceChildren(
      ...items.map((item) => {
        const row = document.createElement("div");
        const badge = document.createElement("b");
        badge.textContent = item.status.toUpperCase();
        badge.className = item.status === "pass" ? "ok" : item.status === "fail" ? "bad" : "warn";
        row.append(badge, `${item.title}: ${item.detail}`);
        if (item.fix && item.status !== "pass") {
          const hint = document.createElement("small");
          hint.textContent = `fix: ${item.fix}`;
          row.append(hint);
        }
        return row;
      }),
    );
  } catch (error) {
    diagnosticsBox.textContent = `Checks could not run: ${String(error)}`;
  }
});

function submitQuestion(): void {
  const text = questionBox.value.trim();
  if (!text) return;
  window.altfun.send(Channels.panelAsk, text);
  questionBox.value = "";
}

element("ask").addEventListener("click", submitQuestion);
questionBox.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submitQuestion();
  }
});
element("talk").addEventListener("click", () => window.altfun.send(Channels.panelToggleListening));
element("pause").addEventListener("click", () => {
  // The button label is the current action: "Pause" pauses, "Resume" resumes.
  window.altfun.send(Channels.panelSetPaused, element("pause").textContent === "Pause");
});
element("quit").addEventListener("click", () => window.altfun.send(Channels.panelQuit));
alwaysShowCheckbox.addEventListener("change", () =>
  window.altfun.send(Channels.panelSetAlwaysShowBuddy, alwaysShowCheckbox.checked),
);

launchAtLoginCheckbox.addEventListener("change", () =>
  window.altfun.send(Channels.panelSetLaunchAtLogin, launchAtLoginCheckbox.checked),
);

window.altfun.on(Channels.panelStatus, (payload) => render(payload as PanelMessage));
void window.altfun.invoke<PanelMessage>(Channels.panelGetStatus).then(render);
