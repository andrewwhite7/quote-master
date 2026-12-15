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

**Mic dictation** (same Dictate button on a quote’s Note to customer, a warranty note, and Settings → bio). The app records audio and the server turns it into text (issues #281, #323). Needs `OPENAI_API_KEY` set on the environment being tested; without it the button shows "Dictation isn’t configured".
- [ ] Open a quote and tap Dictate on Note to customer. First run shows the iOS microphone prompt once. Allow it.
- [ ] While recording the button is a red stop square and shows "Recording 0:05" counting up.
- [ ] Say a sentence, tap Stop. "Transcribing..." shows, then the words are added after what was already in the note. The orange mic dot is gone.
- [ ] Tap Dictate, say nothing for a few seconds, tap Stop. "Didn’t hear anything. Try again." shows.
- [ ] Deny the prompt (or turn Microphone off in Settings > SquatchFlow): tapping Dictate shows "Allow the microphone in Settings > SquatchFlow." Turn it back on and dictation works again.
- [ ] Airplane mode on, record, Stop: "Couldn’t transcribe. Check your connection and try again." The note is unchanged.
- [ ] Start recording, then background the app (home or app switcher). The mic closes, nothing is uploaded, and no text is added.
- [ ] Record for two minutes: it stops by itself with "Stopped at two minutes." and still transcribes.
- [ ] If tapping Dictate never shows the iOS mic prompt or errors straight away, report it: the in-app web view recording (`getUserMedia`) is the one thing a desktop test can’t prove, and a Capacitor recorder plugin plus a new TestFlight build would be the fallback.

**Camera and photos**
- [ ] Take a photo and attach it to a job. First run shows the camera prompt.
- [ ] Attach an existing photo from the library. First run shows the photos prompt.

**Offline**
- [ ] Airplane mode on: create a job or quote. It saves locally.
- [ ] Airplane mode off: it syncs, with no duplicates.

**Account and payments**
- [ ] Sign in with Apple works and lands in the right company.
- [ ] No Subscribe or billing buttons appear in the native app (account setup is allowed).
- [ ] Customer payment (card or link) flow works in the sandbox.

Record the build number, the iPhone model and iOS version, and any failures on the issue.
