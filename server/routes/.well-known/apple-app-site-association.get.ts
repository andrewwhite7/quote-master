export default defineEventHandler((event) => {
  if (getRequestHost(event) !== 'open.squatchflow.com') throw createError({ statusCode: 404 })
  const prefix = process.env.APPLE_APP_ID_PREFIX
  if (!prefix) throw createError({ statusCode: 503 })
  return {
    applinks: {
      apps: [],
      details: [{ appID: `${prefix}.com.squatchflow.app`, paths: ['/continue'] }],
    },
  }
})
