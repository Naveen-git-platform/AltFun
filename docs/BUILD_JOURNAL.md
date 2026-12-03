# AltFun build journal

This is the raw record of how AltFun was built: what we did, why, how, what happened, and every bug and its fix.
It is the source material for the interview PDF. We follow gstack's sprint
(**Think → Plan → Build → Review → Test → Ship → Reflect**) as a *process*; gstack itself is not installed.

Ground rules set by the user: no git push / branches / PRs; only Google AI Studio (Gemini) and OpenRouter keys are
available; the tools must be proven to work **before** any API key is supplied.

---

## Phase 0 - Prehistory (earlier turns, same session)

| Step | What | How | Result |
|---|---|---|---|
| 0.1 | Clone the two reference repos | `git clone --depth 1` into a scratch dir | `farzaa/clicky` (macOS app, MIT) and `Naveen-git-platform/reverse` (a copy of REA, a binary reverse-engineering MCP) |
| 0.2 | Choose the method | REA's own skill says: for a complete source repository, use normal tools, not REA | Read clicky's source directly; borrowed REA's *evidence discipline* (observed / inferred / unknown) instead of its tooling |
| 0.3 | Read clicky end to end | Worker, `CompanionManager`, capture, `ClaudeAPI`, AssemblyAI, ElevenLabs, overlay | Findings in `REVERSE_ENGINEERING.md`: pointing is a text protocol, coordinate space is declared by image labels, keys hide behind a proxy |
| 0.4 | Build "Wisp", a Windows port | Electron + TypeScript, esbuild, vitest | 30 unit tests, typecheck clean |
| 0.5 | Smoke test on a real desktop | `electron . --selftest` | Found and fixed **bug A** (see bug log) |

## Phase 1 - THINK (gstack `/office-hours` style)

**Who is it for, and what's the pain?** Someone learning or using unfamiliar software who today alt-tabs to a chatbot,
describes their screen in words, and then hunts for the button the chatbot named. The pain is the *translation gap*
between "what the AI knows" and "where it is on my screen".

**Narrowest wedge.** Not "an AI assistant". One loop: *see my screen → answer → point at the thing*. If pointing works,
everything else is optional.

**Premises we challenged**
1. *"We need the best model."* We don't: we have only two providers, so the product must be **provider-agnostic**, and
   quality is a config choice (Gemini for everything, or OpenRouter for chat).
2. *"Voice needs streaming speech-to-text."* Not necessarily. Record-then-transcribe is simpler, uses one provider,
   and costs ~1 s of extra latency. We accept that.
3. *"A proxy server is needed to protect keys."* For a single-user desktop app, keys can live only in the main process;
   renderers never see them. A proxy only matters when distributing the app.
4. *"If unit tests pass, it works."* False for a desktop app: capture, overlays, mic and hotkeys only exist on a real
   desktop. So we add a **preflight doctor** that exercises them (and works before any key exists).

**Constraint that shaped the design:** the user has no Anthropic/AssemblyAI/ElevenLabs keys.

## Phase 2 - PLAN (gstack `/plan-eng-review` style)

### Data flow
```
hotkey ─► [engine window] record mic (16 kHz PCM) ─► WAV
              │
              ▼ (bytes over IPC)
        [main] TranscriptionProvider (Gemini) ─► text
              │
        capture all displays ─► JPEG(s) ─┐
              ▼                          │
        ChatProvider (Gemini | OpenRouter) streams reply text
              │
        parse trailing [POINT:x,y:label:screenN]
          ├──► map screenshot px → display coords ─► [overlay] fly + label
          └──► SpeechProvider (Gemini TTS) ─► WAV ─► [engine] plays it
                 (TTS fails? the engine uses the Windows voice)
```

### State machine
`idle → listening → processing → responding → idle`. Any new input aborts the in-flight request (AbortController),
stops speech, and cancels recording ("the user talking over the buddy always wins").

### Failure modes we designed for
| Failure | Handling |
|---|---|
| No key / wrong key | Provider throws a typed configuration error; panel shows it; doctor reports it before use |
| Provider returns an HTTP error / mid-stream error event | Surfaced to the panel, state returns to idle |
| TTS fails | Fall back to the Windows system voice (a reply in a worse voice beats silence) |
| Model emits no tag / malformed tag | Treated as "don't point"; text is still spoken |
| Model gives out-of-range coordinates | Clamped to the screenshot before scaling |
| User speaks again mid-answer | Abort request + stop audio + new request |
| Silent / empty recording | No request sent |
| Overlay page not loaded yet | State is replayed on load (bug A) |

### Test matrix
| Layer | How | Proves | Does **not** prove |
|---|---|---|---|
| Pure logic (tag parser, geometry, WAV) | unit tests | correctness of our math/parsing | anything about live services |
| Provider adapters | contract tests against local fake servers shaped like the docs | our requests/streams match the *documented* shape | the live service really behaves that way |
| Desktop reality | `selftest` (capture, overlay, flight) + `doctor` | the OS-level tools work on this PC | accuracy of the model's coordinates |
| Live APIs | `doctor --live [--spend]` (needs keys) | model IDs and API style are accepted | - (this is the only live proof) |

### Security notes
Keys only in the main process; renderers get no secrets. `contextIsolation` + `sandbox` on every window; the preload
exposes only an allow-listed set of IPC channels; each page has a strict CSP; our windows are excluded from screen
capture so the model never sees the buddy.

## Phase 3 - BUILD
*(entries are appended below as each slice is built)*


### Slice 0 - Baseline
**What:** moved the working Wisp code into `AultFun` as **AltFun**. **How:** `tar` copy excluding `node_modules`, `dist`, `.git`
(the user asked for no git), rename in `package.json`, `npm install`. **Result:** 46 packages installed; the original 30 tests,
typecheck, build and selftest were green before any change (the control group for everything that follows).

### Slice 1 - Provider interfaces (+ record-then-transcribe flow)
**Why:** the user has only Gemini and OpenRouter. The app talked directly to Anthropic/AssemblyAI/ElevenLabs, so the first job is a
seam: `Companion` must depend on *roles* (chat, transcription, speech), not vendors.

**What changed**
- `providers/types.ts`: `ChatProvider`, `TranscriptionProvider`, `SpeechProvider`, typed errors (`ProviderConfigurationError` = can't run; `ProviderRequestError` = provider said no).
- `providers/registry.ts`: the *only* file that knows which adapter fills each role (stand-ins that fail loudly until adapters exist).
- `providerConfig.ts` (pure): precedence = panel choice > environment > default; keys come from the environment **only** and are never written to disk; invalid enum values fall back to defaults.
- `companion.ts`: now takes injected dependencies (providers, overlay port, engine port, screen capture function, settings saver) so it can be tested with fakes and no desktop.
- `shared/recording.ts` + `renderer/engine.ts`: speech-to-text changed from a live websocket to **record → WAV → send to main → transcribe**. Silence/too-short/over-cap handling is in a pure `RecordingBuffer`.
- Deleted: Anthropic client, AssemblyAI token/websocket code, ElevenLabs client, proxy mode, `transcriptAssembler` (and their tests - they tested code that no longer exists; the SSE reader tests were ported, not dropped).

**Decision - why I pulled the recording rewrite forward from "slice 4":** the old listening flow needed an AssemblyAI token; leaving it would have
meant a half-working app between slices. Doing the engine rewrite now keeps every slice runnable. (The plan said slice 4; reality said now.)

**Decision - engine window has no network:** its CSP is now `default-src 'none'` (it only records/plays and talks to main). Keys never cross into it.

**Tests added (31 new, 61 total):** WAV header + little-endian bytes + empty file; silence/short/loud-among-silence/length-cap; SSE reader (split mid-word, CRLF, comments, multibyte char split across chunks, no trailing newline, `[DONE]`); config precedence/aliases/blank/invalid/never-reads-keys-from-persisted; dotenv parser;
Companion with fake providers (system prompt + labelled dimensions, tag stripping, point mapping, `:screenN` + clamping, no point for `none`, fallback voice, history cap of 10, error → idle, **stale reply from an aborted request is never spoken or pointed**, voice flow, silent clip sends nothing, empty transcript sends nothing, stray recording ignored, STT failure, engine error).

**Bug found by the tests (bug B):** `Companion` handed its *live* `history` array to the provider. Later turns mutate that array, so a provider (or a slow aborted request) could see history change under it. Three tests failed. **Fix:** pass a snapshot (`[...this.history]`). Real hardening, not just a test artefact.

**Result:** typecheck clean, 61/61 tests, build clean, selftest green (capture 1280x720, overlay flight lands exactly on target).

### Slice 2 - Gemini chat adapter (`providers/gemini/chat.ts`)
**What:** vision chat that streams text. Two wire formats behind one class, chosen by `GEMINI_API_STYLE`:
the new **Interactions API** (`POST /v1beta/interactions`, `system_instruction`, `input` items, `step.delta` SSE events) and the older **generateContent** style
(`:streamGenerateContent?alt=sse`, `systemInstruction`, role-tagged `contents`).
**Why two:** the only source for the new API was documentation read second-hand by a subagent; I could not confirm which style the user's key accepts. A config switch costs ~40 lines; guessing wrong would cost a confusing 404 later.
**Decisions**
- **The key goes in the `x-goog-api-key` header, never the URL**, so it can't leak via logs, error text or proxies (a test asserts the URL has no key and that error messages don't contain it).
- **History is folded into one text block for the Interactions style** because the docs show no role-tagged history I could rely on; generateContent uses proper `user`/`model` turns.
- **Only `delta.type === "text"` is accumulated** - thought summaries, status and usage events are ignored; a `completed` event with a non-completed status is an error.
- Safety blocks (`blockReason`, `finishReason: SAFETY`) become errors instead of a silently empty answer; `MAX_TOKENS` *with* text is not an error.
- `providers/httpErrors.ts` maps 400/401/403/402/404/429/5xx to a one-line hint ("check GEMINI_API_KEY", "model ID or API style isn't available to this key").
**Unverified at the time:** whether the Interactions API wants `stream:true` in the body or `?alt=sse` (docs showed both); we send the body flag. Resolved live in Phase 8: the body flag works.

