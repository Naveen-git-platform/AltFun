import { describe, expect, it } from "vitest";
import { describeKeyStatus, isPlausibleApiKey, KeyStore, type KeyFile, type SecretCipher } from "../src/main/keys/keyStore";
import { verifyApiKey } from "../src/main/keys/keyTest";
import { createRedactor } from "../src/main/redact";

// Fake keys are assembled at run time so this file never contains a key-shaped string.
const GEMINI = "AIza" + "g".repeat(35);
const OPENROUTER = "sk-or-v1-" + "b2".repeat(20);

/** A visible stand-in for DPAPI: bytes are reversed and shifted, so plain text cannot survive by accident. */
function fakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (text) => Uint8Array.from(Buffer.from(text, "utf8")).map((byte) => (byte + 7) % 256).reverse(),
    decrypt: (bytes) => {
      if (bytes[0] === 0xff) throw new Error("not decryptable");
      return Buffer.from(Uint8Array.from(bytes).reverse().map((byte) => (byte + 256 - 7) % 256)).toString("utf8");
    },
  };
}

function memoryFile(initial: string | null = null): KeyFile & { text: string | null; writes: number } {
  const file = {
    text: initial,
    writes: 0,
    read: () => file.text,
    write: (text: string) => {
      file.text = text;
      file.writes++;
    },
    remove: () => {
      file.text = null;
    },
  };
  return file;
}

describe("KeyStore", () => {
  it("round-trips keys, and the file holds ciphertext only (negative control: it must not contain the key)", () => {
    const file = memoryFile();
    const store = new KeyStore(fakeCipher(), file);
    expect(store.set("GEMINI_API_KEY", GEMINI)).toBe(true);
    expect(store.set("OPENROUTER_API_KEY", OPENROUTER)).toBe(true);

    expect(file.text).not.toBeNull();
    expect(file.text).not.toContain(GEMINI);
    expect(file.text).not.toContain(OPENROUTER);
    expect(file.text).not.toContain(Buffer.from(GEMINI).toString("base64")); // not merely base64 either
    expect(new KeyStore(fakeCipher(), file).load()).toEqual({ GEMINI_API_KEY: GEMINI, OPENROUTER_API_KEY: OPENROUTER });
  });

  it("writes NOTHING when encryption is unavailable (there is no plain-text fallback)", () => {
    const file = memoryFile();
    const store = new KeyStore(fakeCipher(false), file);
    expect(store.canStore).toBe(false);
    expect(store.set("GEMINI_API_KEY", GEMINI)).toBe(false);
    expect(file.writes).toBe(0);
    expect(store.load()).toEqual({});
  });

  it("refuses implausible values and never writes them", () => {
    const file = memoryFile();
    const store = new KeyStore(fakeCipher(), file);
    for (const bad of ["", "short", "has spaces in it 12345", "line\nbreak12345", "x".repeat(301)]) {
      expect(store.set("GEMINI_API_KEY", bad)).toBe(false);
    }
    expect(file.writes).toBe(0);
  });

  it("ignores a damaged, foreign or garbage file instead of crashing", () => {
    expect(new KeyStore(fakeCipher(), memoryFile("not json")).load()).toEqual({});
    expect(new KeyStore(fakeCipher(), memoryFile('{"version":2,"keys":{}}')).load()).toEqual({});
    const undecryptable = JSON.stringify({ version: 1, keys: { GEMINI_API_KEY: Buffer.from([0xff, 1, 2]).toString("base64") } });
    expect(new KeyStore(fakeCipher(), memoryFile(undecryptable)).load()).toEqual({});
  });

  it("removing the last key deletes the file; removing one keeps the other", () => {
    const file = memoryFile();
    const store = new KeyStore(fakeCipher(), file);
    store.set("GEMINI_API_KEY", GEMINI);
    store.set("OPENROUTER_API_KEY", OPENROUTER);
    store.remove("GEMINI_API_KEY");
    expect(store.load()).toEqual({ OPENROUTER_API_KEY: OPENROUTER });
    store.remove("OPENROUTER_API_KEY");
    expect(file.text).toBeNull();
  });

  it("key validation accepts real key shapes", () => {
    expect(isPlausibleApiKey(GEMINI)).toBe(true);
    expect(isPlausibleApiKey(OPENROUTER)).toBe(true);
    expect(isPlausibleApiKey(42)).toBe(false);
  });
});

describe("describeKeyStatus: what the panel may learn", () => {
  it("reports where each key comes from and never contains a key value", () => {
    const status = describeKeyStatus({ GEMINI_API_KEY: GEMINI }, { gemini: GEMINI, openrouter: OPENROUTER }, true);
    expect(status).toEqual({ canStore: true, gemini: "stored", openrouter: "environment" });
    const text = JSON.stringify(status);
    expect(text).not.toContain(GEMINI);
    expect(text).not.toContain(OPENROUTER);
  });

  it("an environment key that differs from the stored one is reported as environment (it wins)", () => {
    expect(describeKeyStatus({ GEMINI_API_KEY: GEMINI }, { gemini: "AIza" + "z".repeat(35), openrouter: null }, true).gemini).toBe("environment");
  });

  it("no key anywhere is none", () => {
    expect(describeKeyStatus({}, { gemini: null, openrouter: null }, false)).toEqual({ canStore: false, gemini: "none", openrouter: "none" });
  });
});

describe("verifyApiKey", () => {
  const reply = (status: number) => async () => ({ status });

  it("accepts 200, treats 429 as accepted-but-limited, rejects 400/401/403, keeps the key on other errors", async () => {
    expect(await verifyApiKey("gemini", GEMINI, reply(200))).toMatchObject({ accepted: true, rejected: false });
    expect(await verifyApiKey("gemini", GEMINI, reply(429))).toMatchObject({ accepted: true, rejected: false });
    for (const status of [400, 401, 403]) expect(await verifyApiKey("openrouter", OPENROUTER, reply(status))).toMatchObject({ accepted: false, rejected: true });
    expect(await verifyApiKey("openrouter", OPENROUTER, reply(503))).toMatchObject({ accepted: false, rejected: false });
  });

  it("a network failure is 'could not check', not 'wrong key'", async () => {
    const offline = async () => {
      throw new Error("ECONNRESET");
    };
    expect(await verifyApiKey("gemini", GEMINI, offline)).toMatchObject({ accepted: false, rejected: false });
  });

  it("the key goes in a header, never in the URL, and never in the message", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const spy = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers });
      return { status: 401 };
    };
    for (const [provider, key] of [["gemini", GEMINI], ["openrouter", OPENROUTER]] as const) {
      const outcome = await verifyApiKey(provider, key, spy as never);
      expect(outcome.message).not.toContain(key);
    }
    for (const call of seen) {
      expect(call.url).not.toContain(GEMINI);
      expect(call.url).not.toContain(OPENROUTER);
      expect(Object.values(call.headers).join(" ")).toMatch(/AIza|sk-or-v1/);
    }
  });
});

describe("redaction follows keys entered while the app runs", () => {
  it("a function of secrets is re-read on every call", () => {
    let current: Array<string | null> = [null];
    const redact = createRedactor(() => current);
    expect(redact(`failed with ${GEMINI}`)).toContain(GEMINI); // not known yet
    current = [GEMINI];
    expect(redact(`failed with ${GEMINI}`)).toBe("failed with [redacted]");
  });
});
