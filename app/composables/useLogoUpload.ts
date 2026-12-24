import { ref, watch, onScopeDispose, toValue, type MaybeRefOrGetter } from 'vue'
import type { Sync } from '~/utils/sync'

// Keep a small journal, not image data, in the same account cache as settings.
// A reload loses the browser's File, so retry then opens the picker again.
export function useLogoUpload(
  key: MaybeRefOrGetter<string>,
  settings: MaybeRefOrGetter<{ logo?: string }>,
  sync: MaybeRefOrGetter<Sync>,
  upload: (file: File) => Promise<string>,
  remove: (url: string) => void,
) {
  const busy = ref(false)
  const message = ref('')
  const pending = ref(false)
  let file: File | undefined
  let disposed = false
  onScopeDispose(() => { disposed = true })

  const currentKey = () => toValue(key)
  const currentSettings = () => toValue(settings)
  const currentSync = () => toValue(sync)

  function checkSync() {
    const raw = localStorage.getItem(currentKey())
    if (!raw) return
    let record: { url?: string, old?: string } | null = null
    try { record = JSON.parse(raw) } catch { /* Treat a broken entry as interrupted. */ }
    const { url, old } = record ?? {}
    if (!url || currentSettings().logo !== url) {
      pending.value = false
      // No url: the file was lost on reload. Say so once, then drop the marker
      // so the same sentence does not return on every later visit.
      // A url that no longer matches the logo finished uploading; another save
      // replaced it. That is not an interrupted upload.
      message.value = url ? '' : 'Logo upload interrupted. Choose the image again to retry.'
      localStorage.removeItem(currentKey())
      return
    }
    pending.value = true
    if (currentSync().status.settingsPending || !currentSync().status.lastSynced) return
    pending.value = false
    localStorage.removeItem(currentKey())
    if (typeof old === 'string' && old !== url) remove(old)
  }
  checkSync()
  watch(() => [toValue(sync).status.settingsPending, toValue(sync).status.lastSynced, toValue(key)], () => {
    if (pending.value) checkSync()
  })

  async function start(image: File) {
    if (busy.value || pending.value) return
    file = image
    busy.value = true
    message.value = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const startedKey = currentKey()
      const startedSettings = currentSettings()
      const startedSync = currentSync()
      localStorage.setItem(startedKey, '{}')
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Logo upload timed out. Try again.')), 45000)
      })
      const url = await Promise.race([upload(image), timeout])
      if (disposed) return
      // A company switch mid-upload must not write Org A's logo into Org B.
      if (currentKey() !== startedKey) return
      localStorage.setItem(startedKey, JSON.stringify({ url, old: startedSettings.logo }))
      startedSettings.logo = url
      pending.value = true
      file = undefined
      startedSync.changed()
    } catch (err) {
      message.value = err instanceof Error ? err.message : 'Logo upload failed. Try again.'
    } finally {
      clearTimeout(timer)
      busy.value = false
    }
  }

  function retry(input: HTMLInputElement | null) {
    if (pending.value) void currentSync().run()
    else if (file) void start(file)
    else input?.click()
  }

  function clear() {
    file = undefined
    pending.value = false
    message.value = ''
    localStorage.removeItem(currentKey())
  }
  return { busy, message, pending, start, retry, clear }
}
