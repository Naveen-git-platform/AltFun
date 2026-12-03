import type { KeySource, KeyStatus } from "../../shared/ipc";

/**
 * Encrypted storage for the user's API keys, entered in the panel instead of by editing a .env file.
 *
 * This file is pure on purpose: the cipher (Windows DPAPI through Electron's safeStorage) and the file
 * are INJECTED, so the rules below are unit tested without Electron or a disk:
 *  - what reaches the disk is ciphertext only, never the key (tested by looking for it in the file text);
 *  - if encryption is unavailable nothing is written (no plain-text fallback, ever);
 *  - a corrupt or foreign entry is ignored instead of crashing start-up;
 *  - nothing here ever returns a key to a window: callers get only `KeyStatus` (stored / environment / none).
 */

export type StoredKeyName = "GEMINI_API_KEY" | "OPENROUTER_API_KEY";
export const STORED_KEY_NAMES: readonly StoredKeyName[] = ["GEMINI_API_KEY", "OPENROUTER_API_KEY"];
export type StoredKeys = Partial<Record<StoredKeyName, string>>;

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plainText: string): Uint8Array;
  /** Throws when the data is not decryptable (another Windows user, a damaged file). */
  decrypt(cipherText: Uint8Array): string;
}

/** One small file holding the ciphertexts. */
export interface KeyFile {
  read(): string | null;
  write(text: string): void;
  remove(): void;
}

interface FileShape {
  version: 1;
  keys: Record<string, string>; // name -> base64 ciphertext
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

/** Input from a window is untrusted: only key-looking text of a sane length is accepted. */
export function isPlausibleApiKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_\-.~+/=]{8,300}$/.test(value);
}

export function isStoredKeyName(value: unknown): value is StoredKeyName {
  return typeof value === "string" && (STORED_KEY_NAMES as readonly string[]).includes(value);
}

export class KeyStore {
  constructor(
    private readonly cipher: SecretCipher,
    private readonly file: KeyFile,
  ) {}

  /** False when Windows cannot encrypt for this user: keys can then only come from the environment. */
  get canStore(): boolean {
    try {
      return this.cipher.isAvailable();
    } catch {
      return false;
    }
  }

  /** Decrypts everything that can be decrypted. Unreadable entries are skipped. */
  load(): StoredKeys {
    const result: StoredKeys = {};
    if (!this.canStore) return result;
    const shape = this.readShape();
    for (const name of STORED_KEY_NAMES) {
      const encoded = shape.keys[name];
      if (typeof encoded !== "string") continue;
      try {
        const value = this.cipher.decrypt(fromBase64(encoded));
        if (isPlausibleApiKey(value)) result[name] = value;
      } catch {
        // damaged or written by another user: behave as if the key was never saved
      }
    }
    return result;
  }

  /** Saves (encrypted). Returns false, and writes nothing, when the key is implausible or encryption is unavailable. */
  set(name: StoredKeyName, value: string): boolean {
    if (!isPlausibleApiKey(value) || !this.canStore) return false;
    const shape = this.readShape();
    shape.keys[name] = toBase64(this.cipher.encrypt(value));
    this.file.write(JSON.stringify(shape));
    return true;
  }

  remove(name: StoredKeyName): void {
    const shape = this.readShape();
    if (!(name in shape.keys)) return;
    delete shape.keys[name];
    if (Object.keys(shape.keys).length === 0) this.file.remove();
    else this.file.write(JSON.stringify(shape));
  }

  private readShape(): FileShape {
    try {
      const text = this.file.read();
      if (text) {
        const parsed = JSON.parse(text) as Partial<FileShape>;
        if (parsed && parsed.version === 1 && parsed.keys && typeof parsed.keys === "object") {
          return { version: 1, keys: { ...parsed.keys } };
        }
      }
    } catch {
      // unreadable file: start again from empty
    }
    return { version: 1, keys: {} };
  }
}

/**
 * What the panel may know about each key: where it comes from, never its value.
 * `environment` means set outside the app (a real environment variable or a .env file).
 */
export function describeKeyStatus(
  stored: StoredKeys,
  effective: { gemini: string | null; openrouter: string | null },
  canStore: boolean,
): KeyStatus {
  const source = (storedValue: string | undefined, effectiveValue: string | null): KeySource =>
    effectiveValue === null ? "none" : storedValue !== undefined && storedValue === effectiveValue ? "stored" : "environment";
  return {
    canStore,
    gemini: source(stored.GEMINI_API_KEY, effective.gemini),
    openrouter: source(stored.OPENROUTER_API_KEY, effective.openrouter),
  };
}
