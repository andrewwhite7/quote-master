import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// iOS silently blocks mic, speech, camera and photo access when a usage
// string is missing, and desktop browser QA can't see it. Guard the plist.
const xml = readFileSync(new URL('../../ios/App/App/Info.plist', import.meta.url), 'utf8')

function topLevel(key: string): string | boolean | undefined {
  const m = new RegExp(`<key>${key}</key>\\s*(?:<string>([\\s\\S]*?)</string>|<(true|false)\\s*/>)`).exec(xml)
  if (!m) return undefined
  return m[1] !== undefined ? m[1] : m[2] === 'true'
}

describe('ios Info.plist', () => {
  it.each([
    'NSMicrophoneUsageDescription',
    'NSSpeechRecognitionUsageDescription',
    'NSCameraUsageDescription',
    'NSPhotoLibraryUsageDescription',
  ])('has a non-empty %s', (key) => {
    const v = topLevel(key)
    expect(typeof v, `${key} missing`).toBe('string')
    expect((v as string).trim().length).toBeGreaterThan(0)
  })

  it('declares ITSAppUsesNonExemptEncryption', () => {
    expect(typeof topLevel('ITSAppUsesNonExemptEncryption')).toBe('boolean')
  })
})
