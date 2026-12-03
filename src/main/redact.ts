/** Replaces every secret (6+ chars) in `text`, so keys can never reach a report, log or panel. */
export function createRedactor(secrets: Array<string | null | undefined>): (text: string) => string {
  const usable = secrets.filter((secret): secret is string => typeof secret === "string" && secret.length >= 6);
  return (text) => usable.reduce((current, secret) => current.split(secret).join("[redacted]"), text);
}
