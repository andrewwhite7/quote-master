import { StatusBar, Style } from '@capacitor/status-bar'
import { isNativeApp } from '~/utils/nativeApp'

// Navy header (#1B3A5C) with light status-bar icons. The web view overlays
// the status bar (one inset). app/assets/main.css pads with
// env(safe-area-inset-top). ios.contentInset is `never` in capacitor.config.ts
// so UIKit does not add a second top inset on top of that padding.
// Android already calls EdgeToEdge.enable in MainActivity.
const NAVY = '#1B3A5C'

export default defineNuxtPlugin(() => {
  if (!isNativeApp()) return
  void StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {})
  void StatusBar.setStyle({ style: Style.Dark }).catch(() => {})
  void StatusBar.setBackgroundColor({ color: NAVY }).catch(() => {})
})
