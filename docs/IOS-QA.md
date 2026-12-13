# iOS QA

## iOS Simulator smoke test

Playwright and the QA bots run in desktop browsers. They do not exercise the Capacitor iOS wrapper (`Info.plist` permissions, WKWebView behavior, launch crashes). The iOS Simulator smoke test covers that gap.

### What it checks

`.maestro/smoke.yaml`, run by `scripts/ios-sim-smoke.sh`:

1. The unsigned Debug app builds for `iphonesimulator`.
2. It installs, launches, and is still running after 5 seconds (no launch crash).
3. The WKWebView renders the login screen ("Sign in to continue", "Work email", "Email me a sign-in code"). A blank WebView fails.
4. Screenshots are saved to `ios-smoke-out/`.

It is unauthenticated on purpose: no credentials, no secrets, and it never touches a company. The shell loads `https://dev.squatchflow.com`. The script refuses any host other than dev, `qa`, or `qa2`. Never point it at `app.squatchflow.com`.

### CI

Workflow: `docs/ci/ios-simulator-smoke.workflow.yml` on `macos-26`. **Copy it to `.github/workflows/ios-simulator-smoke.yml` to activate it** (the bot that wrote it cannot push workflow files). It runs on pull requests into `dev` that touch `ios/`, `capacitor.config.*`, or `package.json` (also the lockfile, the script, and `.maestro/`), and by hand from Actions → iOS Simulator smoke → Run workflow.

The job is **report-only** (`continue-on-error: true`). Once it is stable on `dev`, drop that line and make the check required for `ios/` changes. The `ios-simulator-smoke` artifact holds the screenshots and Maestro report on pass and on fail.

### Run it locally (Mac)

You need Xcode with an iPhone simulator runtime, Node (see `.nvmrc`), Java 17+, `jq`, and Maestro:

```bash
curl -fsSL "https://get.maestro.mobile.dev" | bash
npm ci
scripts/ios-sim-smoke.sh
```

Output lands in `ios-smoke-out/` (gitignored). Useful variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `CAP_SERVER_URL` | `https://dev.squatchflow.com` | Host the shell loads. Only dev, `qa`, `qa2`. |
| `SIM_UDID` | newest available iPhone | Simulator to use (`xcrun simctl list devices`). |
| `SKIP_SYNC` | `0` | `1` skips `npm run generate` and `cap sync` when already synced. |
| `SMOKE_OUT_DIR` | `./ios-smoke-out` | Screenshot and report folder. |

### Not covered yet

Signed-in flows (Sandbox login) and native permission prompts such as dictation. They need QA Sandbox credentials wired in as secrets that PRs from forks cannot read, so they are a follow-up. Use the TestFlight checklist below for those.

## TestFlight Real-Device Smoke Checklist

Run on a **physical iPhone** from TestFlight (simulators and desktop browsers can't show mic, camera or permission problems). Use the QA Sandbox company on https://dev.squatchflow.com only. Never real company data, never app.squatchflow.com.

**Mic dictation** (same Dictate button on a quote’s Note to customer, a warranty note, and Settings → bio)
- [ ] Open a quote and tap Dictate on Note to customer. First run asks for microphone and speech permission once.
- [ ] Say a sentence, then tap Stop. Those words appear in the note, and the mic closes (orange dot gone).
- [ ] Tap Dictate, say nothing, tap Stop. The note is unchanged and a message says why. Expect one of:
  - "The microphone isn't picking up sound. Close other apps using the mic (or screen recording) and try again." `(native: no-audio, ...)`
  - "Didn't catch that. Try again." `(native: no-transcript, ...)`
  - a specific message for a plugin error, with its code.
- [ ] If words do not appear, screenshot the red message. It ends with a trace like `(native: no-transcript, audio 0.00, partials 0, states started>stopped)`. Post the screenshot on the issue with the build number. `audio` is the loudest mic level seen (0 to 1), `partials` is how many recognizer results arrived, `states` is the plugin's listening-state order, and `err` (when present) is the last plugin error code. The same line is in the Xcode console as "Native dictation trace".
- [ ] Deny the prompt: tapping Dictate shows a message that points at Settings > SquatchFlow, with a native code.
- [ ] Settings > SquatchFlow: turn Microphone and Speech Recognition back on. Dictation works again.
- [ ] Start dictating, then background the app (home or app switcher). The mic closes.

**Camera and photos**
- [ ] Take a photo and attach it to a job. First run shows the camera prompt.
- [ ] Attach an existing photo from the library. First run shows the photos prompt.

**Offline**
- [ ] Airplane mode on: create a job or quote. It saves locally.
- [ ] Airplane mode off: it syncs, with no duplicates.

**Account and payments**
- [ ] Sign in with Apple works and lands in the right company.
- [ ] No Subscribe or billing buttons appear in the native app (sign-in only).
- [ ] Customer payment (card or link) flow works in the sandbox.

Record the build number, the iPhone model and iOS version, and any failures on the issue.
