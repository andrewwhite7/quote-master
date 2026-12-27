import { describe, expect, it, vi } from 'vitest'
import { billableSeconds, costPerMinute, costUsd, monthUsage, overageCents } from '../../server/utils/transcribeCost'
import { handleTranscribe } from '../../server/utils/transcribe'

describe('transcription cost cap', () => {
  it('prices at the default rate and honors an override', () => {
    expect(costUsd(60)).toBeCloseTo(0.006)
    expect(costPerMinute('0.01')).toBe(0.01)
    expect(costPerMinute('junk')).toBe(0.006)
  })
  it('$5 is about 833 minutes', () => {
    expect(overageCents(costUsd(833 * 60))).toBe(0)
    expect(overageCents(costUsd(900 * 60))).toBe(40)
  })
  it('nothing is owed at or under the included amount', () => {
    expect(overageCents(0)).toBe(0)
    expect(overageCents(5)).toBe(0)
    expect(overageCents(5.009)).toBe(0)
    expect(overageCents(5.01)).toBe(1)
  })
  it('clamps seconds and falls back to size', () => {
    expect(billableSeconds(30, 1)).toBe(30)
    expect(billableSeconds(undefined, 160_000)).toBe(10)
    expect(billableSeconds(9999, 1)).toBe(120)
    expect(billableSeconds(Number.NaN, 0)).toBe(1)
  })
  it('summarizes a month for the admin', () => {
    const u = monthUsage({ month: '2026-12-01', requests: 3, seconds: '3000', cost_usd: '5.500000', overage_billed_at: null })
    expect(u).toMatchObject({ minutes: 50, costUsd: 5.5, overageCents: 50, billed: false })
  })
  it('records usage after success and still serves the text over the cap', async () => {
    const recordUsage = vi.fn(async () => {})
    const out = await handleTranscribe(
      { orgId: '11111111-1111-4111-8111-111111111111', mime: 'audio/mp4', contentLength: 16_000, readBody: async () => new Uint8Array(16_000) },
      { authorize: async () => ({ userId: 'u' }), takeSlot: async () => true, configured: () => true, transcriber: async () => ({ text: 'hi', seconds: 12 }), recordUsage },
    )
    expect(out.text).toBe('hi')
    expect(recordUsage).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 12)
  })
  it('does not record usage when the provider fails', async () => {
    const recordUsage = vi.fn(async () => {})
    await handleTranscribe(
      { orgId: '11111111-1111-4111-8111-111111111111', mime: 'audio/mp4', contentLength: 5, readBody: async () => new Uint8Array(5) },
      { authorize: async () => ({ userId: 'u' }), takeSlot: async () => true, configured: () => true, transcriber: async () => { throw new Error('x') }, recordUsage },
    ).catch(() => {})
    expect(recordUsage).not.toHaveBeenCalled()
  })
})