### Slice 3 - OpenRouter chat + catalog (`providers/openrouter/`)
**What:** OpenAI-compatible streaming chat with Bearer auth; images as `image_url` data URLs (content parts allowed for the user role only, so the system prompt stays a plain string).
**Public catalog:** `GET /models?input_modalities=image` needs **no key**, so we can list vision-capable models before the user has any account. `parseVisionModels` filters on `architecture.input_modalities`, sorts free first then by name.
**Decisions**
- **No default OpenRouter model.** The catalog changes constantly; a stale default fails confusingly. The provider reports "choose a vision model" and the doctor/panel list real options.
- `:free` suffix marks free models, but price `-1` (router sentinel) must **not** be read as free - tested.
- Ignore `: OPENROUTER PROCESSING` keep-alive comment lines (the shared SSE reader drops them) and the usage-only chunk before `[DONE]`; mid-stream `error` chunks and `finish_reason: "error"` raise errors.

### Slice 4 - Gemini speech-to-text (`providers/gemini/transcribe.ts`)
**What:** the WAV from the engine is base64-inlined with an audio part and a "transcribe exactly, output nothing if no speech" prompt. Both API styles. 14 MB pre-upload guard (inline limit is 20 MB total and base64 adds a third).
**Why record-then-transcribe instead of streaming:** one provider, simpler, ~1 s extra latency, no websocket/token machinery in the renderer. A deliberate trade.
**Bug found by a test (bug C):** `cleanTranscript` exists because models sometimes answer "[silence]" instead of nothing, and that must not be sent to the chat model as a question. My first regex treated *any* sentence beginning with "silence" as no-speech, so "silence is golden, why is that" became an empty transcript. **Fix:** two anchored patterns - a bracketed note that mentions a non-speech word, or those words as the *entire* reply. The test that caught it was written specifically to try to break the cleaner.

### Slice 5 - Gemini text-to-speech (`providers/gemini/speech.ts`, `audio.ts`)
**What:** TTS request per docs (`response_format: audio`, `speech_config: voice`), returns **WAV**, which a browser `<audio>` plays natively. If the service returns raw PCM16 (older style/streaming), `ensurePlayableWav` wraps it in a header at the sample rate parsed from the mime type (default 24 kHz), using `DataView` so it's endian- and alignment-safe.
**Failure policy:** TTS errors never break a reply. `synthesize` returns `null` (logging a short, secret-free reason) and the engine speaks with the Windows voice - *a reply in a worse voice beats silence*. An abort, however, is re-thrown so cancellation isn't mistaken for failure (tested).
**Registry decision:** chat is switchable; STT and TTS are Gemini-only (OpenRouter offers nothing we rely on, and one vendor for the whole voice loop means one key). Consequence to document: with OpenRouter chat and no Gemini key, voice input is unavailable but typing works.

**Tests (slices 2-5): 58 new, 119 total** (fake local HTTP servers shaped like the docs; they prove *our code matches the documented shape*, not that the live service behaves that way).
Covered: request bodies for both styles; key-in-header; chunked/split SSE; thought/usage events ignored; in-stream errors; safety blocks; HTTP 401/402/403/404/429/5xx with hints; key never in errors or logs; abort doesn't hang; missing key/model; vision filtering and sorting; the router's `-1` price; no-auth catalog fetch; WAV pass-through and PCM wrapping; base64 round trip; silence phrases vs real sentences; oversized clip refused before upload.
**Test mistakes (not code bugs), reported honestly:** two of my own expectations were wrong (counting `image_url` twice because the substring appears in `"type":"image_url"` *and* the key; and expecting the wrong alphabetical order, "Auto Router" < "B Paid"). I fixed the tests, not the code, and re-derived each expectation first.

### Slice 6 - Preflight doctor (`npm run doctor`) - "do the tools work BEFORE any key?"
**Why:** a desktop app can pass every unit test and still not work, because capture, overlays, the microphone, audio output and hotkeys only exist on a real desktop. The user also wanted proof the tools work *before* spending effort on API keys. So the doctor splits checks by what they need:

| Group | Needs a key? | Checks |
|---|---|---|
| config | no | which keys are set (warn, not fail, when absent - expected before setup), selected provider/model |
| network | no | DNS+TLS reach to `generativelanguage.googleapis.com` and `openrouter.ai` (any HTTP reply counts); **OpenRouter's public catalog** (a real functional test of the OpenRouter integration with no key) |
| desktop | no | screen capture; **our windows hidden from capture** (control-group test); overlay per display; hotkey registrable; mic access; **real recording worklet** runs; audio plays without a click; Windows voice installed and speaking |
| live (`--live`) | yes, read-only | Gemini `GET /v1beta/models` (key valid + which of our model IDs exist); OpenRouter `GET /key`; chosen OpenRouter model accepts images |
| spend (`--live --spend`) | yes, a few tokens | one real streamed chat call with a tiny image; **TTS -> STT round trip** (speak "testing one two three", transcribe it back) |

**Design decisions**
- Framework (`doctor/framework.ts`) is Electron-free so its behaviour is unit tested: a thrown error becomes a FAIL and the run continues; a hang becomes a FAIL after a timeout; warnings don't change the exit code, failures do; secrets are redacted from every line.
- **The capture-exclusion test has a control group.** It shows a magenta square with capture-exclusion ON (must not be in the screenshot), then OFF (must be). Without the control, "didn't see it" could just mean the test is broken.
- The same checks power the panel's **Run checks** button (the subset safe inside the running app).

**What the real run on this PC showed (no API keys): 11 passed, 3 warnings (the three missing keys), 0 failed.**
Live facts learned for free: Google's API host is reachable (HTTP 404 at the root, which still proves routing/TLS); OpenRouter is reachable and its **public catalog returned 335 vision-capable models, 8 free** - so our catalog parser was validated against the *real* service, not just a fake. Mic: 3 input devices, 7 frames of 1,600 samples (the real worklet works under the real CSP); 8 Windows voices.

**Bug D - a check that could not fail (found by a negative control).** I suspected spoken replies might break because Chromium blocks audio with no user click, so I wrote a playback check. To prove the check *could* detect that problem, I forced the engine window to `autoplayPolicy: "user-gesture-required"` and re-ran: **it still passed.** Cause: I had called `executeJavaScript(script, true)`, whose second argument *simulates a user gesture*, so the page was always allowed to play. **Fix:** pass `false`. Re-run: negative control now **FAILS** with `NotAllowedError: play() can only be initiated by a user gesture`; normal config **PASSES**. Lesson for the interview: *a check you've never seen fail is not evidence.*
**Corrected hypothesis (reported, not hidden):** with the check fixed, removing my explicit `autoplayPolicy` setting changes nothing because **Electron already defaults to allowing autoplay**. So the setting is not a bug fix; it stays only as an explicit, doctor-verified statement of intent, and the code comment was corrected to say so.

**Tests added (20; 139 total):** pass/warn/fail/skip bookkeeping and ordering; crash -> FAIL and continue; hang -> timeout FAIL; exit code rules; report format (fix shown only for warn/fail); redaction (and ignoring very short strings); CLI flag parsing; reachability on any HTTP status vs nothing listening; catalog pass/empty/invalid; missing keys are warnings and values never printed; Gemini key refused / models listed / a model missing from the list; OpenRouter 401 / valid (label deliberately never printed because it is derived from the key) / model must be vision-capable; `--spend` chat success vs empty stream; voice round trip pass/fail/mismatch; provider exception -> FAIL.

### Slice 7 - Provider settings in the panel
**What:** a chat-provider dropdown (Gemini / OpenRouter) and, for OpenRouter, a model dropdown filled from the public catalog (Free group first). Choices persist; **API keys never do** (tested).
**Security decision:** anything arriving from a window over IPC is untrusted, so main validates it: provider must be a known id; model must look like `vendor/name[:variant]` and be <= 200 chars. Unknown input is ignored.
**Runtime swap:** `Companion.setChatProvider` replaces only the chat backend; a request already in flight finishes on the old one.
**Self-test extended:** it now drives the *real* panel page - switches to OpenRouter (main fetches the live public catalog), reads the dropdown back from the DOM (**Free: 8, Paid: 327**), presses "Run checks" and reads the rows - and takes a screenshot. It runs against a temporary settings folder so it can never change the user's real settings.
**Small correction made after seeing the output:** "OpenRouter chosen model supports images" showed FAIL when no model was chosen yet. Setup not being finished is a to-do (WARN), not a broken tool (FAIL), so it is now a warning; a *chosen* non-vision model is still a FAIL.

