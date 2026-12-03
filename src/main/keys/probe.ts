import { describeVirtualKey } from "./virtualKeys";

/**
 * `npm run keyprobe`: prints every key Windows reports while you press keys, for
 * a few seconds. Use it to see what your laptop's Fn+Alt really sends: if Fn shows
 * up as its own key (or changes the Alt code) it can be added to ALTFUN_HOLD_KEYS;
 * if only "Alt" appears, Fn is handled by the keyboard firmware and Alt is all
 * Windows (and therefore AltFun) can see.
 */
export async function runKeyProbe(
  isDown: (virtualKey: number) => boolean,
  seconds: number,
  log: (line: string) => void,
): Promise<void> {
  log(`Key probe: for ${seconds} seconds, press and hold your keys (try Fn+Alt, Fn alone, Alt alone).`);
  log("Every key Windows reports is printed. Nothing is recorded or sent anywhere.\n");

  const previouslyDown = new Set<number>();
  const seen = new Set<string>();
  const endAt = Date.now() + seconds * 1000;

  while (Date.now() < endAt) {
    const nowDown = new Set<number>();
    for (let code = 0x01; code <= 0xfe; code++) if (isDown(code)) nowDown.add(code);

    for (const code of nowDown) {
      if (!previouslyDown.has(code)) {
        const name = describeVirtualKey(code);
        seen.add(name);
        log(`  DOWN  ${name}  (0x${code.toString(16).toUpperCase()})`);
      }
    }
    for (const code of previouslyDown) {
      if (!nowDown.has(code)) log(`  up    ${describeVirtualKey(code)}  (0x${code.toString(16).toUpperCase()})`);
    }
    previouslyDown.clear();
    nowDown.forEach((code) => previouslyDown.add(code));
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  log(`\nKeys Windows saw: ${seen.size ? [...seen].join(", ") : "(none - did you press anything?)"}`);
  if (!seen.has("Alt") && !seen.has("Left Alt") && !seen.has("Right Alt")) {
    log("Alt itself was not seen. Try again, or this keyboard routes Alt through firmware too.");
  } else if (seen.size <= 3) {
    log("Fn never appeared as a key of its own, which is normal: the laptop handles Fn internally, so hold Alt alone.");
  }
}
