import { Channels, type AnswerPopupState } from "../shared/ipc";

// Main adds ?glass=1 only when the window really has the acrylic material.
if (new URLSearchParams(location.search).get("glass") === "1") document.documentElement.dataset.glass = "1";

const answerElement = document.getElementById("answer")!;
const questionElement = document.getElementById("question")!;
const copyButton = document.getElementById("copy") as HTMLButtonElement;

let copiedTimer: number | undefined;

function render(state: AnswerPopupState): void {
  questionElement.textContent = state.question ? `Asked: ${state.question}` : "";
  document.body.dataset.phase = state.phase;
  answerElement.className = state.phase === "thinking" ? "thinking" : state.phase === "error" ? "error" : "";

  if (state.phase === "thinking") {
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    answerElement.replaceChildren(spinner, "Looking at what you circled…");
  } else {
    answerElement.textContent = state.text; // textContent only: model output is never treated as HTML
  }

  // Copy is useful once there is something to copy, and never for an error message.
  copyButton.disabled = !(state.text.length > 0 && state.phase !== "error" && state.phase !== "thinking");
  if (state.phase === "streaming") answerElement.scrollTop = answerElement.scrollHeight;
}

window.altfun.on(Channels.answerState, (payload) => render(payload as AnswerPopupState));

copyButton.addEventListener("click", () => {
  window.altfun.send(Channels.answerCopy); // main copies ITS copy of the text; this page never supplies it
  copyButton.textContent = "Copied ✓";
  window.clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => (copyButton.textContent = "Copy"), 1500);
});
const close = () => window.altfun.send(Channels.answerClose);
document.getElementById("close")!.addEventListener("click", close);
document.getElementById("done")!.addEventListener("click", close);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") close();
});
