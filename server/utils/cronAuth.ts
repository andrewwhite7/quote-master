import { timingSafeEqual } from 'node:crypto'

/** True only for `Authorization: Bearer <CRON_SECRET>`. A missing secret never matches. */
export function cronAuthorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || !header) return false
  const want = Buffer.from(`Bearer ${secret}`)
  const got = Buffer.from(header)
  return got.length === want.length && timingSafeEqual(got, want)
}
