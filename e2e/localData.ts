// Helpers for specs that look at, or plant, the data kept on the device.
//
// Since #208 the lists, the sync log and the parked copies live in IndexedDB
// (database `qm-data`, store `kv`, same `qm.<org>.<user>.<name>` keys as before),
// not localStorage. Each function below runs inside the page, so it must stay
// self-contained.
import type { Page } from '@playwright/test'

function readAllRows(): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    const req = indexedDB.open('qm-data', 1)
    // Same shape the app creates, so reading before the app has opened it never leaves a store-less database behind.
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv') }
    req.onerror = () => resolve({})
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('kv', 'readonly')
      const store = tx.objectStore('kv')
      const keys = store.getAllKeys()
      const values = store.getAll()
      tx.oncomplete = () => {
        const out: Record<string, string> = {}
        keys.result.forEach((k, i) => { out[String(k)] = values.result[i] as string })
        db.close()
        resolve(out)
      }
      tx.onerror = () => { db.close(); resolve({}) }
    }
  })
}

function replaceAllRows(rows: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('qm-data', 1)
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv') }
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('kv', 'readwrite')
      const store = tx.objectStore('kv')
      store.clear()
      for (const [k, v] of Object.entries(rows)) store.put(v, k)
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => { db.close(); reject(tx.error) }
    }
  })
}

/** Every row the app keeps in IndexedDB. */
export function idbRows(page: Page): Promise<Record<string, string>> {
  return page.evaluate(readAllRows)
}

/** Put the rows back exactly as given (everything else is removed). */
export function idbReplace(page: Page, rows: Record<string, string>): Promise<void> {
  return page.evaluate(replaceAllRows, rows)
}

/**
 * One data key as text: from IndexedDB once the person has been moved, from
 * localStorage before that. Poll it: writes are committed a moment after the edit.
 */
export async function storedText(page: Page, key: string): Promise<string | null> {
  const rows = await idbRows(page)
  if (key in rows) return rows[key]!
  return page.evaluate((k) => localStorage.getItem(k), key)
}

/**
 * Init script: plant these IndexedDB rows before the app reads them. It cannot
 * write IndexedDB in time, so it does what an older install would: removes the
 * person's `.idb` marker and puts the rows in localStorage, which the app then
 * moves into IndexedDB on the way in (replacing what was there). One shot per
 * tab session and tag, so a later restore is left alone.
 */
export function plantRows(arg: { rows: Record<string, string>, tag: string }) {
  const guard = `e2e-plant-${arg.tag}`
  if (sessionStorage.getItem(guard) === '1') return
  sessionStorage.setItem(guard, '1')
  const member = JSON.parse(localStorage.getItem('qm.membership') || 'null')
  if (!member) return
  localStorage.removeItem(`qm.${member.orgId}.${member.userId}.idb`)
  for (const [k, v] of Object.entries(arg.rows)) localStorage.setItem(k, v)
}
