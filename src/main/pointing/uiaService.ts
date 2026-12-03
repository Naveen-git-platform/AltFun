import { spawn } from "node:child_process";
import { decodeRects, decodeSnapshot, type PixelRect, type UiaSnapshot } from "./uiaProtocol";
import { UIA_SERVICE_SCRIPT } from "./uiaScript";

/** The slice of a child process the service needs; a fake in tests. */
export interface HelperProcess {
  write(line: string): void;
  onLine(handler: (line: string) => void): void;
  onExit(handler: () => void): void;
  kill(): void;
}

export type HelperLauncher = () => HelperProcess;

/** Starts the real PowerShell helper. The script is passed encoded on the command line: nothing is written to disk. */
export function launchPowerShellHelper(): HelperProcess {
  const encoded = Buffer.from(UIA_SERVICE_SCRIPT, "utf16le").toString("base64");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  let pending = "";
  const lineHandlers: Array<(line: string) => void> = [];
  child.stdout.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline).replace(/\r$/, "");
      pending = pending.slice(newline + 1);
      for (const handler of lineHandlers) handler(line);
    }
  });
  child.stdin.on("error", () => {}); // a closed pipe is reported through onExit
  return {
    write: (line) => void child.stdin.write(line + "\n"),
    onLine: (handler) => void lineHandlers.push(handler),
    onExit: (handler) => void child.once("exit", handler),
    kill: () => void child.kill(),
  };
}

const MAX_RESTARTS = 3;

/**
 * Asks Windows UI Automation where the controls and text of the foreground window are, through a helper
 * that stays running (starting PowerShell costs about 0.7 s once; a request then takes about 0.05 to 0.3 s).
 *
 * Nothing here ever throws or blocks a question: a missing, slow or crashed helper just means "no element
 * map this time" (null / empty) and the app falls back to the screenshot alone. Results live in memory only.
 */
export class UiaService {
  private helper: HelperProcess | null = null;
  private ready: Promise<boolean> | null = null;
  private nextId = 1;
  private restarts = 0;
  private disposed = false;
  private readonly waiting = new Map<string, (payload: unknown) => void>();

  constructor(
    private readonly launch: HelperLauncher,
    /** AltFun's own process id: its own windows are never described. */
    private readonly ownPid: number,
    private readonly platform: string = process.platform,
  ) {}

  get isAvailable(): boolean {
    return this.platform === "win32" && !this.disposed && this.restarts <= MAX_RESTARTS;
  }

  /** Starts the helper now so the first question does not pay for it. */
  warmUp(): void {
    void this.ensureReady();
  }

  /** The named controls of the foreground window, or null (nothing usable, too slow, helper unavailable). */
  async snapshot(timeoutMs = 1500, maxElements = 150): Promise<UiaSnapshot | null> {
    const payload = await this.request(`snapshot {id} ${this.ownPid} ${maxElements}`, timeoutMs);
    return payload === null ? null : decodeSnapshot(payload, maxElements);
  }

  /** Where `phrase` appears in the foreground window's text (physical pixels); empty when unknown. */
  async findText(phrase: string, timeoutMs = 1500): Promise<PixelRect[]> {
    const trimmed = phrase.trim().slice(0, 200);
    if (!trimmed) return [];
    const encoded = Buffer.from(trimmed, "utf8").toString("base64");
    const payload = await this.request(`find {id} ${this.ownPid} ${encoded}`, timeoutMs);
    return payload === null ? [] : decodeRects(payload);
  }

  dispose(): void {
    this.disposed = true;
    try {
      this.helper?.write("quit");
      this.helper?.kill();
    } catch {
      // already gone
    }
    this.helper = null;
    this.settleAll(null);
  }

  // ---- internals ----------------------------------------------------------

  private async request(template: string, timeoutMs: number): Promise<unknown | null> {
    if (!this.isAvailable) return null;
    const started = Date.now();
    if (!(await this.ensureReady(timeoutMs))) return null;
    const helper = this.helper;
    if (!helper) return null;

    const id = String(this.nextId++);
    const remaining = Math.max(50, timeoutMs - (Date.now() - started));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id); // a late answer is ignored
        resolve(null);
      }, remaining);
      this.waiting.set(id, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      try {
        helper.write(template.replace("{id}", id));
      } catch {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(null);
      }
    });
  }

  /** Resolves true once the helper has said READY; false if it cannot start or takes too long. */
  private ensureReady(timeoutMs = 4000): Promise<boolean> {
    if (!this.isAvailable) return Promise.resolve(false);
    if (this.ready) return this.withTimeout(this.ready, timeoutMs);

    this.ready = new Promise<boolean>((resolve) => {
      let helper: HelperProcess;
      try {
        helper = this.launch();
      } catch {
        this.restarts++;
        this.ready = null;
        resolve(false);
        return;
      }
      this.helper = helper;
      let isReady = false;
      helper.onLine((line) => {
        if (line === "READY") {
          isReady = true;
          resolve(true);
          return;
        }
        if (!line.startsWith("RESULT ")) return;
        try {
          const payload = JSON.parse(line.slice(7)) as { id?: unknown };
          const done = this.waiting.get(String(payload.id));
          if (done) {
            this.waiting.delete(String(payload.id));
            done(payload);
          }
        } catch {
          // a damaged line is ignored; the request times out
        }
      });
      helper.onExit(() => {
        if (this.helper === helper) {
          this.helper = null;
          this.ready = null; // the next request starts a fresh helper
          this.restarts++;
        }
        this.settleAll(null);
        if (!isReady) resolve(false);
      });
    });
    return this.withTimeout(this.ready, timeoutMs);
  }

  private withTimeout(promise: Promise<boolean>, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      void promise.then((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }

  private settleAll(payload: null): void {
    const pending = [...this.waiting.values()];
    this.waiting.clear();
    for (const resolve of pending) resolve(payload);
  }
}
