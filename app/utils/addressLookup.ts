// Address-field lookup rules. Debounce and a minimum length were already in
// the field; this module is the session cache and the in-flight cancel so a
// repeated or stale query does not spend another Places request.

export const ADDRESS_MIN_CHARS = 3
export const ADDRESS_DEBOUNCE_MS = 250

export interface AddressSuggestion { placeId: string, text: string }

export function addressQueryReady(query: string): boolean {
  return query.trim().length >= ADDRESS_MIN_CHARS
}

export function addressCacheKey(orgId: string, query: string): string {
  return `${orgId}\0${query.trim().toLowerCase()}`
}

/** In-memory suggestions for this page session. Cleared on reload. */
export class AddressSuggestionCache {
  private readonly rows = new Map<string, AddressSuggestion[]>()

  get(orgId: string, query: string): AddressSuggestion[] | undefined {
    const hit = this.rows.get(addressCacheKey(orgId, query))
    return hit ? hit.map((s) => ({ ...s })) : undefined
  }

  set(orgId: string, query: string, suggestions: readonly AddressSuggestion[]) {
    this.rows.set(addressCacheKey(orgId, query), suggestions.map((s) => ({ ...s })))
  }

  clear() {
    this.rows.clear()
  }
}

/** Shared across address fields until the page reloads. */
export const sessionSuggestionCache = new AddressSuggestionCache()

/** One live Places lookup. Starting another aborts the previous request. */
export class AddressLookupGate {
  private seq = 0
  private abort: AbortController | null = null

  next(): { seq: number, signal: AbortSignal } {
    this.abort?.abort()
    this.abort = new AbortController()
    this.seq += 1
    return { seq: this.seq, signal: this.abort.signal }
  }

  isCurrent(seq: number): boolean {
    return seq === this.seq
  }

  cancel() {
    this.abort?.abort()
    this.abort = null
    this.seq += 1
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name
  return name === 'AbortError' || name === 'TimeoutError'
}
