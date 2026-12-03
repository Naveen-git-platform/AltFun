import type { Point, Rectangle } from "../../shared/geometry";

/**
 * Scoring for the pointing-accuracy measurement. Pure maths (no Electron, no network) so the
 * scoring itself is unit tested: a measurement tool that miscounts would be worse than none.
 *
 * "Hit" = the arrow would land INSIDE the target's true box. "Lenient hit" = within
 * LENIENT_MARGIN_PX of it (about the size of the arrow tip, i.e. visibly on the target).
 */
export const LENIENT_MARGIN_PX = 8;

export interface Target {
  id: string;
  /** Size/kind bucket used for the report, e.g. "icon", "word-12px". */
  group: string;
  /** What the person is asked to find. */
  question: string;
  /** True on-screen box in global device-independent pixels. */
  rect: Rectangle;
}

export interface Attempt {
  target: Target;
  /** Where the arrow would land in global DIP, or null if the model gave no usable point. */
  predicted: Point | null;
  latencyMs: number;
  /** Set when the call itself failed (rate limit, network). Such attempts are excluded from accuracy. */
  failure?: string;
}

export interface Score {
  answered: boolean;
  hit: boolean;
  lenientHit: boolean;
  /** Distance from the target's centre, in px; null when there was no answer. */
  distancePx: number | null;
  /** Same distance divided by half of the target's shorter side (1.0 = right on the edge). */
  distanceInTargetRadii: number | null;
}

export function scoreAttempt(attempt: Attempt): Score {
  const { predicted, target } = attempt;
  if (!predicted) return { answered: false, hit: false, lenientHit: false, distancePx: null, distanceInTargetRadii: null };

  const { rect } = target;
  const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const distancePx = Math.hypot(predicted.x - centre.x, predicted.y - centre.y);
  const inside = (margin: number) =>
    predicted.x >= rect.x - margin &&
    predicted.x <= rect.x + rect.width + margin &&
    predicted.y >= rect.y - margin &&
    predicted.y <= rect.y + rect.height + margin;

  return {
    answered: true,
    hit: inside(0),
    lenientHit: inside(LENIENT_MARGIN_PX),
    distancePx,
    distanceInTargetRadii: distancePx / (Math.min(rect.width, rect.height) / 2),
  };
}

/** Linear-interpolated percentile of a list (p in 0..100). Empty list gives null. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export interface GroupSummary {
  group: string;
  /** Attempts that reached the model and returned (failed calls excluded). */
  attempts: number;
  answeredRate: number;
  hitRate: number;
  lenientHitRate: number;
  medianPx: number | null;
  p90Px: number | null;
  medianLatencyMs: number | null;
}

export function summarize(attempts: Attempt[]): GroupSummary[] {
  const groups = [...new Set(attempts.map((attempt) => attempt.target.group))];
  const rows = [...groups, "ALL"].map((group): GroupSummary => {
    const mine = attempts.filter((attempt) => !attempt.failure && (group === "ALL" || attempt.target.group === group));
    const scores = mine.map(scoreAttempt);
    const distances = scores.flatMap((score) => (score.distancePx === null ? [] : [score.distancePx]));
    const rate = (count: number) => (mine.length === 0 ? 0 : count / mine.length);
    return {
      group,
      attempts: mine.length,
      answeredRate: rate(scores.filter((score) => score.answered).length),
      hitRate: rate(scores.filter((score) => score.hit).length),
      lenientHitRate: rate(scores.filter((score) => score.lenientHit).length),
      medianPx: percentile(distances, 50),
      p90Px: percentile(distances, 90),
      medianLatencyMs: percentile(mine.map((attempt) => attempt.latencyMs), 50),
    };
  });
  return rows;
}

const pct = (value: number) => `${Math.round(value * 100)}%`.padStart(4);
const px = (value: number | null) => (value === null ? "  -  " : value.toFixed(0).padStart(4) + "px");

export function formatSummary(title: string, rows: GroupSummary[], failures: number): string {
  const header = "group".padEnd(14) + "n".padStart(4) + "  answered   hit  lenient  median    p90   latency";
  const lines = rows.map(
    (row) =>
      row.group.padEnd(14) +
      String(row.attempts).padStart(4) +
      "   " + pct(row.answeredRate) + "     " + pct(row.hitRate) + "    " + pct(row.lenientHitRate) +
      "   " + px(row.medianPx) + "  " + px(row.p90Px) + "   " + (row.medianLatencyMs === null ? "  -" : `${Math.round(row.medianLatencyMs)}ms`),
  );
  return [title, header, ...lines, failures > 0 ? `(${failures} call(s) failed and are excluded)` : ""].filter(Boolean).join("\n");
}
