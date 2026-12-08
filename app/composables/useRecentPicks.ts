// "Recently added" memory for the pricebook picker (CatalogPicker, #129).
//
// Every time a catalog item is picked, its id is noted here — on this
// device only (localStorage, one key per company, same convention as the
// rest of the app). The picker reads the ids back and shows the most
// recent few above the catalog before the user starts searching. Nothing
// is synced and nothing leaves the device, so it works fully offline.
const MAX_STORED = 10

export function recentPicksKey(orgId?: string | null) {
  return orgId ? `qm.${orgId}.recentPicks` : 'qm.recentPicks'
}

/** Pure merge: newest first, no duplicates, capped. Exported for tests. */
export function mergeRecentPick(ids: string[], itemId: string, cap = MAX_STORED): string[] {
  return [itemId, ...ids.filter((id) => id !== itemId)].slice(0, cap)
}

/** Parse a stored value into a clean id list. Exported for tests. */
export function parseRecentPicks(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x))].slice(0, MAX_STORED)
  } catch {
    return []
  }
}

export function useRecentPicks() {
  const { session } = useSession()
  const key = () => recentPicksKey(session.member?.orgId)

  function recentIds(): string[] {
    try {
      return parseRecentPicks(localStorage.getItem(key()))
    } catch {
      return []
    }
  }

  function recordPick(itemId: string) {
    if (!itemId) return
    try {
      localStorage.setItem(key(), JSON.stringify(mergeRecentPick(recentIds(), itemId)))
    } catch { /* private mode / full storage: recents are best-effort */ }
  }

  return { recentIds, recordPick }
}
