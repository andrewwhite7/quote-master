export const HANDOFF_HOST = 'open.squatchflow.com'

export interface HandoffFlags { appHandoffEnabled?: boolean, iosStoreLive?: boolean }

/**
 * Whether the post-onboarding "Open the app" card may show.
 * Both flags default to off. iOS also needs the store listing live, because the
 * handoff link does nothing on iPhone until then.
 */
export function appHandoffVisible(
  flags: HandoffFlags,
  env: { native: boolean, ios: boolean, android: boolean },
): boolean {
  if (flags.appHandoffEnabled !== true || env.native) return false
  if (env.ios) return flags.iosStoreLive === true
  return env.android
}
