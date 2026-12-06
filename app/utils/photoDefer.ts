import { ref } from 'vue'

/** Shown when a photo arrived while this tab was unconfirmed and the hold was then lost. */
export const PHOTO_NOT_SAVED = "This photo wasn't saved. SquatchFlow is open in another tab. Use that tab to add it."

export const photoHoldError = ref('')

type Pending = {
  go: () => Promise<void>
  reject: (error: unknown) => void
}

const queue: Pending[] = []

/**
 * Hold a photo add, delete, or retry until the resume check confirms this tab.
 * The returned promise settles when that work runs, or rejects if the hold is lost.
 */
export function enqueuePhotoWork(go: () => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    queue.push({
      go: async () => {
        await go()
        resolve()
      },
      reject,
    })
  })
}

/** Run photo work that waited out the resume check. */
export async function replayPhotoWork(): Promise<void> {
  const batch = queue.splice(0, queue.length)
  for (const item of batch) {
    try {
      await item.go()
    } catch (error) {
      item.reject(error)
    }
  }
}

/** The hold was lost. Tell the person the photo was not saved. */
export function failPhotoWork() {
  const batch = queue.splice(0, queue.length)
  if (!batch.length) return
  photoHoldError.value = PHOTO_NOT_SAVED
  const error = new Error(PHOTO_NOT_SAVED)
  for (const item of batch) item.reject(error)
}

export function clearPhotoHoldError() {
  photoHoldError.value = ''
}

export function resetPhotoWork() {
  queue.splice(0, queue.length)
  photoHoldError.value = ''
}
