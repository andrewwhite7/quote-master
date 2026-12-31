import process from 'node:process'

// Google Places address suggestions, used only by the signed-in app. The key
// lives in GOOGLE_MAPS_API_KEY on the server and is never sent to a browser.
const KEY = () => process.env.GOOGLE_MAPS_API_KEY || process.env.GOOGLE_PLACES_API_KEY || ''

export const placesEnabled = () => !!KEY()

export interface PlaceSuggestion { placeId: string, text: string }

export async function suggestAddresses(input: string, sessionToken: string, orgId: string): Promise<PlaceSuggestion[]> {
  const key = KEY()
  if (!key) return []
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
    console.error('[places] autocomplete failed', res?.status, (await res?.text().catch(() => ''))?.slice(0, 300))
    return []
  }
  const data = await res.json() as { suggestions?: Array<{ placePrediction?: { placeId?: string, text?: { text?: string } } }> }
  return (data.suggestions ?? [])
    .map((s) => ({ placeId: s.placePrediction?.placeId ?? '', text: s.placePrediction?.text?.text ?? '' }))
    .filter((s) => s.placeId && s.text)
    .slice(0, 5)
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
