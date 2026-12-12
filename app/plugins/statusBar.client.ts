import { StatusBar, Style } from '@capacitor/status-bar'
import { isNativeApp } from '~/utils/nativeApp'
import { watchStatusBarBackground } from '~/utils/statusBarColor'

// The web view overlays the status bar (one inset). app/assets/main.css pads
// with env(safe-area-inset-top). ios.contentInset is `never` in
// capacitor.config.ts so UIKit does not add a second top inset. Android
// already calls EdgeToEdge.enable in MainActivity.
// Icons stay light (Style.Dark): both theme colors are dark. The bar
// background follows theme-color and updates when color mode changes.
export default defineNuxtPlugin(() => {
  if (!isNativeApp()) return
  const colorMode = useColorMode()
  void StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {})
  void StatusBar.setStyle({ style: Style.Dark }).catch(() => {})
  watchStatusBarBackground(() => colorMode.value, (color) => {
    void StatusBar.setBackgroundColor({ color }).catch(() => {})
  })
})
