import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { KeyFile, SecretCipher } from "./keyStore";

/**
 * The only place the encrypted key file touches the disk, and the only place that uses Electron's
 * safeStorage (Windows DPAPI: only this Windows user can decrypt). What is written is ciphertext
 * produced by `KeyStore`; see keyStore.ts for the rules and tests/keyStore.test.ts for the proof.
 */
export function electronCipher(): SecretCipher {
  return {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plainText) => new Uint8Array(safeStorage.encryptString(plainText)),
    decrypt: (cipherText) => safeStorage.decryptString(Buffer.from(cipherText)),
  };
}

export function keyFilePath(): string {
  return path.join(app.getPath("userData"), "keys.bin");
}

export function electronKeyFile(filePath: string = keyFilePath()): KeyFile {
  return {
    read() {
      try {
        return fs.readFileSync(filePath, "utf8");
      } catch {
        return null;
      }
    },
    write(text) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, text, { mode: 0o600 });
    },
    remove() {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {
        // already gone
      }
    },
  };
}
