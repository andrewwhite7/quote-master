// Client-only app. Every quote, template and setting lives on the device
// (localStorage), so there is nothing to server-render, and running as an SPA
// means the whole app loads once and then works offline from the service worker.
// Server routes (server/api) are still available for the CRM hookup later.
import { appVersion } from './scripts/app-version.mjs'

export default defineNuxtConfig({
  ssr: false,
  // Shown until the app mounts. A blocked Supabase host used to leave this
  // blank while the auth client retried.
  spaLoadingTemplate: 'spa-loading-template.html',
  devtools: { enabled: false },

  app: {
    head: {
      htmlAttrs: { lang: 'en' },
      title: 'SquatchFlow',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        // Light-mode shell default. themeColor.client.ts updates this same
        // tag (no custom key) when the resolved color mode changes.
        { name: 'theme-color', content: '#1B3A5C' },
        { name: 'robots', content: 'noindex, nofollow' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'SquatchFlow' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/svg+xml', href: '/icon.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
      // Read the sidebar choice before first paint so a collapsed menu does
      // not flash open. The layout writes the same key (sf-sidebar).
      script: [{
        key: 'sf-sidebar',
        tagPriority: 'critical',
        innerHTML: `(function(){try{var c=localStorage.getItem('sf-sidebar')==='collapsed';var d=document.documentElement;d.dataset.sidebar=c?'collapsed':'open';d.style.setProperty('--sidebar-w',c?'0px':'var(--sidebar-open-w)')}catch(e){}})();`,
      }],
    },
  },

  // appleSignIn: set NUXT_PUBLIC_APPLE_SIGN_IN=true once the Apple provider is enabled in Supabase.
  // stripeConnect: Stripe Connect UI flag (NUXT_PUBLIC_STRIPE_CONNECT), default off. Shared with #305.
  runtimeConfig: { public: { appVersion: appVersion(), appleSignIn: false, stripeConnect: false, appHandoffEnabled: false, iosStoreLive: false } },
  // ui.css (Tailwind + Nuxt UI) first. The old tokens/main.css follow: their
  // class rules stay unlayered so old screens look as before, and their
  // element defaults sit in the base layer so Nuxt UI components aren't affected.
  css: ['~/assets/css/ui.css', '~/assets/tokens.css', '~/assets/main.css'],

  modules: ['@nuxtjs/supabase', '@nuxt/ui'],

  // Only generate CSS for the Nuxt UI components we actually use (keeps the
  // offline download small). Add a name here if one is only used dynamically.
  ui: { experimental: { componentDetection: true } },

  // Light only until dark mode ships with the new app shell (phase 1).
  colorMode: { preference: 'light', fallback: 'light', storageKey: 'sf-color-mode' },

  // The app works offline (ssr: false), so icons must be in the bundle: by
  // default Nuxt UI would fetch any icon not bundled from the Iconify API.
  icon: {
    provider: 'none',
    clientBundle: { scan: { globInclude: ['app/**/*.{vue,ts}'] }, icons: [], sizeLimitKb: 256 },
    serverBundle: false,
    fallbackToApi: false,
  },

  // Inter, self-hosted so it works offline. Only the weights we use.
  fonts: { defaults: { weights: [400, 500, 600, 700], styles: ['normal'], subsets: ['latin'] }, families: [{ name: 'Inter', provider: 'google', global: true }] },

  // Keys come from the Vercel ↔ Supabase integration (SUPABASE_URL,
  // SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY). The secret key is server-only.
  supabase: {
    // We do our own redirects (app/middleware/auth.global.ts) so the app keeps
    // working offline with a saved session.
    redirect: false,
    types: false,
    // The e2e server is http://localhost. WebKit drops Secure cookies there, so
    // the sign-in session never sticks and the browser stays on /login.
    // Keep Secure on Vercel even if the local e2e flag is set.
    cookieOptions: { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', secure: !(process.env.E2E_HTTP === '1' && !process.env.VERCEL) },
  },

  nitro: {
    prerender: { routes: ['/'], ignore: ['/dev-login'] },
    compressPublicAssets: false,
  },

  compatibilityDate: '2025-01-01',
})
