/**
 * Sign in with Apple helpers (native iOS). Pure functions, no plugin import,
 * so they can be unit tested.
 *
 * Nonce rules: Apple copies the nonce we hand it into the identity token
 * as-is, and Supabase's signInWithIdToken wants the RAW nonce and compares
 * its SHA-256 hex to the token's claim. So the plugin gets the hash and
 * Supabase gets the raw value.
 */

export interface AppleNonce { raw: string, hashed: string }

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return toHex(new Uint8Array(digest))
}

export async function makeAppleNonce(): Promise<AppleNonce> {
  const raw = toHex(crypto.getRandomValues(new Uint8Array(32)))
  return { raw, hashed: await sha256Hex(raw) }
}

/**
 * Apple only sends the name on the very first authorization for an app.
 * Returns the full name when there is one, otherwise null so the caller
 * leaves any stored name alone.
 */
export function appleFullName(profile: { givenName?: string | null, familyName?: string | null } | null | undefined): string | null {
  const name = [profile?.givenName, profile?.familyName].map((p) => (p ?? '').trim()).filter(Boolean).join(' ')
  return name || null
}

/**
 * Native only: show Apple's sheet and return the identity token, the RAW nonce
 * (for signInWithIdToken) and the name when Apple sent one. The plugin is
 * imported here so it stays out of the web bundle. Throws on cancel or failure
 * (use isAppleCancel). Shared by /login and /signup.
 */
export async function requestNativeApple(): Promise<{ idToken: string, raw: string, fullName: string | null }> {
  const nonce = await makeAppleNonce()
  const { SocialLogin } = await import('@capgo/capacitor-social-login')
  await SocialLogin.initialize({ apple: {} })
  const res = await SocialLogin.login({ provider: 'apple', options: { scopes: ['email', 'name'], nonce: nonce.hashed } })
  return { idToken: res.result.idToken ?? '', raw: nonce.raw, fullName: appleFullName(res.result.profile) }
}

/** True for Apple's Hide My Email relay addresses (privaterelay.appleid.com). */
export function isAppleRelayEmail(email: string | null | undefined): boolean {
  return /@privaterelay\.appleid\.com$/i.test((email ?? '').trim())
}

/** The user cancelled Apple's sheet. Not an error worth showing. */
export function isAppleCancel(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String((e as { message?: string } | null)?.message ?? e ?? '')
  const code = String((e as { code?: string } | null)?.code ?? '')
  return /cancel|\b1001\b/i.test(msg) || /cancel/i.test(code)
}
