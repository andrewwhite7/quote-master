// Classify a job-photo upload failure so the queue can retry a blip and
// stop a refusal that will never succeed. Photos stay on the device either way.

export const PHOTO_UNKNOWN_MAX_ATTEMPTS = 6

export type PhotoFailureKind = 'transient' | 'auth' | 'permanent' | 'unknown'

const PERMANENT_STATUS = new Set([400, 404, 405, 409, 413, 415, 422])
const AUTH_STATUS = new Set([401, 403])
const TRANSIENT_STATUS = new Set([408, 425, 429])

function asRecord(error: unknown): Record<string, unknown> | null {
  return error && typeof error === 'object' ? error as Record<string, unknown> : null
}

function numericStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value)
  return undefined
}

/** HTTP status from a Supabase Storage error, a fetch failure, or a thrown Error. */
export function photoErrorStatus(error: unknown): number | undefined {
  const row = asRecord(error)
  if (!row) return undefined
  return numericStatus(row.status)
    ?? numericStatus(row.statusCode)
    ?? numericStatus(asRecord(row.originalError)?.status)
    ?? numericStatus(asRecord(row.cause)?.status)
}

export function photoErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  const row = asRecord(error)
  if (typeof row?.message === 'string') return row.message
  if (typeof row?.error === 'string') return row.error
  return 'Upload failed'
}

function looksOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function messageLooksPermanent(message: string): boolean {
  return /mime type|invalid content|payload too large|entity too large|maximum allowed size|not a valid|unsupported (media|photo|file)|invalid key|duplicate/i.test(message)
}

function messageLooksAuth(message: string): boolean {
  return /jwt|unauthorized|not authenticated|invalid.?token|session expired|auth session/i.test(message)
}

function messageLooksTransient(message: string): boolean {
  return /failed to fetch|network|timeout|temporar|offline|econnreset|enotfound|socket|503|502|504|429/i.test(message)
}

/**
 * Permanent: storage refused the object (bad type, bad path, too large).
 * Auth: the session needs a refresh; keep the photo queued.
 * Transient: offline, timeout, 5xx, rate limit.
 * Unknown: retry a few times, then stop so a stuck 400-like error cannot loop.
 */
export function photoFailureKind(error: unknown): PhotoFailureKind {
  if (looksOffline()) return 'transient'
  const status = photoErrorStatus(error)
  const message = photoErrorMessage(error)
  // Storage often answers an expired JWT with HTTP 400 and a body statusCode
  // of 403. photoErrorStatus prefers `status`, so auth has to win first.
  const bodyStatus = numericStatus(asRecord(error)?.statusCode)
  if (messageLooksAuth(message) || (bodyStatus !== undefined && AUTH_STATUS.has(bodyStatus))) return 'auth'
  if (status !== undefined) {
    if (AUTH_STATUS.has(status)) return 'auth'
    if (PERMANENT_STATUS.has(status)) return 'permanent'
    if (TRANSIENT_STATUS.has(status) || status >= 500 || status === 0) return 'transient'
  }
  if (messageLooksPermanent(message)) return 'permanent'
  if (messageLooksTransient(message)) return 'transient'
  const name = asRecord(error)?.name
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'AuthRetryableFetchError') return 'transient'
  return 'unknown'
}

/** Stop auto-retry. Transient and auth failures stay queued. */
export function shouldGiveUpPhoto(kind: PhotoFailureKind, attempts: number): boolean {
  if (kind === 'permanent') return true
  if (kind === 'transient' || kind === 'auth') return false
  return attempts >= PHOTO_UNKNOWN_MAX_ATTEMPTS
}

export const PHOTO_GIVE_UP_HINT = "This photo couldn't be uploaded. It's still saved on this device."
