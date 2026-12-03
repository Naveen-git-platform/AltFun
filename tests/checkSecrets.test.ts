import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { findingsForText, secretValuesFromDotenv } from "../scripts/check-secrets.mjs";

// Fake values assembled at run time, so this file itself never contains a key-shaped string.
const fakeGoogleKey = "AIza" + "x".repeat(35);
const fakeOpenRouterKey = "sk-or-v1-" + "a1".repeat(16);

describe("check-secrets scanner", () => {
  it("flags key-shaped text (negative control: a planted key must be caught)", () => {
    expect(findingsForText(`const k = "${fakeGoogleKey}"`)).toContain("Google API key shape");
    expect(findingsForText(`OPENROUTER_API_KEY=${fakeOpenRouterKey}`)).toContain("OpenRouter key shape");
  });

  it("stays quiet on ordinary code and on the empty .env template", () => {
    expect(findingsForText("GEMINI_API_KEY=\nOPENROUTER_API_KEY=\nconst a = 1;")).toEqual([]);
  });

  it("finds exact literal values, such as the real values of a local .env", () => {
    const literals = [{ value: "super-secret-value-123", rule: "a real value from your local .env" }];
    expect(findingsForText("x super-secret-value-123 y", literals)).toEqual(["a real value from your local .env"]);
    expect(findingsForText("nothing here", literals)).toEqual([]);
  });

  it("reads only secret-named values of useful length from a .env file", () => {
    const text = ["GEMINI_API_KEY=abcdefgh12345", "CHAT_PROVIDER=gemini", "# OPENROUTER_API_KEY=", "TOKEN=short", 'MY_SECRET="quoted-value-99"'].join("\n");
    expect(secretValuesFromDotenv(text)).toEqual(["abcdefgh12345", "quoted-value-99"]);
  });
});
