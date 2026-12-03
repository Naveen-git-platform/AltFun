import type { Rectangle } from "../../shared/geometry";
import type { AnswerPopupState } from "../../shared/ipc";

/** What Companion needs from the little answer window. `AnswerPopup` implements it. */
export interface AnswerPopupPort {
  /** Open (or reuse) the pop-up next to `anchor` (the circled area), showing `state`. */
  show(anchor: Rectangle | null, state: AnswerPopupState): void;
  /** Replace what it shows (streamed text, final text, an error). */
  update(state: AnswerPopupState): void;
  /** Close it and forget the text. */
  hide(): void;
}
