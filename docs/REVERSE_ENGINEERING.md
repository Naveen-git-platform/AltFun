# Reverse-engineering notes: farzaa/clicky → AltFun

Target: [`farzaa/clicky`](https://github.com/farzaa/clicky) at commit `e71105c` (MIT, macOS/Swift).
Goal: understand how it works well enough to build a new, independent implementation for Windows.

## Method

The companion repo [`Naveen-git-platform/reverse`](https://github.com/Naveen-git-platform/reverse) is a copy of
**REA (Reverse Engineer Anything)**, an MCP server for analysing *shipped binaries*. I read its `AGENTS.md` and
`.agents/skills/reverse-engineer-anything/SKILL.md` and took two things from it:

1. **Tool choice.** REA's own skill says to skip REA for "ordinary analysis of a complete source repository". Clicky
   ships full Swift source, so the right instrument is reading the source, not decompilation. I did **not** install or
   run REA. (Also worth knowing: that repo is a re-upload, and REA's README warns that look-alike repos are not
   official; the upstream is `morluto/rea`.)
2. **Evidence discipline.** Every claim below is tagged:
   - **Observed** - read directly in source (file and line given).
   - **Inferred** - my reasoning about *why*; plausible, not proven.
   - **Unknown** - not established. Nothing was run: Clicky is macOS-only and I'm on Windows, so there are **no
     runtime observations** in this document, only source reading.

## What Clicky is

A menu-bar-only app (`LSUIElement=true`, `Info.plist`) with no main window. The user holds Ctrl+Option and speaks; the
app transcribes, screenshots every display, asks Claude, speaks the answer, and can fly a blue triangle to a UI element
the answer refers to.

## The pipeline (Observed)

`CompanionManager.swift:586-726`, `sendTranscriptToClaudeWithScreenshot`:

```
hotkey down ─► mic ─► AssemblyAI websocket ─┐
hotkey up   ─► ForceEndpoint ─► final text ─┤
                                            ▼
        capture ALL displays (JPEG) ─► Claude (SSE) ─► reply text
                                            │
                       strip trailing [POINT:…] tag
                         │                         │
                 map coords → overlay        ElevenLabs TTS ─► speaker
                 (cursor flies there)        (spinner until audio starts)
```

State machine: `idle → listening → processing → responding → idle`. A new push-to-talk cancels the in-flight task
(`currentResponseTask?.cancel()`, TTS stopped) at `:587-588`.

## Findings

### 1. Pointing is a text protocol, not a tool call (Observed)
- The system prompt (`CompanionManager.swift:544-577`) tells the model to end its reply with `[POINT:x,y:label]`,
  optionally `:screenN`, or `[POINT:none]`.
- The tag is found with one regex anchored to end of string (`:786`):
  `\[POINT:(?:none|(\d+)\s*,\s*(\d+)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]\s*$`
- The tag is removed before TTS (`:796`) and before the reply is stored in history (`:686-689`).
- **Inferred:** a text tag, rather than structured output, keeps streaming simple and lets the same text be spoken
  verbatim once the tag is stripped.

### 2. The coordinate space is whatever the screenshot labels say (Observed)
- Each image is followed by a text block `"<label> (image dimensions: WxH pixels)"` (`:603-606`), and the prompt says to use
  those dimensions as the coordinate space (`:566`). The app then scales screenshot pixels → display points itself
  (`:660-674`), clamping first.
- Multi-monitor: the cursor's display is sorted first and labelled "primary focus"; others "secondary screen"
  (`CompanionScreenCaptureUtility.swift:61-111`). The model's `screenN` is a 1-based index into that same ordering
  (`CompanionManager.swift:640-646`).
- macOS specific: AppKit has a bottom-left origin, so the app flips Y (`:668`). **Windows has no flip.**

### 3. Screenshots (Observed)
- Longest edge forced to **1280 px**, aspect preserved, JPEG quality **0.8** (`CompanionScreenCaptureUtility.swift:84-100`).
- Its own windows are excluded from capture (`:42-45, :81`), so the model never sees the buddy.
- **Inferred:** 1280 balances token cost/latency against enough resolution to localise UI.

### 4. Chat request (Observed)
`ClaudeAPI.swift:101-148`: `max_tokens` 1024, `stream: true`, system prompt, then prior turns as **plain strings**
and only the current turn carries images. History is capped at the last **10** exchanges (`CompanionManager.swift:692`).
Default model `claude-sonnet-4-6` (`ClaudeAPI.swift:17`). SSE parsing keeps only `content_block_delta` / `text_delta`
(`:198-203`).
- **Inferred:** images only on the current turn is a cost control: re-sending old screenshots would multiply payload.

### 5. The Cloudflare Worker exists to hide keys (Observed)
`worker/src/index.ts`: three `POST` routes - `/chat` (→ Anthropic, streamed body passed through), `/tts` (→ ElevenLabs,
voice id from env), `/transcribe-token` (→ AssemblyAI short-lived token, 480 s). The app embeds only the Worker URL.
The Worker does **no authentication or rate limiting** of callers (nothing in the file).
- **Inferred:** anyone who learns a deployed Worker URL can spend that owner's API credits. AltFun therefore keeps keys in
  the Electron main process by default and treats a proxy as optional.

### 6. Speech in (Observed)
`AssemblyAIStreamingTranscriptionProvider.swift`: websocket `wss://streaming.assemblyai.com/v3/ws` with
`sample_rate=16000&encoding=pcm_s16le&format_turns=true&speech_model=u3-rt-pro&token=<temp>` (`:439-470`).
On key-up it sends `{"type":"ForceEndpoint"}` (`:205`), then waits for an end-of-turn or formatted `Turn` message
(`:282-306`) with a deadline; `{"type":"Terminate"}` closes. Turns are keyed by `turn_order`; a formatted copy is never
overwritten by an unformatted one (`:328+`). One long-lived `URLSession` is shared because per-session ones caused
"Socket is not connected" (`AGENTS.md`).

### 7. Speech out (Observed)
`ElevenLabsTTSClient.swift:36-46`: model `eleven_flash_v2_5`, stability 0.5, similarity_boost 0.75, MP3 played via
`AVAudioPlayer`. On any failure it speaks a hard-coded "out of credits" line with the system voice (`CompanionManager.swift:761`).

### 8. The overlay (Observed)
Full-screen transparent non-activating panel per display. Flight = quadratic bezier; duration
`clamp(distance/800, 0.6, 1.4)` s; control point = midpoint lifted `min(distance*0.2, 80)` px; triangle rotated along
the tangent, scaled up to 1.3x at mid-flight (`OverlayWindow.swift:495-562`). On arrival a bubble types text at 30-60 ms/char,
holds 3 s, fades 0.5 s, flies back; moving the cursor during the return cancels it (`:565-646`).

### 9. Push-to-talk detection (Observed)
A **listen-only** `CGEvent` tap, chosen over AppKit global monitors because modifier-only combos (Ctrl+Option) are
detected more reliably (`GlobalPushToTalkShortcutMonitor.swift`, `AGENTS.md`). Needs Accessibility permission.

### 10. Things in the repo that are not on the main path (Observed)
- `ElementLocationDetector.swift` (Claude Computer Use for more accurate coordinates) is **never referenced** by any
  other file: dead code. **Inferred:** an unfinished/abandoned attempt at better pointing accuracy; the shipped path
  relies on plain vision coordinates.
- Onboarding video, PostHog analytics, Sparkle updater, OpenAI/Apple-Speech provider fallbacks: peripheral.

## Unknowns

- **Pointing accuracy.** No measurements exist in the repo; whether plain-vision coordinates are reliable across UIs is
  unknown, and AltFun inherits that risk. (`ElementLocationDetector`'s comments suggest the author found plain vision
  less accurate than Computer Use.)
- Behaviour of the closed-source HeyClicky app that superseded this repo.
- Real latency/cost numbers: not measured.

## Clicky → AltFun mapping

| Clicky (Swift/macOS) | AltFun (Electron/TypeScript/Windows) | Notes |
|---|---|---|
| `[POINT]` prompt contract + regex | `src/shared/prompt.ts`, `pointTag.ts` | Prompt re-written for Windows; same tag grammar. |
| `CompanionManager` state machine | `src/main/companion.ts` | Same states, same history cap, same abort-on-new-input; now depends on provider *interfaces*. |
| ScreenCaptureKit, exclude own windows | `desktopCapturer` + `setContentProtection(true)` | `WDA_EXCLUDEFROMCAPTURE`, Windows 10 2004+; `doctor` proves it with a control-group test. |
| Y-flip, points → AppKit | `screenshotPointToDisplayLocal` | No flip; same clamp + scale. |
| Claude via Cloudflare Worker (SSE) | `providers/gemini/chat.ts` **or** `providers/openrouter/chat.ts` | Only Gemini and OpenRouter are available to this project. Keys stay in the main process, so the Worker (whose only job was hiding keys) is dropped. |
| AssemblyAI streaming websocket | record → WAV → `providers/gemini/transcribe.ts` | Simpler (one vendor, no websocket/token); costs ~1 s latency. |
| ElevenLabs / `AVAudioPlayer` | `providers/gemini/speech.ts` + engine `<audio>` | Windows voice on any failure. |
| `NSPanel` overlay + SwiftUI | one `BrowserWindow` per display, DOM/CSS | Cursor is polled in main (overlay is click-through). |
| `CGEvent` tap, hold-to-talk | `globalShortcut`, **toggle** | Electron reports key-down only. |

### Deliberate deviations
- **Toggle, not hold, push-to-talk.** Electron's `globalShortcut` has no key-up; real hold-to-talk needs a native hook (e.g. `uiohook-napi`).
- **Default hotkey is `Ctrl+Alt+W`**, not Ctrl+Alt+Space - that combo failed to register on my machine (some other app already holds it; I did not identify which).
- **Not ported:** onboarding video, analytics, auto-update, OpenAI/Apple-Speech providers, `ElementLocationDetector` (dead code upstream).
