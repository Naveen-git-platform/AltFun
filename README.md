# AltFun

An AI buddy that lives next to your cursor on Windows. Talk (or type), and it looks at your screen, answers out loud,
and flies a small blue pointer to the button or menu it's talking about.

It runs on **Google AI Studio (Gemini)** and/or **OpenRouter** only.

AltFun is an independent implementation of the idea in [farzaa/clicky](https://github.com/farzaa/clicky) (macOS, MIT),
built from a reverse-engineering pass over that code ([docs/REVERSE_ENGINEERING.md](docs/REVERSE_ENGINEERING.md)).
How it was built, step by step, is in [docs/BUILD_JOURNAL.md](docs/BUILD_JOURNAL.md); how it works is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and the interview PDF in `docs/`.

## Check your machine first (no API key needed)

```powershell
npm install
npm run doctor
```

`doctor` proves the tools work on *this* PC before you spend time on keys: screen capture, capture-exclusion of AltFun's
own windows, overlay windows, the global hotkey, microphone access, the real recording pipeline, audio playback, the
Windows fallback voice, reachability of Google and OpenRouter, and OpenRouter's public vision-model catalog. Missing keys
show as warnings, not failures. Exit code is non-zero only if something the app needs is broken.

## Run it

```powershell
copy .env.example .env      # then add GEMINI_API_KEY (and/or OPENROUTER_API_KEY)
npm start
```

A blue pointer appears next to your cursor and a tray icon appears. Click the tray icon for the panel.

**Changing the shortcuts:** the panel's **Shortcuts** card lists Talk, Circle and ask, and Pause / resume (off until you choose one). Press **Change**, hold the keys you want, let go. Changes apply at once and are remembered. AltFun only watches the keyboard, so it refuses shortcuts that would fire while you type or clash with other programs: anything with the Windows key, Alt+Tab, Alt+F4, a typing key without Alt (so `Ctrl+C` and `D` are refused, `Alt+D` and `Ctrl+Alt+D` are fine), modifier-only shortcuts other than Alt or Ctrl+Alt, and two features on the same keys. Function keys may be used alone. A shortcut chosen in the panel wins over `ALTFUN_HOLD_KEYS` / `ALTFUN_ASK_KEYS`.

**Adding a key without editing files:** open the panel and paste a key into the **Google AI Studio** (and, optionally, **OpenRouter**) box, then press Save. AltFun asks the provider whether it accepts the key (a wrong key is not saved), then stores it **encrypted by Windows for your account only** (`keys.bin` in AltFun's data folder, never plain text). A key set as an environment variable or in `.env` still wins over a saved one. If Windows cannot encrypt for your account, AltFun refuses to save and tells you to use `.env` instead.

- **Talk (hold):** hold `Alt`, speak, release to send. Needs `GEMINI_API_KEY`. Holding briefly (under about a third of a second) or using Alt for anything else (Alt+Tab, menus) does nothing.
- **Talk (hands-free):** double-tap `Alt` to start recording without holding anything; double-tap again to send.
- **Circle something and ask:** hold `Alt+Space`, draw a circle (or any loop, underline or squiggle) around the thing you have a doubt about with your mouse, then release. A small pop-up appears next to it with the answer: an explanation, the fix for an error, or, if you circled an email or message, a **reply you can paste**. Say a question while you circle ("say no politely", "what does this error mean?") or say nothing. **Copy** puts the answer on the clipboard; **Close**, the X or **Esc** dismisses it. Press Esc while circling to cancel.
- **Privacy of the circled area:** only the circled cutout is sent to the model (not your whole screen). The screenshot and the cutout live **in memory only, are never saved to a file**, and are zeroed as soon as the answer is produced (or fails, or you cancel). The pop-up keeps only the answer text and forgets it on close. Circled questions are not added to the conversation memory. A test fails if screenshot code ever gains a file-writing call.
- **Pause:** the **Pause** button in the panel (or the tray menu) makes AltFun fully inert: no recording, no buddy, no reaction to keys or typed questions. **Resume** brings it back. It remembers being paused across restarts.
- **About Fn+Alt:** laptop `Fn` keys are handled by the keyboard firmware and almost never reach Windows, so Fn+Alt arrives as plain Alt. Run `npm run keyprobe`, press your keys, and it prints exactly what Windows sees. If Fn shows up as its own key, set `ALTFUN_HOLD_KEYS` to include it.
- **Type:** use the panel's text box.
- **Provider:** pick Gemini or OpenRouter in the panel; for OpenRouter choose a vision-capable model from the list.
- **Voice out:** Gemini TTS when a Gemini key is set; otherwise (or on any failure) the Windows system voice.

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Chat, voice input and voice output |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Chat through OpenRouter (voice still needs Gemini) |
| `CHAT_PROVIDER` | `gemini` (default) or `openrouter`; the panel overrides it |
| `GEMINI_API_STYLE` | `interactions` (default, per Google's current docs) or `generateContent` |
| `GEMINI_CHAT_MODEL`, `GEMINI_TRANSCRIBE_MODEL`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE` | Model IDs |
| `ALTFUN_HOLD_KEYS` | Keys to hold to talk. Default `Alt`. Examples: `Ctrl+Alt`, `Alt+F9`, `vk:0x5A` (find codes with `npm run keyprobe`) |
| `ALTFUN_ASK_KEYS` | Keys held to circle and ask. Default `Alt+Space`. Alt+Space is normally Windows' window-menu shortcut, so AltFun installs a tiny keyboard hook that swallows **only Space while Alt is held** (it records nothing). Choose e.g. `Alt+Q` to avoid any hook |
| `ALTFUN_HOTKEY` | Fallback toggle shortcut, used only if the keyboard reader can't start. Default `Control+Alt+W` |

## After you add a key

```powershell
npm run doctor -- --live            # validates keys with read-only calls (no tokens billed)
npm run doctor -- --live --spend    # one tiny real call per capability: chat, and a speak-then-transcribe round trip
```

If a model ID or API style is wrong for your key, the report says which and what to change.

## Develop

```powershell
npm test            # 422 unit and contract tests
npm run typecheck
npm run selftest    # real desktop: capture, overlay flight, and drives the panel (incl. Pause) through real IPC
npm run keyprobe    # prints the keys Windows reports, to see what your Fn+Alt really sends
npm run asktest     # LIVE end-to-end test of circle-to-ask (real keys, cursor, capture, model); leave the mouse alone for ~10 s
npm run pointtest   # LIVE: how close the arrow lands on a made-up page with known positions (uses your Gemini quota)
npm run realapptest -- --dry=1   # lists the controls of real apps locally; sends nothing. Without --dry it screenshots them (quota!)
npm run displaytest # prints what Windows reports for every monitor and flies the arrow across each one
npm run voicetest   # LIVE spoken test through your microphone (about 4 minutes; it presses Alt for you; add --auto=1 for a no-speech timing run)
```

## Status - what is and isn't verified

Verified on the dev machine (Windows 11, one 1536x864 @125% display): typecheck; 516 tests; `npm run doctor`
(offline: 17 passed, 0 warnings, 0 failed); `npm run selftest` (including the panel switching to OpenRouter and
listing 8 free / 327 paid vision models from OpenRouter's live public catalog).

**Verified live with real keys:** `npm run doctor -- --live --spend` passed a streamed Gemini chat, a Gemini text-to-speech then
speech-to-text round trip (it heard "testing one two three" back) and an OpenRouter chat on a free vision model.

**Pointing (measured, `npm run pointtest`, one model, one day):** on a made-up page with known element positions the arrow lands on the target **90%** of the time with a median error of 1 px (41 targets; the first answer alone gets 68%, and the old pixel-coordinate method got about 2%). Words in paragraphs are still weak (only 10 measured). A pointing reply takes about 7 s to place the arrow because it is two model calls.

**Pointing on real apps (measured, `npm run realapptest`, 18 questions in Paint, Control Panel and Edge, one model, one day):** with Windows' control list the arrow landed on the right control **89%** of the time (16 of 18 answers used the exact route, none invented a control number, 2 pointed at nothing); the screenshot-only route got **50%** (median miss 5 px, 90th percentile 687 px). The control-list route was also about twice as fast (median 4.0 s against 8.4 s per question, because it needs no close-up second look). Read this with care: the "0 px" for the control-list route is by construction (Windows is also the ground truth), so the number really measures whether the model picks the right control from the list, and the questions name the control literally. Calculator was skipped (Windows exposes only 3 of its controls). Negative control: shifting every answer by 60 px drops the hit rate to 0%.

**Microphone (measured with a real spoken test, `npm run voicetest`):** with the cue given once the mic is live, 4 of 6 phrases were transcribed perfectly, 1 had one wrong word, 1 came back empty; hands-free (double-tap to start and end) was perfect; a quick tap and a silent hold are correctly ignored. **Start-up delay (fixed in issue #3):** press to first audio took a median of 1.76 s (1.31 to 2.20 s, 7 presses with pauses of 3 to 20 s) and now takes a median of 0.62 s (0.57 to 0.78 s, same schedule). The accuracy numbers in this paragraph were measured before that change. One speaker, one laptop microphone, six phrases.

**Multi-monitor:** the logic is tested for six layouts (monitor left/right/above, portrait, mixed scaling, 4K at 200%), and that testing found and fixed a real bug. It has **not** been tried on a real second monitor: run `npm run displaytest` when you have one.

**Not verified:** pointing accuracy on real apps (the run hit the free Gemini quota of 500 requests a day and has to be repeated), and multi-monitor on real hardware. Gemini's `gemini-3.8-flash` returned HTTP 503 (overloaded) during testing, so the default chat model is
`gemini-3.5-flash-lite` (about 4 s in the live test; `gemini-3.6-flash` took about 20 s). A typical spoken question takes roughly 11 s from letting go of the key to hearing the answer.

Known limits: the hold key must be a clean Alt (Alt used with another key is ignored on purpose); the overlay can't draw over exclusive-fullscreen games; no auto-update.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for attribution to Clicky.