## Phase 4 - REVIEW (gstack `/review` style: an independent reader, not the author)

**How:** after the slices passed their own tests, I handed the code (not my conclusions) to a separate read-only reviewer agent and asked for bugs that tests tend to miss: races and cancellation ordering, IPC trust boundaries, secret leakage, resource leaks, stuck states, multi-monitor math, swallowed errors, and **tests that could not fail**. It returned 15 findings, ranked. I did not take them on trust: for each I re-read the code and reasoned through the failing scenario before fixing.

| # | Severity | Finding (verified) | Fix | Proof |
|---|---|---|---|---|
| 1 | high | **Microphone stays on** if stop/cancel arrives while `getUserMedia` is still pending (resources were stored only after the awaits) | store each resource the instant it exists; re-check "cancelled?" after every await | code-reviewed; the pending-start race needs a real mic to trigger, so it is not unit tested |
| 2 | med-high | **Buddy pinned forever** if the display layout changes while it is pointing (the window that would report "finished" no longer exists) | reset pinned state on rebuild; debounce the rebuild (Windows fires display events in bursts) | selftest |
| 3 | medium | **A late clip from an abandoned recording** could hijack a question the user typed meanwhile, or cancel a newer recording | each recording has a **session id**; only the clip of the session we still wait for is accepted | 5 new tests; **negative control: with the check removed, 5 of them fail** |
| 4 | medium | **A tag-only or empty reply** put an empty assistant turn into history, replayed for 10 turns (many providers reject empty parts) | skip empty turns; an empty model reply is now an error the user sees | 2 new tests |
| 5 | med-low | **Fallback voice could speak twice**, and a stale "speech ended" event could finish the *current* reply early | fallback runs once; each utterance only reports its own events | code-reviewed (needs a real speech engine to exercise) |
| 6 | med-low | Pointing on two displays in quick succession left a stale flight and let the buddy be hidden mid-flight | point commands are numbered; only the newest "finished" counts; the older overlay is told to cancel | selftest (single display only); the multi-display path is reasoned, not run |
| 7 | low-med | `start()` errors were swallowed (invisible process holding the single-instance lock); a bad hotkey **throws**; a taken hotkey was only logged | catch and exit; try/catch the register; show the problem in the panel | code; the doctor's hotkey check |
| 8 | low-med | For voice, the screenshot was taken **after** transcription, so it could show a different screen than the one being discussed | capture when the user presses stop, in parallel with transcription | 1 new test + negative control |
| 9 | low-med | TTS audio that wasn't WAV was always treated as raw PCM (an mp3 would play as static, with no fallback) | wrap only real raw PCM; pass other containers through with their own mime type | 2 new tests |
| 10 | low | After dropping an unmatched display, labels said "screen 2 of 3" but the images were at index 0 and 1, so `:screen2` could point at the wrong monitor | match displays to sources first, then number | code-reviewed (needs a mismatch on real hardware) |
| 11 | low | A pending fade-out timer ignored a later "always show" toggle | clear it | 2 new tests (fake timers) |
| 12 | low | No network timeouts; SSE body not cancelled on early exit | per-call deadlines (chat 120 s, STT/TTS 45 s) combined with the caller's abort; cancel the reader | 4 new tests incl. a stalled server |
| 13 | low | Silent paths gave no feedback; a **malformed point tag was read aloud** by TTS | notices for a silent clip or empty transcript; any `[POINT:...]` fragment is stripped from speech even when it is not valid enough to point at | 4 new tests |
| 14 | low | IPC hardening: panel-only actions weren't sender-checked; no length cap; recording payload unvalidated; settings write could throw; errors shown without redaction | accept panel actions only from the panel window; cap question at 4,000 chars; validate the clip payload; best-effort settings write; redact panel errors | validator tests; the selftest drives the real panel through the sender check |
| 15 | - | **Vacuous tests:** the "key never leaks" tests used servers that never echo the key, so they could not fail; abort tests accepted *any* rejection; an "interrupts speech" test never started speech; the voice round-trip regex matched "one" inside "someone" | **Redaction is now real** (a server that echoes the key gets it scrubbed) and the tests make the server echo it; abort tests require `AbortError`; the speech test starts speech first; whole-word match, 2 words minimum | **negative control: with redaction removed, the echo test fails** |

**Deliberately not done (reported, not hidden):** an acknowledgement/watchdog for IPC to the hidden engine window (a lost "stop" or "speak" message could leave the app in "processing" until the next input; the user can always interrupt by pressing the hotkey or typing). Cost and complexity outweighed a rare failure; it is listed as a next step. A truncated stream returning partial text as success is also left as is.

## Phase 5 - TEST (what ran, and what each result means)

| Gate | Result | Meaning |
|---|---|---|
| `tsc --noEmit` | clean | types consistent across main, preload, renderers, tests |
| `vitest run` | **172 / 172** | logic, state machine, adapters (vs fake servers), doctor framework |
| negative controls | the new race, redaction and capture tests **fail when the fix is removed** | the tests can detect their bug |
| `npm run build` | clean | all bundles build |
| `npm run selftest` | pass | real desktop: capture 1280x720, overlay flight lands exactly on target, the panel driven through real IPC against OpenRouter's live public catalog (8 free / 327 paid) |
| `npm run doctor` (no keys) | 11 passed, 3 warnings (missing keys), 0 failed | the tools work on this PC |
| `doctor --live --spend` | run later with real keys: see Phase 8 | the live proof |

## Phase 6 - SHIP (without push or PR, as instructed)

Nothing is pushed, no branches or PRs were created, and no git history exists. "Shipping" here means: the evidence above; docs audited against behaviour (README, `.env.example`, REVERSE_ENGINEERING, this journal); one-command checks for the user (`npm run doctor`, then `npm run doctor -- --live --spend` after adding keys); and this PDF. Because there is no git, the journal is the only record of change between slices.

## Phase 7 - REFLECT (gstack `/retro` style)

