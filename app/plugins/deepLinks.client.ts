import { App as CapApp } from '@capacitor/app'
import { isNativeApp } from '~/utils/nativeApp'

// Universal Links / App Links for https://app.squatchflow.com/... open the
// native shell; route the path inside the Vue router. No-op on the web.
export default defineNuxtPlugin(() => {
  if (!isNativeApp()) return
  const router = useRouter()
  void CapApp.addListener('appUrlOpen', (event) => {
    try {
      const url = new URL(event.url)
      if (url.hostname !== 'app.squatchflow.com') return
      const path = `${url.pathname}${url.search}${url.hash}` || '/'
      void router.push(path)
    } catch {
      /* ignore malformed deep links */
    }
  })
})
