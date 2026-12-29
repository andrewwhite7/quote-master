import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Native shell loads the hosted SquatchFlow web app (server.url), so relative
 * /api calls, invite links, and OAuth redirects keep working with no CORS hacks.
 *
 * Build-time (no secrets):
 *   CAP_SERVER_URL=https://dev.squatchflow.com   # TestFlight / internal
 *   CAP_SERVER_URL=https://app.squatchflow.com    # store / production
 *
 * webDir still required by Capacitor (fallback / offline shell from nuxt generate).
 * Purchase UI stays gated with Capacitor.isNativePlatform() — not by origin.
 */
const ALLOWED_SERVER_URLS = new Set([
  'https://app.squatchflow.com',
  'https://dev.squatchflow.com',
  'https://qa.squatchflow.com',
  'https://qa2.squatchflow.com',
])

const capServerUrl = (process.env.CAP_SERVER_URL || '').trim().replace(/\/$/, '')
if (capServerUrl && !ALLOWED_SERVER_URLS.has(capServerUrl)) {
  throw new Error(
    `CAP_SERVER_URL must be one of: ${[...ALLOWED_SERVER_URLS].join(', ')} (got ${JSON.stringify(capServerUrl)})`,
  )
}

const config: CapacitorConfig = {
  appId: 'com.squatchflow.app',
  appName: 'SquatchFlow',
  webDir: '.output/public',
  server: {
    androidScheme: 'https',
    ...(capServerUrl ? { url: capServerUrl } : {}),
    // Keep WebView navigation on our hosts; Google OAuth uses @capacitor/browser
    // (system browser), not in-WebView navigation to accounts.google.com.
    allowNavigation: [
      'app.squatchflow.com',
      'dev.squatchflow.com',
      'qa.squatchflow.com',
      'qa2.squatchflow.com',
      '*.supabase.co',
    ],
  },
  ios: {
    // `never`: the web app already pads with env(safe-area-inset-top).
    // `automatic` would inset the web view a second time under the navy header.
    // Status bar overlays the web view (the plugin default, and the only mode
    // on Android 15+) so env() is the only top inset. Android MainActivity
    // already enables edge-to-edge. backgroundColor does not paint while
    // overlay is on; the navy header does.
    contentInset: 'never',
  },
  plugins: {
    StatusBar: {
      overlaysWebView: true,
      // LIGHT = dark icons, for the light canvas. statusBar.client.ts switches
      // to DARK (light icons) when the person picks dark mode.
      style: 'LIGHT',
      backgroundColor: '#e8eef4',
    },
    // Push notifications (APNs/FCM) are a follow-up — not in this PR.
  },
}

export default config
