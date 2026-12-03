/**
 * Scoring for the spoken test (`npm run voicetest`). Pure maths, unit tested: a measurement tool
 * that miscounts would be worse than none.
 *
 * Word error rate (WER) is the standard speech-recognition measure: the minimum number of word
 * substitutions, insertions and deletions needed to turn what was heard into what was said,
 * divided by the number of words said. 0 = perfect, 1 = every word wrong (it can exceed 1).
 */

const NUMBER_WORDS: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };

/** Lower-case words with punctuation removed, and small number words written as digits so "two" equals "2". */
export function normaliseWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "") // "don't" -> "dont" on both sides
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => NUMBER_WORDS[word] ?? word);
}

/** Word-level edit distance (substitutions + insertions + deletions). */
export function editDistance(reference: string[], heard: string[]): number {
  const previous = Array.from({ length: heard.length + 1 }, (_, index) => index);
  for (let i = 1; i <= reference.length; i++) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= heard.length; j++) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (reference[i - 1] === heard[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[heard.length];
}

export interface UtteranceScore {
  /** Word error rate against what was meant to be said. */
  wer: number;
  exact: boolean;
  /** The first word said made it into the transcript (the start of the clip was not lost). */
  firstWordHeard: boolean;
  /** The last word said made it into the transcript (the end was not cut off on release). */
  lastWordHeard: boolean;
}

export function scoreUtterance(reference: string, transcript: string | null): UtteranceScore {
  const said = normaliseWords(reference);
  const heard = normaliseWords(transcript ?? "");
  if (said.length === 0) throw new Error("the reference phrase has no words");
  return {
    wer: editDistance(said, heard) / said.length,
    exact: said.length === heard.length && said.every((word, index) => word === heard[index]),
    firstWordHeard: heard.includes(said[0]),
    lastWordHeard: heard.includes(said[said.length - 1]),
  };
}

export interface VoiceSummary {
  phrases: number;
  meanWer: number;
  medianWer: number;
  exactShare: number;
  firstWordShare: number;
  lastWordShare: number;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarizeVoice(scores: UtteranceScore[]): VoiceSummary | null {
  if (scores.length === 0) return null;
  const share = (predicate: (score: UtteranceScore) => boolean) => scores.filter(predicate).length / scores.length;
  return {
    phrases: scores.length,
    meanWer: scores.reduce((sum, score) => sum + score.wer, 0) / scores.length,
    medianWer: median(scores.map((score) => score.wer)) ?? 0,
    exactShare: share((score) => score.exact),
    firstWordShare: share((score) => score.firstWordHeard),
    lastWordShare: share((score) => score.lastWordHeard),
  };
}

/** Decides from microphone level readings (0..1, every ~100 ms) when the speaker has stopped talking. */
export class SpeechEndDetector {
  private heardSpeech = false;
  private quietSince: number | null = null;

  constructor(
    private readonly options: { speechLevel: number; quietLevel: number; quietMs: number } = { speechLevel: 0.12, quietLevel: 0.05, quietMs: 350 },
  ) {}

  /** Feed each reading with its time in ms; returns true once speech was heard and has then stopped. */
  update(level: number, atMs: number): boolean {
    if (level >= this.options.speechLevel) {
      this.heardSpeech = true;
      this.quietSince = null;
      return false;
    }
    if (!this.heardSpeech) return false;
    if (level > this.options.quietLevel) {
      this.quietSince = null; // trailing breath or a soft word, not yet silence
      return false;
    }
    this.quietSince ??= atMs;
    return atMs - this.quietSince >= this.options.quietMs;
  }

  get hasHeardSpeech(): boolean {
    return this.heardSpeech;
  }
}
