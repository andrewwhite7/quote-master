import { App as CapApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { isNativeApp } from '~/utils/nativeApp'
import { pathFromAppOpenUrl } from '~/utils/deepLinks'

// Universal Links / App Links and the OAuth custom scheme open the native
// shell; route inside Vue Router. No-op on the web.
export default defineNuxtPlugin(() => {
  if (!isNativeApp()) return
  const router = useRouter()
  void CapApp.addListener('appUrlOpen', (event) => {
    const path = pathFromAppOpenUrl(event.url)
    if (!path) return
    void Browser.close().catch(() => {})
    void router.push(path)
  })
})
