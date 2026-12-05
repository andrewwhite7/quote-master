// One version string for the app and the update check. Vercel gives a commit
// SHA (or, failing that, a deployment id) at build time; locally it's "dev".
export const appVersion = () =>
  (process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || process.env.VERCEL_DEPLOYMENT_ID || 'dev').slice(0, 8)
