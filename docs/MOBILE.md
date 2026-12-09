# SquatchFlow mobile (Capacitor)

Step-by-step for Muse on a Mac. Wraps the existing Nuxt web app for TestFlight and Play internal testing. **Sign-in only** in the native apps — no Subscribe buttons, no billing checkout, no links out to buy (Apple 3.1.3(b) / Play equivalent). Subscriptions stay on the web (Stripe).

Push notifications (APNs / FCM) are **out of scope** for the Capacitor wrap PR. Treat them as a follow-up issue after TestFlight smoke passes.

App id: `com.squatchflow.app` · App name: `SquatchFlow` · Domain for deep links: `app.squatchflow.com`

## Prerequisites (Mac)

- Node **24+** (repo `.nvmrc` is `24`; Capacitor CLI 9 requires it). `nvm use` from the repo root.
- Xcode (latest stable) + CocoaPods (`sudo gem install cocoapods` or Homebrew).
- Android Studio + Android SDK (for Play builds).
- Apple Developer account (Individual is fine). Enrollment and identity verification are Andrew’s steps.
- Google Play Console account ($25 one-time) — after Apple is moving.

Never commit signing certs, provisioning profiles, keystores, `google-services.json`, or `GoogleService-Info.plist`. They are gitignored.

## One-time clone and install

```bash
git clone git@github.com:andrewwhite7/quote-master.git
cd quote-master
git checkout <this-pr-branch>   # or dev after merge
nvm use
npm install
```

Pull env for a generate that can talk to the **dev** Supabase project (QA Sandbox only — never production keys in a TestFlight debug build unless Andrew says so):

```bash
npm run env:pull
```

## Build the web bundle and sync native projects

`webDir` is Nuxt’s static output (`.output/public` from `nuxt generate`).

```bash
npm run cap:sync
# same as: npm run generate && npx cap sync
```

Open the native IDEs:

```bash
npm run cap:ios       # generate + sync + open Xcode
npm run cap:android   # generate + sync + open Android Studio
```

After any web change: `npm run cap:sync` again before archiving.

## iOS — signing, archive, TestFlight

1. Open `ios/App/App.xcworkspace` (CocoaPods) via `npm run cap:ios` or Xcode.
2. Select the **App** target → **Signing & Capabilities**.
3. Check **Automatically manage signing**.
4. Team: pick Andrew’s Apple Developer team in the Xcode UI. For CLI archives you may pass `APPLE_TEAM_ID` into `xcodebuild` / `DEVELOPMENT_TEAM` locally — **do not commit a real Team ID** into `project.pbxproj`.
5. Bundle Identifier must stay `com.squatchflow.app`.
6. Confirm **Associated Domains** includes `applinks:app.squatchflow.com` (checked into `ios/App/App/App.entitlements`).
7. Product → Destination → **Any iOS Device (arm64)**.
8. Product → **Archive**.
9. Organizer → Distribute App → **App Store Connect** → Upload.
10. In App Store Connect: create the app if needed, enable **TestFlight**, add internal testers, wait for processing.

### Store console steps that stay manual (iOS)

- Apple Developer enrollment / identity verification on Andrew’s iPhone.
- Creating the App Store Connect record, screenshots, privacy policy URL, age rating, export compliance answers.
- Adding TestFlight testers and submitting for external TestFlight review (if used).
- Final App Store submission and Andrew’s “OK to ship” after Muse QA.

## Android — bundle and internal testing

1. `npm run cap:android` (or open `android/` in Android Studio).
2. Let Gradle sync. Install SDK packages Android Studio prompts for.
3. Create a **upload keystore** locally (never commit it):

   ```bash
   keytool -genkey -v -keystore squatchflow-upload.keystore -alias squatchflow -keyalg RSA -keysize 2048 -validity 10000
   ```

4. Configure signing in Android Studio (or a local `keystore.properties` that stays untracked).
5. Build → Generate Signed Bundle / APK → **Android App Bundle**.
6. Play Console → Create app → **Internal testing** track → upload the `.aab` → add testers.

### Store console steps that stay manual (Android)

- Play developer account payment and identity.
- Store listing (icon, feature graphic, screenshots, short/full description).
- Content rating questionnaire, target audience, Data safety form.
- Promoting from internal → closed → production (only after Muse QA + Andrew OK).

## Deep links (host these on the website)

Native projects already declare Associated Domains / App Links for `app.squatchflow.com`. Apple and Google also need association files on the **HTTPS** site. **Do not change `vercel.json` in the Capacitor PR** — host these through whatever production static/hosting path Andrew already uses, or a follow-up that only adds the well-known files.

### `https://app.squatchflow.com/.well-known/apple-app-site-association`

No file extension. Serve as `application/json`. Replace `TEAMID` with the Apple Team ID / App ID Prefix (from developer.apple.com → Identifiers). Prefer reading Team ID from the Apple account at host time — do not commit a real Team ID if it is treated as sensitive; a placeholder is fine in docs.

```json
{
  "applinks": {
    "apps": [],
    "details": [
      {
        "appID": "TEAMID.com.squatchflow.app",
        "paths": ["*"]
      }
    ]
  }
}
```

### `https://app.squatchflow.com/.well-known/assetlinks.json`

Replace the fingerprint with the **Play App Signing** cert SHA-256 (Play Console → App integrity) and/or the upload key fingerprint:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.squatchflow.app",
      "sha256_cert_fingerprints": ["AA:BB:CC:…REPLACE_ME…"]
    }
  }
]
```

Validate with Apple’s AASA validator and Google’s Statement List Generator / tester.

## Purchase UI gate (for billing PR #239)

Central helpers (web behavior unchanged):

- `isNativeApp()` / `purchaseUiAllowed()` in `app/utils/nativeApp.ts`
- `usePurchaseUi()` composable for templates
- Middleware `native-purchase.global.ts` keeps purchase-shaped routes on `/billing` when native
- `app/pages/billing.vue` on native shows only “Manage your subscription on the web” (**no** link or button). On the web this PR’s stub redirects home; #239 replaces the web half with Subscribe / portal UI and **must keep** the native `!purchaseUiAllowed` branch (or equivalent).

When wiring Subscribe / Manage billing in #239:

1. Wrap every Subscribe / Manage billing / Checkout button with `v-if="purchaseUiAllowed"` (or `usePurchaseUi()`).
2. Keep `/billing` reachable for locked companies (your existing gate), but if `!purchaseUiAllowed()` render the neutral message only — never Stripe Checkout or the Customer Portal from the native shell.
3. Do not add a second ad-hoc `Capacitor.isNativePlatform()` check.

## QA reminder

- Test only in the **QA Sandbox** company on https://dev.squatchflow.com (or a claimed qa/qa2 slot). Never https://app.squatchflow.com for QA.
- Smoke: sign in via `/qa-login` on the host that has QA login enabled, Today, Quotes, open a quote, add a job photo offline, confirm it survives restart.
- Native `/billing` must show only “Manage your subscription on the web” with no purchase CTA.

## Follow-ups (not this PR)

- Push notifications (APNs + FCM) for job/quote events.
- Hosting the `.well-known` association files on production (if not already done).
- Store listing assets and USPTO trademark check (epic #236).
