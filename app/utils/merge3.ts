// Combining two devices' changes to the same record.
//
// `base` is the copy both started from (what this device last synced),
// `mine` is this device's copy, `theirs` is the newer copy on the server.
// Whatever only one side changed is kept; where both changed the same value,
// this device's change wins (it is the one being saved right now).
//
// Lists of things with an `id` (options, line items, add-ons, payments) are
// combined item by item: an item added on either side is kept, an item
// removed on one side stays removed unless the other side changed it.

type Json = unknown
const isObj = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v)
const hasIds = (a: Json[]) => a.every((x) => isObj(x) && typeof x.id === 'string')

/** Key order doesn't matter (the database reorders JSON keys). */
function canon(v: Json): Json {
  if (Array.isArray(v)) return v.map(canon)
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
  return v
}
export const sameJson = (a: Json, b: Json) => JSON.stringify(canon(a)) === JSON.stringify(canon(b))

export function merge3(base: Json, mine: Json, theirs: Json): Json {
  if (sameJson(mine, theirs) || sameJson(mine, base)) return theirs
  if (sameJson(theirs, base)) return mine
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {}
    const out: Record<string, Json> = {}
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const v = merge3(b[k], mine[k], theirs[k])
      if (v !== undefined) out[k] = v
    }
    return out
  }
  if (Array.isArray(mine) && Array.isArray(theirs) && hasIds(mine) && hasIds(theirs)) {
    return mergeLists(Array.isArray(base) && hasIds(base) ? base : [], mine, theirs)
  }
  return mine
}

type Row = Record<string, Json> & { id: string }
function mergeLists(base: Json[], mine: Json[], theirs: Json[]): Json[] {
  const b = new Map((base as Row[]).map((x) => [x.id, x]))
  const t = new Map((theirs as Row[]).map((x) => [x.id, x]))
  const m = new Set((mine as Row[]).map((x) => x.id))
  const out: Row[] = []
  for (const x of mine as Row[]) {
    const other = t.get(x.id)
    if (other) out.push(merge3(b.get(x.id), x, other) as Row)
    // Removed on the server: stays removed unless this device changed it.
    else if (!b.has(x.id) || !sameJson(x, b.get(x.id))) out.push(x)
  }
  let after = -1 // where theirs' previous item landed
  for (const x of theirs as Row[]) {
    if (m.has(x.id)) { after = out.findIndex((y) => y.id === x.id); continue }
    // Removed here: stays removed unless the server copy changed it.
    if (b.has(x.id) && sameJson(x, b.get(x.id))) continue
    out.splice(after + 1, 0, x)
    after += 1
  }
  return out
}
