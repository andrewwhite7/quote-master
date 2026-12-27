import process from 'node:process'

// Cost model for dictation. The first INCLUDED_USD per company per calendar
// month is absorbed by the platform. Cost beyond it is passed through at cost
// (no markup) as a Stripe invoice item. The per-minute rate is an estimate of
// the provider's published price; TRANSCRIBE_COST_PER_MIN overrides it.

export const INCLUDED_USD = 5
export const DEFAULT_COST_PER_MIN = 0.006
/** Longest recording the app accepts (see MAX_AUDIO_BYTES). */
export const MAX_SECONDS = 120
/** Fallback when the provider reports no duration: ~16 KB of compressed audio per second. */
const BYTES_PER_SECOND = 16_000

export function costPerMinute(env: string | undefined = process.env.TRANSCRIBE_COST_PER_MIN): number {
  const n = Number(env)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_COST_PER_MIN
}

/** Provider-reported seconds when sane, else a size based estimate. Always 1..MAX_SECONDS. */
export function billableSeconds(reported: number | undefined, bytes: number): number {
  const s = typeof reported === 'number' && Number.isFinite(reported) && reported > 0 ? reported : bytes / BYTES_PER_SECOND
  return Math.min(MAX_SECONDS, Math.max(1, s))
}

export const costUsd = (seconds: number, perMin = costPerMinute()) => (seconds / 60) * perMin

/** Whole cents owed beyond the included amount. Rounds down, so we never bill a fraction of a cent. */
export function overageCents(totalUsd: number, includedUsd = INCLUDED_USD): number {
  return Math.max(0, Math.floor(Math.round((totalUsd - includedUsd) * 1e6) / 1e4))
}

export interface MonthUsage { month: string, requests: number, minutes: number, costUsd: number, includedUsd: number, overageCents: number, billed: boolean }

export function monthUsage(row: { month: string, requests: number, seconds: number | string, cost_usd: number | string, overage_billed_at?: string | null }): MonthUsage {
  const cost = Number(row.cost_usd)
  return {
    month: row.month,
    requests: row.requests,
    minutes: Math.round((Number(row.seconds) / 60) * 10) / 10,
    costUsd: Math.round(cost * 100) / 100,
    includedUsd: INCLUDED_USD,
    overageCents: overageCents(cost),
    billed: !!row.overage_billed_at,
  }
}

export const monthLabel = (month: string) => new Date(`${month}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
