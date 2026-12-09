import type { CapacitorConfig } from '@capacitor/cli'

// Static Nuxt output from `npm run generate` (Nuxt 4 → .output/public).
// Never commit signing secrets, keystores, or Google/Apple service plists.
// Apple Team ID is set in Xcode (or via APPLE_TEAM_ID locally) — not here.
const config: CapacitorConfig = {
  appId: 'com.squatchflow.app',
  appName: 'SquatchFlow',
  webDir: '.output/public',
  server: {
    // Local bundled assets only. Do not set server.url in committed config.
    androidScheme: 'https',
  },
  ios: {
    // Associated Domains are also declared in ios/App/App/App.entitlements.
    // Replace TEAMID in docs/MOBILE.md when hosting apple-app-site-association.
    contentInset: 'automatic',
  },
  plugins: {
    // Push notifications (APNs/FCM) are a follow-up — not in this PR.
  },
}

export default config
