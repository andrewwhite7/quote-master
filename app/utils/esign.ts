// E-signature helpers shared by in-person (iPad) and link approvals.

/** What the customer agrees to by ticking the box. Same wording as server/utils/links.ts. */
export const CONSENT_TEXT = 'I agree to sign electronically and to receive this agreement and related records electronically.'

/** JSON with sorted keys, so the same quote always hashes the same. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/** SHA-256 (hex) of the exact version shown: proves what was signed. */
export async function hashOf(v: unknown) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableStringify(v)))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
