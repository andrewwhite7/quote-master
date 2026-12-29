import { existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { defineConfig, devices } from '@playwright/test'

// Test keys: .env.test (a separate test database) when it exists, otherwise
// .env. Every test worker creates its own throwaway company and deletes it
// afterwards, so tests never touch real quotes either way.
// CI has no env file. GitHub Actions puts the same variables in the environment.
const envFile = existsSync('.env.test') ? '.env.test' : '.env'
if (existsSync(envFile)) process.loadEnvFile(envFile)
else if (!process.env.SUPABASE_URL) {
  if (process.env.CI) throw new Error('CI e2e must use the dev Supabase project (quote-master-dev). Refusing to start.')
  process.loadEnvFile(envFile)
}
// Tests create and delete throwaway companies. Never in the production
// database (the real True Safe data) unless someone deliberately says so.
const PROD_REF = 'jsmzrhfyskidhjndpmzv'
const DEV_REF = 'cotooydvktvngmtwahmg'
const supabaseUrl = process.env.SUPABASE_URL ?? ''
const pointsAtProd = process.env.SUPABASE_PROJECT_REF === PROD_REF || supabaseUrl.includes(PROD_REF)
if (pointsAtProd && process.env.E2E_ALLOW_PROD !== '1') {
  const source = existsSync(envFile) ? envFile : 'the environment'
  throw new Error(`${source} points at the PRODUCTION database. Run tests against quote-master-dev: npm run env:pull (or create .env.test). To override once: E2E_ALLOW_PROD=1`)
}
// CI only runs against the dev project. An empty or unrelated URL must not start.
if (process.env.CI && !supabaseUrl.includes(DEV_REF)) {
  throw new Error('CI e2e must use the dev Supabase project (quote-master-dev). Refusing to start.')
}

const PORT = 3456
const STRIPE_PORT = 3457
const DRAFTS_PORT = 3458
const STRIPE_WEBHOOK_SECRET = 'whsec_e2e_local_only'
const STRIPE_CONNECT_WEBHOOK_SECRET = 'whsec_e2e_connect_local_only'
export const QA_SECRET = 'e2e-only-qa-passphrase-not-a-real-one'
// One throwaway QA account per run, so qa-login.spec.ts never reads the shared
// QA Sandbox rows. Set before workers start so they inherit it (??= keeps the
// value when this file is loaded again inside a worker).
process.env.E2E_QA_EMAIL ??= `e2e-qa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`

function webkitSupported() {
  if (process.platform !== 'darwin') return true
  const macMajor = Number(execSync('sw_vers -productVersion').toString().split('.')[0])
  return macMajor >= 15
}

const ipad = devices['iPad Pro 11']
const iphone = devices['iPhone 15']
// On a Mac where Playwright's WebKit build won't start, the same device
// sizes run in Chromium. CI is Linux, so the device projects are WebKit.
const deviceBrowser = webkitSupported()
  ? {}
  : { browserName: 'chromium' as const, defaultBrowserType: 'chromium' as const }

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/qa-account.setup.ts',
  // Files and the tests inside them run in parallel; each worker has its own company.
  fullyParallel: true,
  // Four workers matches the GitHub-hosted runner. The suite is network-bound
  // (dev Supabase), and one company per worker keeps that parallel safe.
  workers: 4,
  // No retries locally: a test that only passes on retry is a bug to fix, not hide.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Chromium runs the happy paths once, at iPad size (the size they were written
  // for: tab bar, not the desktop sidebar). It does not also run the iPhone copy.
  // @iphone and @ipad tests are the smaller device subset, WebKit in CI.
  // @date-touch also runs in Chromium at iPhone size. WebKit is report-only
  // (#73), so the date picker has to pass in the Chromium job too.
  projects: [
    {
      name: 'chromium',
      grepInvert: /@iphone|@ipad|@visual/,
      use: { ...ipad, browserName: 'chromium', defaultBrowserType: 'chromium' },
    },
    {
      name: 'chromium-iphone',
      grep: /@date-touch/,
      use: { ...iphone, browserName: 'chromium', defaultBrowserType: 'chromium' },
    },
    { name: 'iPhone', grep: /@iphone/, use: { ...iphone, ...deviceBrowser } },
    { name: 'iPad', grep: /@ipad/, use: { ...ipad, ...deviceBrowser } },
    {
      name: 'visual',
      grep: /@visual/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      // Node from PATH. CI and .nvmrc are Node 24, the same major Vercel runs.
      // Do not use the npm package `node` (`npx node@24`): npm 11 skips its
      // install script, so the platform binary is never downloaded and the
      // command exits before any test starts.
      command: `node${existsSync(envFile) ? ` --env-file=${envFile}` : ''} .output/server/index.mjs`,
      url: `http://localhost:${PORT}/login`,
      env: {
        PORT: String(PORT),
        // Emails are written to e2e/.outbox as files. Tests never send real email.
        EMAIL_OUTBOX_DIR: `${process.cwd()}/e2e/.outbox`,
        // Card payments go to a local Stripe stand-in (e2e/fake-stripe.mjs),
        // never to Stripe. The key only has to look like a test key.
        STRIPE_SECRET_KEY: 'sk_test_e2e_local_only',
        STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET,
        STRIPE_CONNECT_WEBHOOK_SECRET: STRIPE_CONNECT_WEBHOOK_SECRET,
        NUXT_PUBLIC_STRIPE_CONNECT: 'true',
        // Handoff card is off by default in production. The onboarding test covers it with both flags on.
        NUXT_PUBLIC_APP_HANDOFF_ENABLED: 'true',
        NUXT_PUBLIC_IOS_STORE_LIVE: 'true',
        STRIPE_API_BASE: `http://localhost:${STRIPE_PORT}`,
        // Draft templates call this fake instead of OpenAI. The key is not a real key.
        TEMPLATE_DRAFTS_API_BASE: `http://127.0.0.1:${DRAFTS_PORT}`,
        TEMPLATE_DRAFTS_OPENAI_KEY: 'sk-e2e-template-drafts-not-real',
        // QA sign-in route on, with a passphrase that only exists here.
        QA_LOGIN_ENABLED: 'true',
        QA_LOGIN_SECRET: QA_SECRET,
        QA_LOGIN_EMAIL: process.env.E2E_QA_EMAIL,
        // Dev quick login stays off here, same as production: /dev-login is a 404.
        DEV_QUICK_LOGIN_ENABLED: 'false',
      },
      // CI always starts the server it just built. Locally, reuse one you already started.
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'node e2e/fake-template-drafts.mjs',
      url: `http://127.0.0.1:${DRAFTS_PORT}/__health`,
      env: { FAKE_DRAFTS_PORT: String(DRAFTS_PORT) },
      reuseExistingServer: !process.env.CI,
      timeout: 20_000,
    },
    {
      command: 'node e2e/fake-stripe.mjs',
      url: `http://localhost:${STRIPE_PORT}/__health`,
      env: { FAKE_STRIPE_PORT: String(STRIPE_PORT), APP_URL: `http://localhost:${PORT}`, STRIPE_WEBHOOK_SECRET, STRIPE_CONNECT_WEBHOOK_SECRET },
      reuseExistingServer: !process.env.CI,
      timeout: 20_000,
    },
  ],
})
