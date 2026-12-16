/** Customer-facing paths must stay in the browser, not the staff Capacitor shell. */
export function isCustomerDeepLinkPath(pathname: string): boolean {
  return pathname === '/view'
    || pathname.startsWith('/view/')
    || pathname.startsWith('/s/')
    || pathname.startsWith('/pay/')
    || pathname.startsWith('/c/')
    || pathname === '/sms-privacy'
    || pathname.startsWith('/sms-privacy/')
    || pathname === '/privacy'
}

const APP_HOSTS = new Set([
  'app.squatchflow.com',
  'dev.squatchflow.com',
  'qa.squatchflow.com',
  'qa2.squatchflow.com',
])

/**
 * Map an appUrlOpen URL to an in-app router path, or null to ignore.
 * Supports https://app.squatchflow.com/... and com.squatchflow.app://confirm?…
 */
export function pathFromAppOpenUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol === 'com.squatchflow.app:') {
      // iOS registers the whole scheme. Only the OAuth return host is ours.
      if (url.hostname !== 'confirm') return null
      const rest = url.pathname === '/' ? '' : url.pathname
      return `/confirm${rest}${url.search}${url.hash}`
    }
    if (url.origin === 'https://open.squatchflow.com') return url.pathname === '/continue' ? '/' : null
    if (!APP_HOSTS.has(url.hostname)) return null
    if (isCustomerDeepLinkPath(url.pathname)) return null
    return `${url.pathname}${url.search}${url.hash}` || '/'
  } catch {
    return null
  }
}
