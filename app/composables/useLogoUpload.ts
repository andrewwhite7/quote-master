import { ref, watch, onScopeDispose } from 'vue'
import type { Sync } from '~/utils/sync'

// Keep a small journal, not image data, in the same account cache as settings.
// A reload loses the browser's File, so retry then opens the picker again.
export function useLogoUpload(key: string, settings: { logo?: string }, sync: Sync,
  upload: (file: File) => Promise<string>, remove: (url: string) => void) {
  const busy = ref(false)
  const message = ref('')
  const pending = ref(false)
  let file: File | undefined
  let disposed = false
  onScopeDispose(() => { disposed = true })

  function checkSync() {
    const raw = localStorage.getItem(key)
    if (!raw) return
    let record: { url?: string, old?: string } | null = null
    try { record = JSON.parse(raw) } catch { /* Treat a broken entry as interrupted. */ }
    const { url, old } = record ?? {}
    if (!url || settings.logo !== url) {
      pending.value = false
      // No url: the file was lost on reload. Say so once, then drop the marker
      // so the same sentence does not return on every later visit.
      // A url that no longer matches the logo finished uploading; another save
      // replaced it. That is not an interrupted upload.
      message.value = url ? '' : 'Logo upload interrupted. Choose the image again to retry.'
      localStorage.removeItem(key)
      return
    }
    pending.value = true
    if (sync.status.settingsPending || !sync.status.lastSynced) return
    pending.value = false
    localStorage.removeItem(key)
    if (typeof old === 'string' && old !== url) remove(old)
  }
  checkSync()
  watch(() => [sync.status.settingsPending, sync.status.lastSynced], () => {
    if (pending.value) checkSync()
  })

  async function start(image: File) {
    if (busy.value || pending.value) return
    file = image
    busy.value = true
    message.value = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      localStorage.setItem(key, '{}')
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Logo upload timed out. Try again.')), 45000)
      })
      const url = await Promise.race([upload(image), timeout])
      if (disposed) return
      localStorage.setItem(key, JSON.stringify({ url, old: settings.logo }))
      settings.logo = url
      pending.value = true
      file = undefined
      sync.changed()
    } catch (err) {
      message.value = err instanceof Error ? err.message : 'Logo upload failed. Try again.'
    } finally {
      clearTimeout(timer)
      busy.value = false
    }
  }

  function retry(input: HTMLInputElement | null) {
    if (pending.value) void sync.run()
    else if (file) void start(file)
    else input?.click()
  }

  function clear() {
    file = undefined
    pending.value = false
    message.value = ''
    localStorage.removeItem(key)
  }
  return { busy, message, pending, start, retry, clear }
}
