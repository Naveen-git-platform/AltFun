/**
 * Preflight "doctor" framework: small, dependency-free, and independent of
 * Electron so every behaviour (timeouts, crashes, redaction, exit codes) is
 * unit tested. The checks themselves live next to it.
 *
 * Status meanings:
 *   pass - works.
 *   warn - works but something is off, or expected-before-setup (e.g. no API key yet).
 *   fail - a tool the app needs does not work; `fix` says what to do.
 *   skip - not applicable (e.g. live check with no key).
 */
export type CheckStatus = "pass" | "warn" | "fail" | "skip";
export type CheckGroup = "desktop" | "network" | "config" | "live";

export interface CheckResult {
  status: CheckStatus;
  detail: string;
  /** What the user should do about a warn/fail. */
  fix?: string;
}

export interface Check {
  id: string;
  title: string;
  group: CheckGroup;
  /** Defaults to 10 s. A check that hangs is a failure, not a stuck doctor. */
  timeoutMs?: number;
  run(): Promise<CheckResult>;
}

export interface CheckReport extends CheckResult {
  id: string;
  title: string;
  group: CheckGroup;
  durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export { createRedactor } from "../redact";

/** Runs checks one after another (they may share windows/devices), never throwing. */
export async function runChecks(
  checks: Check[],
  options: { redact?: (text: string) => string; onResult?: (report: CheckReport) => void } = {},
): Promise<CheckReport[]> {
  const redact = options.redact ?? ((text: string) => text);
  const reports: CheckReport[] = [];

  for (const check of checks) {
    const startedAt = Date.now();
    const timeoutMs = check.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let result: CheckResult;
    let timer: NodeJS.Timeout | undefined;

    try {
      result = await Promise.race([
        check.run(),
        new Promise<CheckResult>((resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                status: "fail",
                detail: `timed out after ${Math.round(timeoutMs / 1000)}s`,
                fix: "Something is hanging; re-run, and check antivirus/firewall or a busy machine.",
              }),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      result = {
        status: "fail",
        detail: `check crashed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    const report: CheckReport = {
      id: check.id,
      title: check.title,
      group: check.group,
      status: result.status,
      detail: redact(result.detail),
      fix: result.fix ? redact(result.fix) : undefined,
      durationMs: Date.now() - startedAt,
    };
    reports.push(report);
    options.onResult?.(report);
  }
  return reports;
}

/** Non-zero exit only when something the app needs is broken. Warnings don't fail the run. */
export function exitCodeFor(reports: CheckReport[]): number {
  return reports.some((report) => report.status === "fail") ? 1 : 0;
}

export function summarize(reports: CheckReport[]): Record<CheckStatus, number> {
  const counts: Record<CheckStatus, number> = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const report of reports) counts[report.status]++;
  return counts;
}

const LABEL: Record<CheckStatus, string> = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };

export function formatReportLine(report: CheckReport): string {
  const lines = [`${LABEL[report.status]}  ${report.title}: ${report.detail}  (${report.durationMs} ms)`];
  if (report.fix && (report.status === "warn" || report.status === "fail")) lines.push(`      fix: ${report.fix}`);
  return lines.join("\n");
}

export function formatReport(reports: CheckReport[]): string {
  const counts = summarize(reports);
  return [
    ...reports.map(formatReportLine),
    "",
    `${counts.pass} passed, ${counts.warn} warnings, ${counts.fail} failed, ${counts.skip} skipped`,
    exitCodeFor(reports) === 0 ? "RESULT: OK" : "RESULT: PROBLEMS FOUND",
  ].join("\n");
}
