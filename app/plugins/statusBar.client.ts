import { StatusBar, Style } from '@capacitor/status-bar'
import { isNativeApp } from '~/utils/nativeApp'
import { watchStatusBarBackground } from '~/utils/statusBarColor'

// The web view overlays the status bar (one inset). app/assets/main.css pads
// with env(safe-area-inset-top). ios.contentInset is `never` in
// capacitor.config.ts so UIKit does not add a second top inset. Android
// already calls EdgeToEdge.enable in MainActivity.
// Style.Light = dark icons (light canvas). Style.Dark = light icons (dark canvas).
// The bar background follows theme-color and updates when color mode changes.
export default defineNuxtPlugin(() => {
  if (!isNativeApp()) return
  const colorMode = useColorMode()
  void StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {})
  watch(() => colorMode.value, (mode) => {
    void StatusBar.setStyle({ style: mode === 'dark' ? Style.Dark : Style.Light }).catch(() => {})
  }, { immediate: true })
  watchStatusBarBackground(() => colorMode.value, (color) => {
    void StatusBar.setBackgroundColor({ color }).catch(() => {})
  })
})
