import { describe, expect, it } from 'vitest'
import { dictateProblem } from '../../app/utils/dictate'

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
})
