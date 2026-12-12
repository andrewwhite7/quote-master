import { watch, type WatchSource } from 'vue'
import { themeColorFor } from './themeColor'

// Native status bar background tracks the same color as <meta name="theme-color">.
export function watchStatusBarBackground(mode: WatchSource<string>, apply: (color: string) => void) {
  watch(mode, (value) => apply(themeColorFor(value)), { immediate: true })
}
