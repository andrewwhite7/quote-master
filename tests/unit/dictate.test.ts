import { describe, expect, it } from 'vitest'
import { dictateProblem, nativeProblemNote } from '../../app/utils/dictate'

describe('dictateProblem', () => {
  it('says nothing before the tech taps Dictate', () => {
    expect(dictateProblem('not-allowed', { requested: false, permission: 'denied', online: true })).toBe('')
    expect(dictateProblem('audio-capture', { requested: false, permission: 'prompt', online: true })).toBe('')
  })

  it('asks to allow the mic only after a permission request was denied', () => {
    expect(dictateProblem('not-allowed', { requested: true, permission: 'denied', online: true })).toBe('Allow the microphone to dictate.')
    expect(dictateProblem('not-allowed', { requested: true, permission: 'unknown', online: true })).toBe('Allow the microphone to dictate.')
  })

  it('stays quiet when speech recognition reports not-allowed before anyone answers the prompt', () => {
    expect(dictateProblem('not-allowed', { requested: true, permission: 'prompt', online: true })).toBe('')
  })

  it('says dictation is unavailable when the mic is allowed but this page still blocks it', () => {
    expect(dictateProblem('not-allowed', { requested: true, permission: 'granted', online: true })).toBe('Dictation isn’t available here.')
  })

  it('says the mic is unavailable when the device has none', () => {
    expect(dictateProblem('audio-capture', { requested: true, permission: 'granted', online: true })).toBe('No microphone is available.')
  })

  it('keeps the other dictation messages', () => {
    expect(dictateProblem('network', { requested: true, permission: 'granted', online: false })).toBe('Dictation needs a connection.')
    expect(dictateProblem('no-speech', { requested: true, permission: 'granted', online: true })).toBe('Didn’t catch that. Try again.')
  })

  it('names native failures instead of the generic line, even offline', () => {
    const asked = { requested: true, permission: 'granted' as const, online: false }
    expect(dictateProblem('native:unavailable', asked)).toBe('Dictation isn’t available in this app.')
    expect(dictateProblem('native:permission-denied', { ...asked, permission: 'denied' })).toBe('Allow the microphone and speech recognition in Settings > SquatchFlow.')
    expect(dictateProblem('native:mic-denied', asked)).toBe('Allow the microphone in Settings > SquatchFlow.')
    expect(dictateProblem('native:speech-denied', asked)).toBe('Allow speech recognition in Settings > SquatchFlow.')
    expect(dictateProblem('native:permission-prompt', { ...asked, permission: 'prompt' })).toBe('Allow the microphone and speech recognition to dictate.')
    expect(dictateProblem('native:service-not-allowed', asked)).toBe('Speech recognition isn’t available right now.')
    expect(dictateProblem('native:audio-engine', asked)).toBe('The microphone couldn’t start. Try again.')
    expect(dictateProblem('native:audio-session', asked)).toBe('The microphone couldn’t start. Try again.')
    expect(dictateProblem('native:AUDIO_ENGINE_START_FAILED', asked)).toBe('Dictation couldn’t finish. Try again.')
    expect(nativeProblemNote('native:AUDIO_ENGINE_START_FAILED')).toBe(' (native: AUDIO_ENGINE_START_FAILED)')
    expect(dictateProblem('native:permission-denied', { requested: false, permission: 'denied', online: true })).toBe('')
  })
})