**What went well:** small slices each ended green; ports and fakes made the state machine testable without a desktop; the doctor found real facts for free (OpenRouter's catalog parsed against the live service); an independent reviewer found races my own tests never would; negative controls exposed checks that could not fail.

**What went wrong, honestly:**
- Bug D: I shipped a check that was *incapable of failing* until a negative control showed it; and my explanation of why it mattered (an autoplay bug) turned out to be wrong, because Electron already allows autoplay.
- Several shell and escaping slips while editing (heredocs with quotes failing; a regex whose backslashes were silently eaten by a JavaScript template string, caught only because the new tests failed).
- Two tests of mine had wrong expectations, and a set of "no key leak" tests could not fail; the review caught the latter.
- The reviewer found real concurrency bugs (stale clip, mic leak) that unit tests did not cover: tests prove what you thought of; review finds what you didn't.

**Still unverified (at the time of the review; the API calls were verified live afterwards, see Phase 8):** real speech through the mic; multi-monitor and mixed-DPI hardware; pointing accuracy on real UIs; the microphone-start race and the speech-engine fallback paths are reviewed but not exercised automatically.

**Next:** add a key and run `doctor --live --spend`; measure pointing accuracy (and try normalized 0-1000 coordinates for Gemini); an IPC watchdog for the engine window; real hold-to-talk.

## Appendix - Bug log

| ID | Where found | Bug | Found by | Fix |
|---|---|---|---|---|
| A | earlier turn, selftest | Overlay page dropped messages sent before it finished loading, so the buddy never appeared | real-desktop selftest (DOM inspection showed the point command never arrived) | replay current state on load; queue point commands until ready |
| B | slice 1 | Companion handed its live history array to providers | 3 failing tests | pass a snapshot |
| C | slice 4 | Silence-phrase cleaner treated "silence is golden..." as no speech | a test written to break it | two anchored patterns |
| D | slice 6 | Playback check could never fail (`executeJavaScript(..., true)` simulates a click) | negative control | pass `false`; the control now fails, normal passes |
| E | review 3 | Stale recording clip hijacked newer requests or cancelled a newer recording | independent review | session ids |
| F | review 1 | Microphone left open if cancelled during start-up | independent review | re-check after each await |
| G | review 13 | Malformed point tag was read aloud | independent review | strip stray tags from speech |
| H | review 15 | "Key never leaks" tests could not fail (and the code did not actually scrub an echoed key) | independent review | real redaction + an echoing test server |
| J | live run (Phase 8) | Voice round-trip check only recognised spelled-out numbers; the real transcriber wrote "Testing 1 2 3." | the first live run with real keys | accept digits 1/2/3 as the probe numbers; test added |
| M | Phase 11, multi-monitor tests | A display whose capture was missing was paired with ANOTHER display's screenshot (position fallback applied to sources that had ids) | a test describing a missing capture | fallback only for empty ids; negative control confirms |
| N | Phase 11, real-app dry run | Real apps would have sent personal content (Notepad's open tabs, Settings' account name, the Windows user name in path bars) | a local-only dry run that prints every control name | different default apps, sample files under C:\Users\Public, Explorer opt-in |
| O | Phase 11 | `--offset 60` (space instead of =) was silently ignored, so a "short control run" became a full run that burned API quota | the run taking far too long | killed it; documented the `--flag=value` form |
| P | Phase 11, voice test | Hands-free was ended with a single tap, but it is a double-tap toggle by design; the test reported a failure that was the test's | reading the gesture code against the log | test uses a double-tap |
| Q | Phase 11, voice test | push-to-talk recorded nothing for the first 1.1-2.6 s after the key press (median about 1.5 s); words spoken then were lost | the spoken test, then a no-speech timing run | **fixed in Phase 12A (issue #3):** the audio system went cold between questions; keep the audio context alive and open the microphone while the hold is still being confirmed. Median now 0.62 s |
| R | Phase 11c, doctor | The doctor's recording check counted frames over a fixed window from connection, so a slow microphone start made a working microphone look broken (flaky 'FAIL') | intermittent failures, then reading the check against the voice-test timings | wait for first audio, report the delay (warn above 1.5 s), count the rate over the next second |
| I | during the fixes | Backslashes in a regex vanished when generated from a JS template string, silently breaking tag stripping | the new tests failed | rewrote the regex by hand |

## Phase 8 - LIVE VERIFICATION (after the user added real API keys)

The user put a Gemini key and an OpenRouter key in `.env`. I only checked that the values were present (lengths, never the values) and ran the doctor, whose output is redacted. Nothing secret was printed or stored anywhere else.

**First run: `npm run doctor -- --live --spend` -> 17 passed, 1 failed, 1 skipped.**

| Check | Result |
|---|---|
| Gemini key + model availability | key accepted; the chat, speech-to-text and text-to-speech model IDs from the docs are **all in the real model list (65 models)** |
| OpenRouter key | accepted (free tier) |
| Real voice round trip | Gemini TTS produced audio, Gemini transcription heard **"testing one two three"** back (70 KiB of audio, 6.8 s) |
| Real chat call, `gemini-3.8-flash` | **failed: timed out after 40 s** |

**Diagnosing the failure (without guessing).** The doctor's message ("aborted due to timeout") didn't say why, so I wrote a throwaway probe (kept out of the project) that sends the same request several ways and prints status and timing, never the key:
- `gemini-3.8-flash` answered **HTTP 503: "currently experiencing high demand"** for both API styles (interactions and generateContent), and the streaming variant simply hung. So the cause was **Google capacity on that one model**, not our code and not the API style.
- The other listed models answered normally with the exact event sequence the adapter expects (`interaction.created`, `status_update`, `step.start` of type `thought`, `step.delta`...). That **settled the Phase-2 open question: `stream: true` in the body is correct.** Thought deltas carry a `signature`, not text, and the adapter correctly ignores them.

**Choosing a model by measurement, not by the docs' ordering** (same real chat call through the real provider code):

| Model | Result |
|---|---|
| `gemini-3.8-flash` | overloaded (503) / timeout |
| `gemini-3.6-flash` | works, **about 20 s** |
| `gemini-3.5-flash-lite` | works, **about 3.7 s** |

For a voice assistant, latency decides, so the **default chat model is now `gemini-3.5-flash-lite`** (still overridable with `GEMINI_CHAT_MODEL`). Nothing else changed in the code; all 172 tests still pass.

**OpenRouter chat, live.** With `CHAT_PROVIDER=openrouter` and the free vision model `openrouter/free` (taken from the live catalog): key accepted, model confirmed image-capable, **real streamed reply in about 2 s**.

**Final live result with the new default:** every check green except one intentional skip (OpenRouter model check when Gemini is selected). Gemini chat, Gemini speech-out and speech-in, and OpenRouter chat are all proven against the real services.

**One more live finding (bug J - a check that was too strict).** On a later run the voice round trip came back as a *warning*: the real transcriber wrote **"Testing 1 2 3."** with digits, and my match only knew the spelled-out words. The service was right and my check was wrong, so I fixed the check (digits 1/2/3 count as one/two/three, other digits don't) and added a test, rather than loosening the match to anything vaguely similar. Real-world output differs from what you imagine when you write the assertion.

**What this still does NOT prove:** that speech through the microphone works end to end in real use; that the model's pointing coordinates are *accurate* (the live chat call used a blank 64x64 image, so it proves the plumbing, not the vision quality); and multi-monitor behaviour. Those need real use; pointing accuracy in particular needs a measured experiment on real screenshots.

**Lessons worth saying in an interview**
1. *Read the failure before blaming the code.* Probing with the exact request showed a vendor capacity problem; changing our adapter would have been the wrong fix.
2. *Choose defaults by measurement.* The "newest, flagship" model was the slowest or unavailable; the "lite" model was five times faster.
3. *A staged test ladder pays off:* free read-only checks first (key valid, models listed), then a few tokens (voice round trip), so the one real failure was isolated immediately.

## Phase 9 - Hold-to-talk, hands-free and Pause (a feature request after the first live run)

**The request (user, after trying the app):** "instead of Ctrl+Alt+W I want Fn+Alt on my laptop: hold to talk, release to stop; double-tap the hotkey for hands-free on/off; and a Pause button in the interface so we don't need it when not required."

**THINK - what is actually possible?**
1. *Hold-to-talk needs key **state** (down and up).* Electron's `globalShortcut` only fires on key-down (this was the "toggle, not hold" limit written down in Phase 0). So the app needs another way to read the keyboard.
2. *The laptop `Fn` key is handled by the keyboard firmware and almost never reaches Windows.* So "Fn+Alt" almost certainly arrives as plain **Alt**. I cannot promise Fn is visible, so I built a probe (`npm run keyprobe`) that prints every key Windows reports, and made the hold keys configurable (`ALTFUN_HOLD_KEYS`, default `Alt`). I did **not** pretend Fn would work.
3. *Alt alone is a dangerous trigger.* Alt is the menu key and part of Alt+Tab, Alt+F4, Alt+letter. Two problems and two answers:
   - Triggering on any Alt press would start recording on every shortcut. **Answer:** only a *clean* hold counts: Alt held **alone for 0.35 s**. If any other key or mouse button appears while Alt is down, the whole gesture is abandoned (and a recording already started is discarded).
   - Releasing a lone Alt makes Windows highlight the menu bar. **Answer (the AutoHotkey trick):** after Alt has been alone for 40 ms, inject one harmless "unassigned" key press (VK 0xE8). Windows then sees "a key happened in between" and does not open the menu. Waiting 40 ms means a quick Alt+Tab is never touched.

**PLAN - design**
- `keys/virtualKeys.ts` (pure): turn "Alt", "Ctrl+Alt", "Alt+F9", "vk:0x5A" into key codes, accepting left/right variants.
- `keys/gestures.ts` (pure): a state machine fed `{chordDown, otherKeyDown}` samples with an injected clock; emits `hold-start`, `hold-end`, `hold-cancel`, `double-tap`. Tap = under 300 ms; hold = 350 ms; double-tap = two taps within 450 ms.
- `keys/keyboard.ts`: reads `GetAsyncKeyState` through **koffi** (prebuilt native bridge, no compiler), polls every 15 ms (one read per chord key while idle; a full key scan only while the chord is down), and falls back cleanly if koffi can't load.
- Companion: `beginPushToTalk / endPushToTalk / cancelPushToTalk / toggleHandsFree / setPaused`. A recording remembers *how it started* ("hold" or "hands-free") so releasing a key can only end a **hold** recording, never a hands-free one.
- Pause: aborts everything in flight, cancels any recording, hides the buddy, **stops the keyboard poller entirely**, ignores typed questions with a notice, and is remembered across restarts. Panel button + tray menu item; the panel dims its controls and shows a banner.
- The old `Ctrl+Alt+W` is now only a fallback, registered **only if** the keyboard reader fails to start.

**BUILD and TEST**
- 55 new tests (228 total): chord parsing and bad input; every gesture rule (hold, too-short, Alt+Tab, other key mid-hold, mouse click, double tap, three taps, tap-then-hold, a long-ish press that is neither); the controller with a fake keyboard and fake clock (left/right Alt, mask exactly once per press, never masked for Ctrl+Shift, multi-key chords, `stop()` mid-hold cancels); the Companion's hold, hands-free, cancel and pause behaviour (including "pausing mid-answer: the stale reply is never spoken" and "a late clip cannot wake a paused app").
- **Negative controls:** I reintroduced five bugs on purpose (no "other key" cancel, release ending a hands-free recording, pause not interrupting, mask sent repeatedly, pause callback skipped). **8 tests failed**; restored, 228 pass.
- **A real-Windows test, not a simulation:** a script injected genuine Alt key events with `keybd_event` and watched the real reader and detector. Result: **hold -> `hold-start` at 385 ms, `hold-end` at release; double-tap -> `double-tap`; single tap -> nothing. PASS.** (The 385 ms is the 350 ms threshold plus up to one 15 ms poll.)
- The self-test now clicks the real **Pause** and **Resume** buttons through IPC and reads the page back: pill "paused", button "Resume", banner shown, Ask disabled; after Resume everything returns.
- The doctor gained "Hold-to-talk keys": proves the reader loads and the keys parse.

**Honest limits and notes**
- **Not verified:** what *your* Fn+Alt sends (that depends on your laptop; run `npm run keyprobe` and press it) and a full spoken question started by holding Alt with the real microphone (the pieces are each tested: key gestures on real Windows, recording on real hardware in the doctor, and the Companion with fakes).
- Polling can **observe** keys but cannot **swallow** them (that needs a low-level hook), so Alt+click or similar still reaches the focused app; the mask key is what stops the lone-Alt menu flash.
- Process hygiene: while testing I found my own multi-line file edits silently failing because the project's files use Windows line endings (CRLF) and my search strings used LF. The fix was to normalise before matching. Also one selftest run appeared to flip the saved provider and another was terminated at my timeout; neither reproduced in the six runs that followed (all consistent, about 21 s each), so I record it as an unexplained one-off rather than claiming a cause.

## Phase 10 - "Circle something and ask" (Alt+Space, answer in a pop-up, nothing stored)

**The request (user):** "use another hotkey like Alt+Space to talk while using the cursor to circle something I have a doubt about. Instead of taking a screenshot and uploading it to GPT, press the hotkey, circle the thing, take a free temporary screenshot, analyse it, and reply in a small pop-up; for a mail, show what we can reply. After copying and pasting, close the pop-up. Every screenshot and cutout must be temporary, not stored, because storing uses memory: hold it temporarily and delete it after the work."

**THINK**
1. *Circle = a path, not a click.* While the keys are held, the user moves the mouse; no button is needed. The overlay already receives the cursor position, so drawing the trail is cheap. The cutout is the bounding box of the path with a margin, so a circle, rectangle, underline or squiggle all work, and a tap with no loop falls back to a default area around the cursor.
2. *Only send what was circled.* The user said "the thing I want to ask". Sending the whole screen would share more than they chose, so the model gets **only the cutout**. Circled questions also do not enter the conversation memory.
3. *"Not stored" must be a design rule, a lifecycle rule and a tested rule*, not a hope (see below).
4. *Voice is optional.* Speaking while circling ("say no politely") is supported; circling alone asks for help with what is circled; with no Gemini key at all the circle still works through OpenRouter.
5. *Alt+Space belongs to Windows* (the window's system menu). A hotkey that also pops a menu is broken.

**PLAN - parts (all pure and unit tested unless they touch the screen)**
- `ask/lasso.ts` bounding box, margin, minimum size, fallback, clamping, DIP to pixel scaling. `ask/bitmap.ts` crop raw BGRA pixels into a *new* buffer. `ask/placement.ts` pop-up beside the circle, never over it, always inside the work area.
- `ask/temporaryImages.ts`: the one holder that owns screenshot memory: `wipe()` zeroes every buffer; a safety timer wipes an abandoned flow.
- `ask/selectionService.ts`: follows the cursor, grabs the screen once, on release crops and encodes to JPEG, wipes the full-screen pixels immediately, and hands back a cutout with a `release()` that zeroes it. All screen access is injected, so it is tested with fakes.
- The Companion gets `beginAskSelection / endAskSelection / cancelAskSelection`; the cutout is released in a `finally` block, so it is zeroed on success, failure and abandonment.
- Answer pop-up (`answerPopup.ts`, `answer.html/ts`): placed beside the circle, streams text, **Copy** (main puts *its own* copy on the clipboard; the page never supplies the text), **Close** / X / Esc (hides and forgets the text); hidden from screenshots; shown without stealing focus from the mail window.
- A second key controller for the ask chord (hold starts after 120 ms; Esc or any other key cancels).

**BUILD - the engineering that was not obvious**
- **System-menu blocker.** A Windows low-level keyboard hook (through koffi) swallows *only Space while Alt is held*. It stores and forwards nothing, never touches other keys, and is removed on Pause or quit. A feasibility test showed the hook receives events on Electron's main thread and swallows Space-with-Alt but not plain Space. My attempt to also show the menu really opens without the hook was **inconclusive** (the control did not open a menu in that test window), so I claim only what was measured.
- **Bug K (found by the live end-to-end test, not by unit tests): the blocker blinded the key reader.** A swallowed key never reaches Windows' key-state table, so `GetAsyncKeyState(Space)` stayed "up" and AltFun never saw Alt+Space held. Alt alone then ran for 350 ms and started *hold-to-talk* instead (the test printed `listeningMode: "hold"`). **Fix:** the blocker tracks the Space it swallowed (`SpaceSwallowTracker`), the key reader treats it as held, and it keeps swallowing until Space is released so an app never sees half a key press. Regression tests added; **with the tracking removed, 3 tests fail**.
- **Bug L (my own test setup):** the first ask test errored with "Choose an OpenRouter vision model" because an earlier self-test had saved `chatProvider: openrouter` in the temp settings folder. The ask test now starts from default settings.
- A coding slip worth noting: my overlay edit inserted the trail-drawing code inside the animation function because I replaced the *first* occurrence of a repeated line. TypeScript flagged it; I moved it to module level.

**How "nothing is stored" is enforced and proven**
| Layer | What | Evidence |
|---|---|---|
| Design | capture read as raw pixels, cropped and JPEG-encoded in memory; no file API in any screenshot module | source scan |
| Lifecycle | one holder zeroes every buffer on success, failure, cancel and abandonment; safety timer | tests check the actual bytes are zero (full screen wiped as soon as the JPEG exists; the cutout wiped at release; a late grab after cancel; an abandoned flow after the timer) |
| Guard | a test reads the source of every screenshot module and fails if it can write a file; the only `fs` users are settings, the self-test and the ask test (which save pictures of AltFun's *own* test windows) | **negative control: I added a `writeFileSync` to an ask module and the test failed** |
| Limits (honest) | JavaScript strings (the base64 upload) can only be released for garbage collection, not overwritten, and Chromium owns some image memory | stated in the code and README |

**TEST**
- 96 new tests (**324 total**): lasso geometry, crop pixels (correct rows, a new buffer, bounds errors), pop-up placement (right, left, below, above, no anchor, second monitor), the selection service on a fake desktop (high-DPI ratio, second monitor, tap fallback, wipe checks, discard, late grab, expiry, trail cap, **no file API called**), the whole Companion ask flow (voice and no voice, silent clip, failures, empty reply, redaction, cancel, interrupt, pause, gating, **every cutout released**), and the Alt+Space chord.
- **Negative controls:** removing the release, the abandoned-cutout release, the working-buffer wipe, the crop copy (aliasing the source) and adding a file write made **16 tests fail**; removing the tracker state made 3 fail.
- **The live end-to-end run (`npm run asktest`), in the real app on this PC:** it shows a made-up email in a test window, injects real Alt+Space key events, circles the window with the real cursor, takes the real capture, calls the real model, reads the pop-up, clicks Copy, checks the clipboard, clicks Close, and restores the user's cursor and clipboard. **First run: FAIL (bug K). After the fix: PASS.** The model's answer to the made-up email "can we move our meeting from Thursday to Friday at 3pm?" was: *"Reply: Hi Sam, Friday at 3pm works for me. See you then! Assumed you want to accept the meeting time change."* The overlay snapshot shows the glowing circle being drawn, the pop-up snapshot shows "Copied ✓", and the check confirmed the clipboard equalled the answer, the pop-up text was cleared on close, and **0 image buffers were held afterwards**.
- The doctor gained "Circle-to-ask keys": the keys parse and the blocker installs and removes cleanly (16 of 16 checks pass).

**Honest limits**
- Not tested on a mail client or on *your* content: the live test used a made-up email in a test window. Quality on real screens depends on the model; the prompt asks for a paste-ready reply first.
- Alt+Space uses a system-wide hook. It is narrow and removable, but some security software treats any keyboard hook with suspicion; `ALTFUN_ASK_KEYS=Alt+Q` avoids it. The claim "the system menu no longer opens" rests on the hook swallowing the key (measured) and Windows' documented behaviour, not on an observed menu.
- Circling across two monitors uses the display where the hold started.
- The pop-up is placed beside the circled area; it can be dragged, but there is no resize memory or history.


## Phase 11 - Closing the three unverified items: pointing, multi-monitor, microphone

The user asked for three things to be measured instead of assumed: pointing accuracy on real screens, speech through the real microphone, and multi-monitor use. They allowed screenshots of real apps, had no second monitor, and were available for a spoken test. Result in one line: **pointing improved a lot and is measured on our own page only; multi-monitor is tested as logic, not hardware; the microphone test found a real problem (the mic starts about 1.5 s after the key press).**

### 11a. Pointing accuracy

**Method.** `npm run pointtest` shows a made-up page whose element positions are known exactly (read from the page itself), takes the real screenshot, asks the real model "where is X?", maps the answer through the same code the app uses, and scores it: *hit* = the arrow lands inside the element, *lenient* = within 8 px of it. A negative control adds 60 px to every prediction and **must** destroy the score (it did: 0 of the 4 answered cases hit; 7 other calls in that run hit rate limits, so it is a small sample, but the direction is certain).

**What we compared** (earlier rounds, same page, numbers kept in `docs/measurements/`):

| Strategy | Hit rate | Median error |
|---|---|---|
| A. Pixel coordinates on a 1280 px screenshot (what the app did) | **2%** | 124 px |
| B. Gemini's native box, normalised 0-1000 | 59% | - |
| C. Pixel coordinates on a 1920 px screenshot | 10% | - |
| D. Box on a 1920 px screenshot | 56% | - |
| E. Box, then a close-up of that area at full resolution, asked again | **90%** | **1 px** |
| F. Same with a tighter, enlarged close-up | 85% | - |

**Why E works.** Models are much better at "draw a box" than "give me pixel numbers", and a small element is a handful of pixels in a 1280 px picture but plenty in a full-resolution crop. So a pointing reply is answered in two passes.

**What shipped.** The prompt now asks for `[BOX:ymin,xmin,ymax,xmax:label]`; the old `[POINT:x,y]` still works. After the first answer, the Companion asks the model again about a 520x340 crop around it (skipped when the box is already large). A failed or empty close-up falls back to the first answer, so pointing can only get better, never disappear. The close-up runs while the reply is being spoken. The full-resolution pixels are kept in memory only, and **zeroed after every reply, including failed, interrupted and cancelled ones** (tests check the bytes).

**Measured on the shipped code** (`npm run pointtest`, 41 targets, the same page): first answer alone **68%** hit; with the close-up **90%** hit (93% lenient), median error **1 px**, 90th percentile 70 px. By kind: icons, menu words, buttons, sidebar rows 100%; words in paragraphs are the weak spot (12 px words 0%, 16 px 100%, 24 px 67%; only 10 words in total, so treat that as "weak", not as a rate). A pointing reply now takes about 7 s to place the arrow instead of 3.6 s, because it is two model calls; speech does not wait for it.

**What was NOT measured (honest).**
- **Real apps: attempted and failed.** `npm run realapptest` asks Windows UI Automation where each control really is (ground truth that does not depend on any AI), screenshots the app, and asks the model about 15 controls per app. The first live run produced no usable numbers: **the Gemini free tier allows 500 requests a day and earlier testing had used it up** (HTTP 429), and some windows were then not found. I deleted the junk report. It needs a rerun after the quota resets.
- **A privacy finding before sending anything.** A local-only dry run (`--dry=1`, which prints every control name and sends nothing) showed that Notepad opens inside the user's own session and would have put their open tab titles in the screenshot, that Settings shows their account name, and that Explorer's address bar and Edge's URL bar showed the Windows user name through the temp-folder path. So the default set became Paint, Calculator, Control Panel and a browser on a clean temporary profile, with sample files under `C:\Users\Public`; Explorer is opt-in. Lesson: a consent to "screenshots of Notepad" is not consent to whatever Notepad happens to show.
- Results are for one model on one day (`gemini-3.5-flash-lite`).

### 11b. Multi-monitor

No second monitor was available, so the logic was made testable instead. The decisions behind a capture (cursor display first, pairing each display with its screen source, "screen N" labels, the size of the grab) moved into `src/main/displayPlan.ts` as pure functions, and `tests/multiMonitor.test.ts` describes six layouts as data: single laptop at 125%, a monitor to the right with mixed scaling, a monitor to the **left** (negative x), a monitor **above** (negative y), a portrait monitor offset upward, and a 4K at 200% beside two others. For every layout, every cursor position, every screen and three spots, the arrow must land on the display the label named, in that display's own coordinates.

**Bug found by those tests (M):** if a display's capture was missing but the other sources had ids, the code fell back to pairing by position and gave that display a *different* display's screenshot, so the arrow could land on the wrong monitor. The position fallback now applies only to sources with an empty id (the driver quirk it was written for). **Negative controls:** reintroducing that bug, not putting the cursor display first, numbering from 0, and ignoring display scaling each made tests fail.

**Honest limit.** This proves the arithmetic and the numbering, not that Windows reports a real second monitor the way the tests assume. `npm run displaytest` is the hardware half: it prints what Windows reports, checks the captures for consistency (and for black screens), then flies the arrow to the centre and two corners of every display with a label, so a person can watch it land on the right screen. It has only been run on the single built-in display.

### 11c. Microphone, end to end (`npm run voicetest`)

**Method.** The test presses Alt itself (real key events through the real key reader), the real hidden audio window records the user's voice, the clip goes to Gemini for transcription, and the transcript is scored against the scripted phrase with **word error rate** (the standard measure: word substitutions, insertions and deletions divided by the words said). A stub replaces the chat model (it repeats what it heard), so **no screenshot and no screen content is sent**; only the spoken audio goes to Gemini and nothing is saved but numbers. AltFun speaks the echo back, so the speaker path is exercised too. The test releases Alt a moment after the speaker stops, using the microphone level. (Offline doctor after these changes: 15 passed, 1 warning (the slow start), 0 failed; 422 unit tests.)

**Round 1 (speaking at the key press, the way a person naturally does):** 2 of 6 phrases correct. Four lost words or whole phrases: one captured only "please" of "open the settings menu please", and three came back empty because the speaker had finished before recording began. Reading the timings explained why: **audio only began arriving 1.1-2.6 s after the key press (median 1.7 s)**. Anything said in that window is lost. (Round 1 also ended hands-free with a single tap, which my test got wrong: hands-free is ended with a double-tap, as designed.)

**Where the 1.3-1.5 s goes** (automatic measurement, no speaking, five holds): opening the microphone takes 0.6-0.8 s every time, the audio graph and worklet 0.1-0.9 s, and hold detection waits 350 ms to tell a hold from a tap.

**Third, independent confirmation, from the doctor.** Its recording check began failing intermittently ("3 frames, expected 6"). The cause was the check, not the microphone: it counted frames over a fixed 1.3 s window starting at connection, so a slow start ate the window (bug R). It now waits for the first audio, reports how long that took, then counts frames for a full second. Result: the microphone **delivers 10 frames a second correctly, but the first audio arrives 1.8 s after the request** (1756 and 1832 ms in two runs; no key-hold wait is involved there, so the start-up itself is the main cost, larger than the 0.6-0.8 s I first attributed to opening the microphone). The doctor now shows this as a warning with the number, so it is visible on any PC.

**Round 2 (the beep comes only once the microphone is live, so this isolates recognition quality):** 4 of 6 perfect, one a single word wrong ("pivot table" heard as "periodic table", word error rate 0.13), one empty (the very first phrase; cause not established, probably speaking before the beep or first-use start-up). Mean word error rate 0.19, median 0. **Hands-free with a double-tap start and double-tap end: perfect (0.00).** A quick tap is ignored (no recording, no model call). A held-but-silent Alt is recognised as silence and nothing is sent. (In round 1 the same silent hold passed the silence gate and was sent to the model, because that room was noisier; the gate is a fixed level, 0.006 RMS.)

**Speed (medians):** release to finished clip 0.7 s; transcription 3.0 s; release to the transcript 3.7 s; release to the spoken echo 7.5 s with a stub chat. A real answer adds the chat call (about 3.6 s, about 7 s when it points), so a typical question takes **roughly 11 s from letting go to hearing the answer**. That is slow and mostly model and network time.

**Open issue, not fixed (Q):** push-to-talk starts recording about 1.5 s after the key press. Fixes, in the order I would try them: start opening the microphone the moment the key goes down instead of after the 350 ms hold decision (costs a brief microphone flicker on taps); build the audio graph at start-up instead of per recording; play a short "ready" cue once audio is really flowing. Keeping the microphone permanently open would be fastest and is rejected on privacy grounds. This is a product decision, so it is listed here rather than silently changed.

**Honest limits.** One speaker, one room, one laptop microphone, six short phrases (n is tiny); a quiet-room test only; the very first phrase of round 2 failed for a reason I did not establish; the chat stage was stubbed here (it was measured live in earlier phases).

**New bugs and lessons (bug log continues in the appendix):** M display pairing (above), N privacy surprises found by the dry run, R the doctor's recording check blaming a healthy microphone for a slow start, O a flag typed as `--offset 60` instead of `--offset=60` was ignored and ran a full, quota-burning test, P the hands-free test ended with a single tap, Q the microphone start delay (open).

## Phase 12A - Microphone start-up (issue #3, the first change made through an issue, branch and pull request)

**Problem.** After the talk key went down, the first audio arrived a median of 1.5 s later. Words said straight away were lost (open issue Q).

**Finding the real cause (a scratch timing experiment, numbers only).** I did not guess. I timed the pieces in a bare Electron window:

| What was timed | Result |
| --- | --- |
| first-ever microphone request in a process | 0.4 to 1.2 s |
| later microphone requests, audio context kept alive, idle gaps of 3 to 45 s | about 0.19 s every time |
| today's behaviour (audio context created and closed per question), idle 1 s / 3 s / 8 s / 20 s | 0.24 s / 0.40 s / 0.82 s / 2.64 s |
| echo cancellation and noise suppression on or off | no difference |

So the cost was not the microphone itself: the audio system **goes cold when nothing is playing or recording**, and the longer the pause between questions, the slower the next start. That explains the wide 1.1 to 2.6 s range I had seen.

**Fix, in two steps (each measured):**
1. Build the audio context and recording worklet once at start-up and keep them alive with no microphone attached (the microphone is only requested for a question). Median press to first audio: 1.5 s to 0.80 s.
2. Open the microphone while the hold is still being confirmed: after the key has been held alone for 150 ms the gesture detector emits `arm`, the engine opens the microphone and keeps frames in a small in-memory pre-roll (at most 1.2 s, zeroed when dropped); when the hold is confirmed at 350 ms the recording takes over those frames, so nothing said is lost. A quick tap (under 150 ms) never touches the microphone; a slower tap, a shortcut such as Alt+Tab, or a reset releases it (`disarm`), and the engine also releases an armed microphone by itself after 3 s. One extra short microphone request is made at start-up to pay the one-time cold cost; nothing is connected to it.

**Measured with the same schedule before and after** (`npm run voicetest -- --auto=1`, 7 presses with idle pauses of 5, 8, 20, 8, 20, 3 and 12 s; Alt pressed by the program, no speech needed):

| | median | range |
| --- | --- | --- |
| before (origin/main) | 1755 ms | 1305 to 2198 ms |
| after | 618 ms | 568 to 777 ms |

That is 65% lower. About 350 ms of it is the hold wait, which is by design. The goal I set (under 0.6 s median) was missed by 18 ms and I am reporting it as missed. The doctor's own check now builds the audio graph first (as the app does) and warns only above 1 s.

**Privacy impact (stated, not hidden).** The microphone now opens briefly (a) once at start-up with nothing connected to it, and (b) after 150 ms of a clean talk-key hold, before the hold is confirmed. In case (b) audio is held only in memory and discarded unless the hold is confirmed. The Windows microphone indicator can therefore flash at start-up and on a slow tap. Tests cover the gesture rules and the buffer (nothing is kept beyond 12 frames; cleared frames are zeroed).

**Honest limits.** The spoken-phrase accuracy test was not re-run (it needs a person speaking, and nobody was present when I started it once by mistake: all six phrases came back empty, which is what no speech should give, and I restored the earlier results file). One laptop microphone, one machine, n = 7.

**Lesson (bug log row Q fixed):** measure the pieces separately before choosing a fix. My plan assumed the microphone was slow to open; the experiment showed the audio system going cold between questions.

## Phase 12B - Launch at login (issue #6)

A panel toggle starts AltFun when you sign in to Windows (off by default). It uses `app.setLoginItemSettings`, so Windows itself remembers the choice and the panel shows what the system really reports; nothing new is written to AltFun settings. **Only the installed app may register itself**: run from source (`npm start`) the program is the bare Electron runtime, and registering that would open an empty Electron window at every sign-in, so the toggle is disabled there with a note. Tested with a fake of the system API (apply, read back, unsupported when run from source with a check that nothing is registered, system errors do not crash). The real registry effect can only be verified on the installed build (issue #17).

## Phase 12C - API keys typed into the panel, stored encrypted (issue #5)

**Problem.** A new user had to create a `.env` file by hand.

**Design.** The panel has a box per provider (Save, "Get a key" button, Remove). The renderer sends the key to the main process once and clears the box; main asks the provider whether it accepts the key (the cheapest authenticated request each offers: list one model, or describe the key; the key goes in a header, never in the URL), refuses to keep a key the provider rejects, and otherwise stores it with Electron safeStorage (Windows DPAPI: only this Windows user can decrypt). Providers are rebuilt so the key works immediately. Precedence: real environment variable, then a key saved here, then `.env` files.

**This is a deliberate exception** to "keys are never written to disk", so it is fenced by tests rather than trust:
- `KeyStore` is pure (cipher and file are injected). Tests: the file holds ciphertext only (the key is not in it, not even as base64); nothing is written when encryption is unavailable (no plain-text fallback); garbage or foreign files are ignored; removing the last key deletes the file.
- Privacy tests: only `keys/keyFile.ts` may use `safeStorage` or the `keys.bin` name, its one write takes only the text it is handed, no stored key is passed to `send` or `handle` in `index.ts`, and no IPC type has an apiKey field. The panel is told only where a key comes from (saved, set outside the app, none), never the key.
- Redaction now follows keys entered while the app runs (the redactor takes a function that is asked on every call).
- Negative controls: making `KeyStore` write the key unencrypted fails 2 tests; sending the stored keys to the panel fails the privacy test.
- The real Windows encryption was checked separately in Electron with a fake key: available, round trip correct, plaintext not found in the ciphertext.

**Not verified.** Saving a real key through the panel (it would need your key typed into the window; the unit tests cover the logic with fakes) and Windows accounts where DPAPI is unavailable (the app then refuses to save and says why).

## Phase 12D - Customizable shortcuts for every feature (issue #4)

**Problem.** Talk and ask keys were fixed (or changed by editing environment variables and restarting); pause had no shortcut.

**Design.**
- `HotkeyManager` owns the keyboard watchers for three shortcuts (talk, circle-and-ask, pause) and can replace them while the app runs. It replaces the controller code that used to be written inline in `index.ts`. Pausing still switches talk and ask off completely, but the pause shortcut keeps running so it can resume.
- The panel records a shortcut by collecting the pressed keys (`KeyboardEvent.code`) and sending the resulting text to the main process; `chordTextFromCodes` (pure) builds the text, `checkHotkey` (pure) decides whether it is allowed. The window is not trusted: main validates again, checks the sender and the length.
- Rules (AltFun only watches keys, it does not swallow them, so a shared shortcut would fire AltFun at the wrong moment): no Windows key; no Alt+Tab or Alt+F4; a typing key needs Alt (so Ctrl+C or a bare D can never trigger AltFun); modifier-only shortcuts only Alt or Ctrl+Alt (Alt+Shift and Ctrl+Shift switch the keyboard layout); function keys may stand alone; no two features on the same keys; only Talk cannot be switched off. Pause is off by default so no surprise global shortcut appears.
- Persisted in settings; precedence panel choice > environment variable > default, the same order as the chat-provider choice.

**Tested.** 15 new tests: rules (accepts, refuses, duplicates in any order or case, optional vs required), key capture mapping and a round trip into the rules, and the manager with a hand-driven keyboard: labels, an invalid shortcut is reported not thrown, replacing a shortcut makes the old keys stop working and the new ones start, pause switches talk off while the pause key still works. Negative control: removing the "typing key needs Alt" rule fails the refusal test. Doctor still passes (16 of 16) and the self-test renders the new card.

**Not verified.** Clicking Change in the live panel and pressing real keys (the key-recording logic is tested, the click path is not); Alt+Space as a custom shortcut on keyboards where it is reserved by the layout.

## Phase 13A - Windows UI Automation element map (issue #7, first step of "accurate button and text pointing")

**Why.** Today the model looks at a screenshot and guesses where a button is. Windows already knows exactly: every button, menu item, link and text label of a window has a name and a rectangle, available through UI Automation (UIA). Asking Windows is exact where guessing is not. This change adds the part that asks; using it for pointing comes in the next pull requests (#8, #9).

**What was built.**
- `UiaService` keeps one PowerShell helper running (starting PowerShell costs about a second, once) and sends it one-line commands: `snapshot` (named controls of the foreground window, physical pixels) and `find` (where a phrase appears in the window's text, through the UIA TextPattern; this will give word-exact highlighting in Notepad, Word and browsers that expose their text). The script is embedded in the app and passed encoded on the command line, so nothing is written to disk.
- It never throws and never blocks a question: a missing, slow or crashed helper means "no element map this time". Late answers are ignored (request ids), a crashed helper is restarted, and after repeated crashes it gives up.
- Pure `uiaProtocol`: decodes results, drops repeats, slivers and window-sized containers, keeps interactive controls before plain text when there are too many, numbers elements in reading order so the model can say "element 7".
- Doctor check "UI Automation": starts the real helper on whatever window is in front and reports timing and a count (never names).

**Measured on this machine** (the Claude desktop app in front, a large window): helper ready in 0.7 to 1.4 s; first snapshot 0.2 s; next snapshots 0.04 s; 115 named controls; `find` about 0.1 s. Doctor: 114 controls, first request 2.3 s including start-up, next 0.17 s (17 of 17 checks pass). Fast enough to run while you are still speaking, so it should add no waiting.

**Two bugs found by trying it for real (not by the unit tests):**
1. *"SafeHandle cannot be null."* Asking for cached properties switched the element references off, so the window element could no longer search. Fix: keep a live reference to the window and cache only the results.
2. *The result line was not valid JSON.* PowerShell does not escape every quote, and a middle dot in a name turned into garbage. Fix: names travel as base64 UTF-8 and the helper writes UTF-8, so no character can break a line. Tests use quotes, accents and bullets in names.

**Privacy.** The helper reads names and rectangles only (a test checks the script never asks for the Value of a control, so what you type into fields stays unread, and has no file, clipboard, network or process commands). The names are as sensitive as a screenshot; they live in memory only. When the next pull request sends the list to the model, it goes exactly where the screenshot already goes.

**Not verified.** Other apps than the one tried (browsers expose far fewer controls until accessibility is on), very large windows, and the `find` command's word accuracy: that is measured in #11.

## Phase 13B - Pointing from Windows' own answer: [TARGET] and [HIGHLIGHT] (issue #8)

**What changed.** When you ask a question, AltFun now also asks Windows UI Automation about the window in front and puts a numbered list of its controls and text in front of the question ("2. Button: Save"). The model may answer with a new tag:
- `[TARGET:2:save]`: control number 2. The arrow goes to the exact centre of that control as Windows reports it. No guessing, no zoom pass.
- `[HIGHLIGHT:"exact words":label]`: text to find in the window (through the UIA text search of #7).
- `[BOX...]` is unchanged and still used for anything Windows cannot list (pictures, drawings, many web pages, other windows).

**Priority** when pointing: Windows' exact answer, then the zoom-refined box, then the coarse box. A control number the model invented points nowhere (it can never land on the wrong control), and words Windows cannot find point nowhere.

**No waiting added.** The list is requested at key release, at the same moment as the screenshot, while the clip is still being transcribed (about 3 s); UI Automation answers in 0.05 to 0.3 s. If Windows is slow or fails, the question is sent without a list and everything works as before. The list is for that turn only: it is not stored in the chat history (the screen will have changed).

**Conversion.** UI Automation speaks physical pixels over the whole desktop; the arrow is drawn in each display's own DIPs. `physicalRectToDisplayLocal` converts the rectangle's corners through Windows (so mixed scaling is handled by Windows) and picks the display holding the centre. Tested with one display at 125%, a second display to the right at 100%, a monitor to the left with a negative origin, and a rectangle straddling two displays.

**A privacy leak found and fixed on the way.** If a recording was silent or came back empty, the full-resolution screen pixels taken at key release were never zeroed (the zeroing only happened when a question was answered). Now they are zeroed in those two paths; a test fails without the fix (checked by removing it).

**Privacy of the list.** Control names go to the model together with the screenshot, exactly where the screenshot already goes, and are never stored.

**Tested.** 21 new tests (516 total): both tags and malformed forms; the list block (size limit, quotes made safe); the companion with a fake Windows side (list sent, not stored; exact landing point; invented number; words found and not found; Windows failing; no UIA at all; spoken flow asks at release and reuses the answer); display conversion.

**Not verified.** How much more accurate this is on real apps: that measurement against Windows' own ground truth is issue #11. The model's habit of choosing [TARGET] over [BOX] when it should is also only measured there.

## Phase 13C - A glow around the exact control or words (issue #9)

**What.** When the answer is a `[TARGET]` or `[HIGHLIGHT]` (an exact answer from Windows), the overlay now frames the control, or every line of the words, with a pulsing blue glow, as well as flying the arrow to it. The glow fades after 6 seconds, and any new question clears it at once. It lives in the existing overlay windows, so it is click-through, hidden from screen capture, and drawn on whichever display holds the target.

**Design choices.**
- The glow is drawn **only for exact answers**. A `[BOX]` answer is still a guess, and framing a guess would claim a precision it does not have, so it keeps the plain arrow.
- Pure geometry (`highlightGeometry`): padded by 4 px, clipped to the screen so a control at an edge never draws off-screen, tiny or invisible rectangles dropped, at most 8 rectangles (a phrase over many lines is a handful, never hundreds).
- Words that wrap across lines come back from UI Automation as one rectangle per line; the glow covers all that are on the arrow's display.

**Seen, not just tested.** The self-test now draws a glow in AltFun's own overlay and snapshots it (it shows the frame and glow with the arrow and label next to it); the picture was inspected. Only AltFun's own window is captured, never the user's screen.

**Tested.** 10 new tests (526 total): geometry; [TARGET] frames exactly that control; [HIGHLIGHT] frames every line; words spanning two displays glow only where the arrow lands; an invented number draws nothing; a [BOX] answer draws nothing; a new question clears the glow.

**Not verified.** How it looks over a real, busy screen of a real app (the snapshot is on a blank background), and highlighting of words inside apps whose text UI Automation cannot see (#10 decides whether to add a screen-reading fallback).

## Phase 13D - Measured on real apps: Windows' control list vs the screenshot alone (issue #11)

**Method.** `npm run realapptest -- --variants=shipped,uia` opens real apps, asks Windows UI Automation where each control is (ground truth), takes ONE screenshot per app, and asks the model "Where is <control>?" in two ways: the screenshot-only route that shipped before (box, then close-up), and the new route (the numbered control list; the model may name a control). Same model (gemini-3.5-flash-lite), same day, same screenshots, 6 questions per app.

**Result (n = 18 questions: Paint 6, Control Panel 6, Edge sample page 6).**

| | answered | hit | median miss | 90th percentile | median time per question |
| --- | --- | --- | --- | --- | --- |
| screenshot only (before) | 78% | 50% | 5 px | 687 px | 8.4 s |
| with the control list (now) | 89% | 89% | 0 px | 0 px | 4.0 s |

How the model used the list: 16 of 18 answers named a control, 0 invented a number, 2 pointed at nothing.
Per app (control list): Paint 4 of 6, Control Panel 6 of 6, Edge 6 of 6. Screenshot only: Paint 0 of 6 (its toolbar is small icons), Control Panel 5 of 6, Edge 4 of 6.

**Two honest cautions.**
1. The control-list route's "0 px" is true by construction: Windows is both the answer and the ground truth. What the table really shows is whether the model **chose the right control from the list**, which it did 16 times out of 18. The question names the control ("Where is the Save button?"), which makes matching easy; a vaguer question ("how do I save?") is harder and is not measured.
2. n is small (18), one model, one day, three apps. Calculator was skipped: Windows exposes only 3 of its controls, so there were too few fair targets (a reminder that some modern apps expose little to UI Automation; the screenshot route remains the fallback for them).

**A benefit nobody asked for: half the time.** The control-list route needs no close-up second model call, so the median question took 4.0 s instead of 8.4 s.

**Negative control.** Shifting every answer by 60 px (a deliberate error) drops the control-list hit rate to 0% with a median miss of 85 px, so the scoring can tell a right answer from a wrong one.

**Not verified.** Vaguer questions; apps with partial accessibility trees (browsers other than Edge, Electron apps); word-level highlighting (`[HIGHLIGHT]`) accuracy, which this test does not exercise; a second monitor.

**Files.** `docs/measurements/realapp-uia-vs-screenshot.json` (numbers and control names only, no screenshots), `realapp-latest.json`, `realapp-NEGATIVE-CONTROL.json`.

## Phase 14 - Glass look and the Siri-style edge light (issues #12 and #13)

**Honest scope first.** Apple's "Liquid Glass" bends the light behind it (refraction). Windows and Electron cannot do that. What is built is a close approximation in the same spirit: translucent windows with Windows' own acrylic blur of whatever is behind them, layered gradients, a bright top edge, and a soft light around the screen edge that follows what AltFun is doing.

**Glass panel and answer pop-up (#12).**
- Windows 11 22H2 (build 22621) and later: the windows get Electron's `backgroundMaterial: "acrylic"` with a transparent background; main tells the page `?glass=1` and the page switches its glass styling on. Anything older keeps the solid dark background it always had (the decision is a pure function with tests: build numbers 22621 and up, never Windows 10, never off Windows, garbage means no).
- Cards get a gradient fill, a one-pixel bright top edge and a soft shadow; inputs are darker wells; the primary button is a lit gradient.
- While an answer is being prepared or written, a thin multicolour light moves along the top of the pop-up (it stops for people who asked their system for reduced motion).
- Seen, not just coded: I rendered the real built panel and pop-up pages with acrylic in a scratch window and looked at the picture of those two windows (the capture was cropped to them and deleted).

**Edge light (#13).**
- A very large colour wheel rotates behind a mask that shows only the screen edges; colours depend on state (listening: green to blue, thinking: purple and pink, speaking: blue, purple and pink). Only the rotation uses the graphics card's compositor.
- Brightness is a pure function (`auraTarget`): off when idle, paused, or on a monitor the cursor is not on; while listening it follows your voice (calm glow when quiet, full when loud); thinking steady, speaking gentler. It eases toward the target so it fades instead of flickering.
- Click-through and hidden from screen capture like the rest of the overlay.

**Measured cost on this machine** (integrated graphics, 1536x864 at 125%, the self-test's own windows only): everything AltFun runs, in percent of one CPU core: edge light off 5.9%; listening 8.8%; thinking 7.7%. So the light costs about 2 to 3% of one core, nearly all of it in the GPU process. Not measured: a 4K display, a discrete GPU, battery impact.

**Tested.** 7 new tests (535 total): acrylic decision and window options; edge-light brightness for every state, clamping of odd levels, easing settles exactly. The look itself is judged by eye (pictures inspected), not by tests.

**Not verified.** The pop-up's glass on Windows 10 / older Windows 11 (fallback path is simple but not seen on that hardware), 4K, and whether people find the edge light too strong: it is the first thing to tone down if so (one constant in the mask).
