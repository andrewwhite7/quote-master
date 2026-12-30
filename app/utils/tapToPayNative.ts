import { Capacitor, registerPlugin } from '@capacitor/core'

export interface TapToPayNativePlugin {
  showHowToTap: () => Promise<{ shown: boolean }>
  isSupported: () => Promise<{ supported: boolean }>
}

export const TapToPayNative = registerPlugin<TapToPayNativePlugin>('TapToPayNative', {
  web: () => ({
    showHowToTap: async () => ({ shown: false }),
    isSupported: async () => ({ supported: false }),
  }),
})

export async function presentHowToTap() {
  if (Capacitor.getPlatform() !== 'ios') return false
  try {
    const { shown } = await TapToPayNative.showHowToTap()
    return shown
  } catch {
    return false
  }
}
