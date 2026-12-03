export interface DoctorOptions {
  /** Validate API keys with read-only calls (no tokens billed). */
  live: boolean;
  /** Also make one tiny real call per capability (a few tokens). Implies `live`. */
  spend: boolean;
  /** Print the machine-readable report instead of text. */
  json: boolean;
}

export function parseDoctorArgs(argv: readonly string[]): DoctorOptions {
  const spend = argv.includes("--spend");
  return {
    spend,
    live: spend || argv.includes("--live"),
    json: argv.includes("--json"),
  };
}
