export default defineEventHandler((event) => {
  if (getRequestHost(event) !== 'open.squatchflow.com') throw createError({ statusCode: 404 })
  const fingerprint = process.env.PLAY_SIGNING_SHA256
  if (!fingerprint) throw createError({ statusCode: 503 })
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.squatchflow.app',
      sha256_cert_fingerprints: [fingerprint],
    },
  }]
})
