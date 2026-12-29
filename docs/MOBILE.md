# SquatchFlow mobile (Capacitor)

Step-by-step for Muse on a Mac. Wraps the existing Nuxt web app for TestFlight and Play internal testing. **Sign-in and account setup only** in the native apps — no Subscribe buttons, no billing checkout, no links out to buy (Apple 3.1.3(c) enterprise / B2B services, purchased by the organization outside the app, and the Play equivalent). Subscriptions stay on the web (Stripe).

Push notifications (APNs / FCM) are **out of scope** for the Capacitor wrap PR. Treat them as a follow-up issue after TestFlight smoke passes.

App id: `com.squatchflow.app` · App name: `SquatchFlow` · Domain for deep links: `app.squatchflow.com`

Real-device test list: [TestFlight Real-Device Smoke Checklist](IOS-QA.md).

## How the shell loads the app (`server.url`)

The native shell does **not** run a bundled static SPA against `capacitor://localhost`. It loads the **hosted** web app via Capacitor `server.url`, chosen at sync/build time:

| Build | `CAP_SERVER_URL` |
| --- | --- |
| TestFlight / internal QA | `https://dev.squatchflow.com` |
| Store / production | `https://app.squatchflow.com` |

Optional QA slots: `https://qa.squatchflow.com` or `https://qa2.squatchflow.com` when that PR claimed the slot.

Because the WebView origin is the real HTTPS host:

- Relative `/api/…` calls hit Nitro on Vercel (no CORS / apiBase hacks).
- Invite links and `location.origin` stay on squatchflow.com.
- `isNativeApp()` still uses `Capacitor.isNativePlatform()` (not origin), so the purchase-UI gate works while the page is the hosted site.

`webDir` (`.output/public` from `nuxt generate`) remains required by Capacitor as a local fallback; the live UI comes from `server.url`.

### Scripts

```bash
npm run cap:sync:dev    # CAP_SERVER_URL=https://dev.squatchflow.com
npm run cap:sync:prod   # CAP_SERVER_URL=https://app.squatchflow.com
npm run cap:ios         # sync:dev + open Xcode
npm run cap:android     # sync:dev + open Android Studio
```

Or: `CAP_SERVER_URL=https://dev.squatchflow.com npm run cap:sync`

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

## Build / sync / open

```bash
npm run cap:sync:dev
npm run cap:ios       # or: npm run cap:android
```

After any Capacitor config or plugin change: sync again before archiving. Web deploys to `dev` / `app` update what the shell shows without a new store build (the shell still needs a store update when native config or plugins change).

## Google sign-in (native)

Google blocks OAuth inside the Capacitor WebView (`disallowed_useragent`). On native, **Continue with Google** opens the **system browser** (`@capacitor/browser`) and returns via:

`com.squatchflow.app://confirm?…`

That custom scheme is registered in iOS `Info.plist` and Android `AndroidManifest.xml`. `deepLinks.client.ts` routes it to `/confirm`, which already exchanges the auth code.

**Manual (Supabase dashboard, dev project for TestFlight):** Authentication → URL Configuration → Redirect URLs, add:

- `com.squatchflow.app://confirm`
- `com.squatchflow.app://confirm/**`

Do not paste secrets. Email sign-in codes work without this step.

## Sign in with Apple (App Store Guideline 4.8)

**Continue with Apple** sits next to Google on the login screen. Web uses Supabase's Apple OAuth redirect to `/confirm`. Native iOS uses `@capgo/capacitor-social-login` for the system sheet, then `supabase.auth.signInWithIdToken({ provider: 'apple', token, nonce })`. The plugin gets the SHA-256 of the nonce; Supabase gets the raw nonce (`app/utils/appleSignIn.ts`). The `com.apple.developer.applesignin` entitlement is in `App.entitlements`.

After pulling this change run `npm run cap:sync:dev` so Capacitor adds the plugin to `CapApp-SPM/Package.swift`.

**Feature flag:** the button is hidden unless `NUXT_PUBLIC_APPLE_SIGN_IN=true` (`runtimeConfig.public.appleSignIn`, off by default). Set it per environment (Vercel env, and in the shell before the native build, since the native bundle bakes it in) only after the Apple provider is enabled in Supabase for that environment.

**Manual (dashboards only, never in the repo):**

- Apple Developer: enable Sign in with Apple on the App ID; create the Services ID (web) and the Sign in with Apple key.
- Supabase (dev first, then prod): Authentication → Providers → Apple. Add the Services ID and the iOS bundle ID `com.squatchflow.app` as authorized client IDs, and the generated secret.

## iOS — signing, archive, TestFlight

1. Open via `npm run cap:ios` (or `ios/App/App.xcodeproj`).
2. Select the **App** target → **Signing & Capabilities**.
3. Check **Automatically manage signing**.
4. Team: pick Andrew’s Apple Developer team in the Xcode UI. For CLI archives you may pass `APPLE_TEAM_ID` into `xcodebuild` locally — **do not commit a real Team ID** into `project.pbxproj`.
5. Bundle Identifier must stay `com.squatchflow.app`.
6. Confirm **Associated Domains** includes `applinks:app.squatchflow.com` (`ios/App/App/App.entitlements`).
7. Product → Destination → **Any iOS Device (arm64)**.
8. Product → **Archive**.
9. Organizer → Distribute App → **App Store Connect** → Upload.
10. In App Store Connect: create the app if needed, enable **TestFlight**, add internal testers, wait for processing.

For a **production** store archive, sync with `npm run cap:sync:prod` before opening Xcode.

### Store console steps that stay manual (iOS)

