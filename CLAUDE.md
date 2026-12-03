# AltFun: notes for Claude and contributors

AltFun is a Windows-only Electron + TypeScript AI buddy: it hears you (hold Alt), sees your screen, answers aloud, and points at things. It uses ONLY Google AI Studio (Gemini) and OpenRouter. The idea comes from the MIT-licensed Clicky (macOS); no code was copied (see `NOTICE`).

## Commands
- `npm run build` bundles with esbuild into `dist/` (typecheck is separate).
- `npm run typecheck`, `npm test` (vitest), `npm run check:secrets` must pass before every push; CI runs the same.
- `npm start` runs the app. `npm run doctor` checks tools, keys and the mic before anything else.
- Measurement harnesses (each writes only numbers to `docs/measurements/`): `pointtest`, `voicetest`, `displaytest`, `realapptest`. Flags use `--name=value` form.

## Layout
- `src/main/` Electron main process. It alone holds API keys. `keys/` keyboard + Win32 (koffi), `providers/` Gemini and OpenRouter adapters, `pointing/` zoom refine, `ask/` circle-to-ask, `doctor/`, `devtools/` (measurement code).
- `src/renderer/` sandboxed windows (panel, overlay, answer pop-up, hidden engine for mic and audio). `src/preload/` the `window.altfun` bridge. `src/shared/` types, IPC channel list, prompt, point tags.
- `tests/` has privacy and hardening tests that enforce the rules below. Read `tests/privacy.test.ts` before adding any `node:fs` use.

## Rules that must not be broken
1. Screenshots, audio and typed text live in memory only. Never write them to disk or logs. Full-resolution pixels are zeroed after use.
2. API keys never reach a renderer window, a log, or a settings file. The only stored copy is the encrypted key store (once it exists); the privacy tests say exactly which files may use `fs`.
3. Every IPC channel is in `src/shared/ipc.ts`; handlers check the sender window. Windows stay sandboxed with context isolation.
4. Never commit `.env`, `keys.bin`, or anything that `npm run check:secrets` flags. The repo is public.
5. Numbers in docs are measured; estimates are labelled as estimates. Say what was NOT verified.

## Workflow
Issue first (problem, acceptance, how it is measured), then branch `feat/<slug>` / `fix/<slug>` / `docs/<slug>` from an up-to-date `main`, small commits, a pull request with `Closes #N` and the measured result, CI green, review the diff, squash-merge, delete the branch. A bug found along the way gets its own issue, branch and PR. No force-push to `main`.

Commit messages: a subject line, then short **What / Why / Tried / Next**, so `git log` can resume the work in a new session.

## Handy facts
- Hold-to-talk uses `GetAsyncKeyState` polling (15 ms) through koffi; a pure `GestureDetector` turns it into hold, double-tap and cancel.
- Pointing: model returns `[BOX:ymin,xmin,ymax,xmax:label:screenN]` (0 to 1000); a zoomed second pass refines small targets; failure falls back to the coarse answer.
- Docs: `docs/BUILD_JOURNAL.md` (decisions, bug log), `docs/interview/` (interview guide), `docs/measurements/` (raw results).
