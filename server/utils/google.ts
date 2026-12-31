import process from 'node:process'

// Google Places address suggestions, used only by the signed-in app. The key
// lives in GOOGLE_MAPS_API_KEY on the server and is never sent to a browser.
const KEY = () => process.env.GOOGLE_MAPS_API_KEY || process.env.GOOGLE_PLACES_API_KEY || ''

export const placesEnabled = () => !!KEY()

export interface PlaceSuggestion { placeId: string, text: string }
export interface PlaceSuggestResult { suggestions: PlaceSuggestion[], unavailable?: boolean }

const SUGGEST_CACHE_MS = 10 * 60_000
const SUGGEST_CACHE_MAX = 200
const suggestCache = new Map<string, { at: number, result: PlaceSuggestResult }>()

function suggestCacheKey(orgId: string, input: string) {
  return `${orgId}\0${input.trim().toLowerCase()}`
}

function readSuggestCache(orgId: string, input: string): PlaceSuggestResult | undefined {
  const key = suggestCacheKey(orgId, input)
  const hit = suggestCache.get(key)
  if (!hit) return undefined
  if (Date.now() - hit.at > SUGGEST_CACHE_MS) {
    suggestCache.delete(key)
    return undefined
  }
  return { suggestions: hit.result.suggestions.map((s) => ({ ...s })) }
}

function writeSuggestCache(orgId: string, input: string, result: PlaceSuggestResult) {
  if (result.unavailable) return
  if (suggestCache.size >= SUGGEST_CACHE_MAX) {
    const oldest = suggestCache.keys().next().value
    if (oldest) suggestCache.delete(oldest)
  }
  suggestCache.set(suggestCacheKey(orgId, input), {
    at: Date.now(),
    result: { suggestions: result.suggestions.map((s) => ({ ...s })) },
  })
}

/** Test helper: drop the in-memory Places cache. */
export function resetPlacesCacheForTests() {
  suggestCache.clear()
}

export async function suggestAddresses(input: string, sessionToken: string, orgId: string): Promise<PlaceSuggestResult> {
  const key = KEY()
  if (!key) return { suggestions: [] }
  const cached = readSuggestCache(orgId, input)
  if (cached) return cached
  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text',
    },
    body: JSON.stringify({
      input,
      sessionToken,
      includedRegionCodes: ['us'],
      languageCode: 'en-US',
      // Prefer results near the service area without restricting to it.
      locationBias: { circle: { center: { latitude: 32.9126, longitude: -96.6389 }, radius: 50_000 } },
    }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!res?.ok) {
    // Suggestions are optional. A provider error, quota limit, or timeout
    // must not fail the address field; the person can keep typing.
    // Log the upstream status only. Never log the key or the request URL.
    console.error('[places] autocomplete failed', res?.status ?? 'network')
    return { suggestions: [], unavailable: true }
  }
  const data = await res.json() as { suggestions?: Array<{ placePrediction?: { placeId?: string, text?: { text?: string } } }> }
  const result = {
    suggestions: (data.suggestions ?? [])
      .map((s) => ({ placeId: s.placePrediction?.placeId ?? '', text: s.placePrediction?.text?.text ?? '' }))
      .filter((s) => s.placeId && s.text)
      .slice(0, 5),
  }
  writeSuggestCache(orgId, input, result)
  return result
}

export async function placeAddress(placeId: string, sessionToken: string): Promise<string> {
  const key = KEY()
  if (!key) return ''
  const url = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`)
  url.searchParams.set('sessionToken', sessionToken)
  url.searchParams.set('languageCode', 'en-US')
  const res = await fetch(url, {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'formattedAddress' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!res?.ok) {
    console.error('[places] details failed', res?.status)
    return ''
  }
  const data = await res.json() as { formattedAddress?: string }
  return data.formattedAddress ?? ''
}