- Apple Developer enrollment / identity verification on Andrew’s iPhone.
- Creating the App Store Connect record, screenshots, privacy policy URL, age rating, export compliance answers.
- Adding TestFlight testers and submitting for external TestFlight review (if used).
- Final App Store submission and Andrew’s “OK to ship” after Muse QA.
- Supabase redirect URL for `com.squatchflow.app://confirm` (above).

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

Use `npm run cap:sync:prod` before a production Play upload.

### Store console steps that stay manual (Android)

- Play developer account payment and identity.
- Store listing (icon, feature graphic, screenshots, short/full description).
- Content rating questionnaire, target audience, Data safety form.
- Promoting from internal → closed → production (only after Muse QA + Andrew OK).

## Deep links (host these on the website)

Native projects declare Associated Domains / App Links for `app.squatchflow.com` (staff paths only). Apple and Google also need association files on the **HTTPS** site. **Do not change `vercel.json` in the Capacitor PR** — host these through the existing production path, or a follow-up that only adds the well-known files.

### `https://app.squatchflow.com/.well-known/apple-app-site-association`

No file extension. Serve as `application/json`. Replace `TEAMID` with the Apple Team ID / App ID Prefix. Prefer reading Team ID from the Apple account at host time — do not commit a real Team ID.

Exclude customer paths so `/pay`, `/view`, and `/s/` stay in Safari:

```json
{
  "applinks": {
    "apps": [],
    "details": [
      {
        "appID": "TEAMID.com.squatchflow.app",
        "paths": [
          "NOT /pay/*",
          "NOT /view",
          "NOT /view/*",
          "NOT /s/*",
          "NOT /sms-privacy",
          "NOT /sms-privacy/*",
          "NOT /privacy",
          "*"
        ]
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

- `isNativeApp()` / `purchaseUiAllowed()` in `app/utils/nativeApp.ts` (`Capacitor.isNativePlatform()`)
- `usePurchaseUi()` composable for templates
- Middleware `native-purchase.global.ts` keeps purchase-shaped routes on `/billing` when native
- `app/pages/billing.vue` on native, and only when the company’s plan is inactive, shows a status message: the SquatchFlow plan is inactive and an account owner can manage it from the SquatchFlow website. No link, no URL, no price. **Check again** re-reads billing status. The Capacitor App `resume` event does the same check. **Sign out** uses the same unsynced-changes confirm as Settings. An active plan, or a status read that fails before any lock is known, returns home. On the web this stub still redirects home; #239 replaces the web half with Subscribe / portal UI and **must keep** the native branch free of purchase links.

When wiring Subscribe / Manage billing in #239: wrap buttons with `v-if="purchaseUiAllowed"` and keep the native `/billing` message branch.

## QA reminder (native)

- Test only in the **QA Sandbox** company. Shell → `https://dev.squatchflow.com` via `cap:sync:dev`. Never use production data; never point a TestFlight QA build at production unless Andrew says so.
- Sign in with the **email code** for the QA Sandbox account (or Google via the system browser after the Supabase redirect URL is added). `/qa-login` is a server route on the hosted site — it works when `server.url` points at a host that has QA login enabled (dev), same as the browser.
- Smoke: Today, Quotes, open a quote, add a job photo offline, confirm it survives restart; **kill the app, relaunch offline, confirm still signed in** (cookie/session persistence in the WebView).
- Native `/billing` for an inactive plan shows that status only: no purchase link, no URL, no price. Check again and Sign out are the actions. Settings on native does not show “You have the latest version” or an empty server build.
- Confirm customer links (`/pay/…`) open in the browser, not the staff app.

## Status bar and safe area

The web app already pads with `env(safe-area-inset-top)` (`viewport-fit=cover` in `nuxt.config.ts`). The native shell uses that as the only top inset:

- `ios.contentInset` is `never`. `automatic` would inset the web view again and double the navy header padding.
- `@capacitor/status-bar` overlays the web view (`overlaysWebView: true`) with light icons (`DARK` style) on the navy header `#1B3A5C`. Android `MainActivity` already enables edge-to-edge, so overlay-on matches that instead of adding a second inset.

Do not set `contentInset` back to `automatic` while the CSS safe-area padding stays.

## Tap to Pay on iPhone

In-person card payments use Stripe Terminal (`@capacitor-community/stripe-terminal`) with the iPhone as the reader. The web charge screen shows **Tap to Pay** only inside the native iOS app on a supported iPhone. Safari, desktop, and Android keep the existing card form and pay link.

The native shell still loads the hosted web app. After pulling a Tap to Pay change, run `npm run cap:sync:dev` on a Mac, then archive a new TestFlight build. Web deploys alone cannot add the Terminal SDK or the Apple entitlement.

Payments are direct charges on the shop’s connected Stripe account. The server creates the connection token, Terminal Location, and `card_present` PaymentIntent. The invoice is marked paid by the same `record_stripe_payment` path as Checkout (webhook `payment_intent.succeeded`, with a status poll as backup). Use Stripe test mode only.

Apple must grant `com.apple.developer.proximity-reader.payment.acceptance` for team `HV8MJRTN8R` before a signed device build can take a real tap. **Do not add that key to `App.entitlements` until Apple approves Case-ID 24067428.** Adding it earlier makes every TestFlight and App Store archive fail to sign. After approval, add:

```xml
<key>com.apple.developer.proximity-reader.payment.acceptance</key>
<true/>
```

Then regenerate the development and App Store profiles. See the Tap to Pay pull request for the portal checklist.

## Follow-ups (not this PR)

- Push notifications (APNs + FCM) for job/quote events.
- Hosting the `.well-known` association files on production (if not already done).
- Store listing assets and USPTO trademark check (epic #236).
- If offline relaunch drops the session, switch the native Supabase client to localStorage-backed auth storage.
