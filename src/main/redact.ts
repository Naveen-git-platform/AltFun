type Secrets = Array<string | null | undefined>;

/**
 * Replaces every secret (6+ chars) in `text`, so keys can never reach a report, log or panel.
 * Pass a function when keys can change while the app runs (a key entered in the panel): it is asked
 * again on every call.
 */
export function createRedactor(secrets: Secrets | (() => Secrets)): (text: string) => string {
  return (text) => {
    const list = typeof secrets === "function" ? secrets() : secrets;
    const usable = list.filter((secret): secret is string => typeof secret === "string" && secret.length >= 6);
    return usable.reduce((current, secret) => current.split(secret).join("[redacted]"), text);
  };
}
