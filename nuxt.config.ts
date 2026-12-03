// Client-only app. Every quote, template and setting lives on the device
// (localStorage), so there is nothing to server-render, and running as an SPA
// means the whole app loads once and then works offline from the service worker.
// Server routes (server/api) are still available for the CRM hookup later.
import { appVersion } from './scripts/app-version.mjs'

export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: false },

  app: {
    head: {
      htmlAttrs: { lang: 'en' },
      title: 'Quote Master',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#1B3A5C' },
        { name: 'robots', content: 'noindex, nofollow' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'Quotes' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/svg+xml', href: '/icon.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
    },
  },

  runtimeConfig: { public: { appVersion: appVersion() } },
  css: ['~/assets/tokens.css', '~/assets/main.css'],

  modules: ['@nuxtjs/supabase'],

  // Keys come from the Vercel ↔ Supabase integration (SUPABASE_URL,
  // SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY). The secret key is server-only.
  supabase: {
    // We do our own redirects (app/middleware/auth.global.ts) so the app keeps
    // working offline with a saved session.
    redirect: false,
    types: false,
    cookieOptions: { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', secure: true },
  },

  nitro: {
    prerender: { routes: ['/'] },
    compressPublicAssets: false,
  },

  compatibilityDate: '2025-01-01',
})
