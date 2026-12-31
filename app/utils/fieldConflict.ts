// Same-field conflicts after an offline edit.
//
// merge3 keeps this device's value when both sides changed the same field.
// That is right while this device is the one saving, and wrong when an older
// offline edit reconnects after a newer save from another device. Each local
// field edit is stamped when it happens. On reconnect the stamp is compared
// with the server row's updated_at. Device clocks drift, so the comparison
// uses elapsed time since this device accepted the merge base: both the local
// stamp and the base "seen at" are this device's clock, and both server times
// are the server clock.

import { sameJson } from './merge3'

type Json = unknown
const isObj = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v)

// lastSentAt is the send marker, not a customer-visible edit. A re-send must
// keep the later stamp, or the stale-link banner comes back after Send.
const SKIP = new Set(['id', 'updatedAt', 'createdAt', 'number', 'lastSentAt'])

export interface FieldStamp { at: string, value: string }
export interface BaseClock { serverAt: string, seenAt: string }

export function fieldValueKey(value: Json): string {
  return JSON.stringify(value ?? null)
}

/** Leaf paths that differ between two records. Arrays of `{ id }` are walked item by item. */
export function changedFieldPaths(before: Json, after: Json, prefix = ''): string[] {
  if (sameJson(before, after)) return []
  if (isObj(before) && isObj(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    const out: string[] = []
    for (const key of keys) {
      if (!prefix && SKIP.has(key)) continue
      const path = prefix ? `${prefix}.${key}` : key
      out.push(...changedFieldPaths(before[key], after[key], path))
    }
    return out
  }
  if (Array.isArray(before) && Array.isArray(after) && before.every(hasId) && after.every(hasId)) {
    const prev = new Map(before.map((row) => [row.id, row]))
    const next = new Map(after.map((row) => [row.id, row]))
    const out: string[] = []
    for (const id of new Set([...prev.keys(), ...next.keys()])) {
      const path = `${prefix}[${id}]`
      if (!prev.has(id) || !next.has(id)) out.push(path)
      else out.push(...changedFieldPaths(prev.get(id), next.get(id), path))
    }
    return out
  }
  return prefix ? [prefix] : []
}

function hasId(value: Json): value is Record<string, Json> & { id: string } {
  return isObj(value) && typeof value.id === 'string'
}

export function readFieldPath(root: Json, path: string): Json {
  let cur: Json = root
  for (const part of splitPath(path)) {
    if (part.startsWith('[') && part.endsWith(']')) {
      const id = part.slice(1, -1)
      if (!Array.isArray(cur)) return undefined
      cur = cur.find((row) => isObj(row) && row.id === id)
    } else {
      if (!isObj(cur)) return undefined
      cur = cur[part]
    }
  }
  return cur
}

export function writeFieldPath(root: Json, path: string, value: Json): void {
  const parts = splitPath(path)
  let cur: Json = root
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]!
    const next = parts[i + 1]!
    if (part.startsWith('[') && part.endsWith(']')) {
      const id = part.slice(1, -1)
      if (!Array.isArray(cur)) return
      cur = cur.find((row) => isObj(row) && row.id === id)
    } else {
      if (!isObj(cur)) return
      if (cur[part] == null) cur[part] = next.startsWith('[') ? [] : {}
      cur = cur[part]
    }
  }
  const last = parts[parts.length - 1]
  if (!last) return
  if (last.startsWith('[') && last.endsWith(']')) {
    const id = last.slice(1, -1)
    if (!Array.isArray(cur)) return
    const i = cur.findIndex((row) => isObj(row) && row.id === id)
    if (value === undefined) { if (i >= 0) cur.splice(i, 1) }
    else if (i >= 0) cur[i] = value
    else cur.push(value)
    return
  }
  if (!isObj(cur)) return
  if (value === undefined) delete cur[last]
  else cur[last] = value
}

function splitPath(path: string): string[] {
  return path.split('.').flatMap((part) => {
    const bits = part.split(/(\[[^\]]+\])/).filter(Boolean)
    return bits
  })
}

/**
 * True when the local edit happened after the server row was saved.
 * Elapsed time cancels a constant clock offset. With no base clock, compare
 * the local stamp with the server updated_at directly.
 */
export function localEditIsNewer(localAt: string, serverAt: string, base?: BaseClock): boolean {
  const local = Date.parse(localAt)
  const server = Date.parse(serverAt)
  if (!Number.isFinite(local) || !Number.isFinite(server)) return false
  if (base?.serverAt && base.seenAt) {
    const baseServer = Date.parse(base.serverAt)
    const baseSeen = Date.parse(base.seenAt)
    if (Number.isFinite(baseServer) && Number.isFinite(baseSeen)) {
      return (local - baseSeen) > (server - baseServer)
    }
  }
  return local > server
}

export function fieldLabel(path: string): string {
  const leaf = path.replace(/\[[^\]]+\]/g, '').split('.').filter(Boolean).pop() || path
  if (leaf === 'note') return 'Note'
  if (leaf === 'title') return 'Title'
  if (leaf === 'phone') return 'Phone'
  if (leaf === 'address') return 'Address'
  if (leaf === 'name') return 'Name'
  return leaf.charAt(0).toUpperCase() + leaf.slice(1)
}

export function replacedEditNotice(paths: string[]): string {
  const labels = [...new Set(paths.map(fieldLabel))]
  const what = labels.length === 1 ? labels[0] : labels.join(', ')
  return `Your offline change to ${what} was replaced by a newer edit from another device.`
}

/**
 * After merge3, a same-field conflict still holds this device's value.
 * If the server save is newer, put the server value back and report the field.
 * A missing local stamp falls back to the record's updatedAt. If neither
 * time is known, the merge3 result stays: this pass only replaces a local
 * field when the server save is known to be newer.
 */
export function preferNewerSameField(opts: {
  base: Json
  mine: Json
  theirs: Json
  merged: Json
  stamps: Record<string, FieldStamp> | undefined
  serverAt: string
  baseClock?: BaseClock
  fallbackLocalAt?: string
}): { merged: Json, dropped: string[] } {
  const merged = opts.merged
  const dropped: string[] = []
  const paths = changedFieldPaths(opts.base, opts.mine).filter((path) => {
    const baseVal = readFieldPath(opts.base, path)
    const theirVal = readFieldPath(opts.theirs, path)
    const myVal = readFieldPath(opts.mine, path)
    return !sameJson(theirVal, baseVal) && !sameJson(myVal, theirVal)
  })
  for (const path of paths) {
    const stamp = opts.stamps?.[path]
    const localAt = stamp?.at || opts.fallbackLocalAt || ''
    if (!localAt || !opts.serverAt || localEditIsNewer(localAt, opts.serverAt, opts.baseClock)) continue
    writeFieldPath(merged, path, readFieldPath(opts.theirs, path))
    dropped.push(path)
  }
  if (isObj(merged) && isObj(opts.theirs) && isObj(opts.mine)) {
    const mineAt = typeof opts.mine.updatedAt === 'string' ? Date.parse(opts.mine.updatedAt) : NaN
    const theirAt = typeof opts.theirs.updatedAt === 'string' ? Date.parse(opts.theirs.updatedAt) : NaN
    if (Number.isFinite(theirAt) && (!Number.isFinite(mineAt) || theirAt >= mineAt || dropped.length)) {
      if (!Number.isFinite(mineAt) || theirAt > mineAt) merged.updatedAt = opts.theirs.updatedAt
    }
  }
  return { merged, dropped }
}
