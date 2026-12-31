<script setup lang="ts">
import type { Job } from '~/utils/types'
import type { PhotoView } from '~/composables/usePhotos'
import { PHOTO_GIVE_UP_HINT } from '~/utils/photoUpload'

const props = defineProps<{
  jobId?: string
  customerId?: string
  equipmentId?: string
  job?: Job
  addable?: boolean
}>()

const photoApi = usePhotos()

const fileInput = ref<HTMLInputElement | null>(null)
const adding = ref(false)
const photoError = ref('')

const urls = reactive<Record<string, string>>({})
const unavailable = reactive<Record<string, boolean>>({})
const loadingUrls = new Set<string>()
const objectUrls = new Set<string>()
let disposed = false

const viewer = ref<PhotoView | null>(null)
const viewerUrl = ref('')
const viewerUnavailable = ref(false)
const closeButton = ref<HTMLButtonElement | null>(null)
let viewerObjectUrl = ''

const stateLabels: Record<PhotoView['status'], string> = {
  queued: 'Queued',
  uploading: 'Uploading…',
  uploaded: 'Uploaded',
  failed: 'Failed',
}

function stateLabel(status: PhotoView['status']) {
  return stateLabels[status]
}

function message(e: unknown) {
  return e instanceof Error ? e.message : 'Something went wrong.'
}

const photos = computed<PhotoView[]>(() => {
  if (props.jobId) return photoApi.photosForJob(props.jobId).value
  if (props.customerId) return photoApi.photosForCustomer(props.customerId).value
  if (props.equipmentId) return photoApi.photosForEquipment(props.equipmentId).value
  if (props.job) return photoApi.photosForJob(props.job.id).value
  return []
})

async function loadUrl(photo: PhotoView, force = false) {
  if (disposed || loadingUrls.has(photo.id)) return
  if (!force && (urls[photo.id] || unavailable[photo.id])) return
  loadingUrls.add(photo.id)
  try {
    const url = await photoApi.urlFor(photo)
    if (disposed) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      return
    }
    if (url) {
      if (url.startsWith('blob:')) objectUrls.add(url)
      urls[photo.id] = url
      unavailable[photo.id] = false
    } else {
      delete urls[photo.id]
      unavailable[photo.id] = true
    }
  } catch {
    if (!disposed) unavailable[photo.id] = true
  } finally {
    loadingUrls.delete(photo.id)
  }
}

watch(photos, (list) => {
  for (const photo of list) {
    if (!urls[photo.id] && !unavailable[photo.id]) void loadUrl(photo)
  }
}, { immediate: true })

function retryPreviews() {
  for (const photo of photos.value) {
    if (urls[photo.id]) continue
    unavailable[photo.id] = false
    void loadUrl(photo, true)
  }
}

function pickFiles() {
  fileInput.value?.click()
}

async function addPhotos(event: Event) {
  const input = event.target as HTMLInputElement
  const files = input.files
  if (!files?.length || !props.job) return
  adding.value = true
  photoError.value = ''
  try {
    await photoApi.addFiles(files, props.job)
  } catch (e) {
    photoError.value = message(e)
  } finally {
    adding.value = false
    // Let the same file be picked again after a failure.
    input.value = ''
  }
}

async function retryUpload(id: string) {
  photoError.value = ''
  try {
    await photoApi.retry(id)
  } catch (e) {
    photoError.value = message(e)
  }
}

async function discardPhoto(photo: PhotoView) {
  if (!confirm('Discard this photo? It will be removed from this device.')) return
  photoError.value = ''
  try {
    await photoApi.remove(photo)
  } catch (e) {
    photoError.value = message(e)
  }
}

function failureText(photo: PhotoView) {
  if (photo.giveUp) return PHOTO_GIVE_UP_HINT
  return photo.error || 'Upload failed.'
}

async function openViewer(photo: PhotoView) {
  if (photo.status !== 'uploaded') return
  if (viewerObjectUrl) {
    URL.revokeObjectURL(viewerObjectUrl)
    viewerObjectUrl = ''
  }
  viewer.value = photo
  viewerUrl.value = ''
  viewerUnavailable.value = false
  const url = await photoApi.urlFor(photo)
  if (disposed || viewer.value?.id !== photo.id) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    return
  }
  if (!url) {
    viewerUnavailable.value = true
    return
  }
  if (url.startsWith('blob:')) viewerObjectUrl = url
  viewerUrl.value = url
  nextTick(() => closeButton.value?.focus())
}

function closeViewer() {
  viewer.value = null
  viewerUrl.value = ''
  viewerUnavailable.value = false
  if (viewerObjectUrl) {
    URL.revokeObjectURL(viewerObjectUrl)
    viewerObjectUrl = ''
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && viewer.value) closeViewer()
}

onMounted(() => {
  window.addEventListener('online', retryPreviews)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('online', retryPreviews)
  document.removeEventListener('keydown', onKeydown)
  for (const url of objectUrls) URL.revokeObjectURL(url)
  objectUrls.clear()
  if (viewerObjectUrl) URL.revokeObjectURL(viewerObjectUrl)
  viewerObjectUrl = ''
})
</script>

<template>
  <section class="photos" aria-label="Photos">
    <div v-if="addable && job" class="photo-actions">
      <button type="button" class="btn soft" :disabled="adding" @click="pickFiles">
        {{ adding ? 'Adding…' : 'Add photos' }}
      </button>
      <input
        ref="fileInput"
        class="photo-file-input"
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        tabindex="-1"
        aria-hidden="true"
        @change="addPhotos"
      >
    </div>

    <p v-if="photoError" class="photo-alert" role="alert">{{ photoError }}</p>
    <p v-if="!photos.length" class="empty-photos muted">No photos yet.</p>

    <ul v-else class="photo-grid">
      <li v-for="photo in photos" :key="photo.id" class="photo-card">
        <button
          type="button"
          class="photo-thumb"
          :disabled="photo.status !== 'uploaded'"
          :aria-label="photo.status === 'uploaded' ? 'View photo full screen' : `${stateLabel(photo.status)} photo`"
          @click="openViewer(photo)"
        >
          <img
            v-if="urls[photo.id] && !unavailable[photo.id]"
            :src="urls[photo.id]"
            :alt="photo.caption || 'Job photo'"
            loading="lazy"
            @error="unavailable[photo.id] = true"
          >
          <span v-else class="photo-placeholder">
            <span>{{ stateLabel(photo.status) }}</span>
            <small>{{ unavailable[photo.id] ? 'Preview unavailable' : 'Loading preview…' }}</small>
          </span>
          <span class="chip photo-state" :class="photo.status">{{ stateLabel(photo.status) }}</span>
        </button>

        <div v-if="photo.status === 'failed'" class="photo-failure">
          <p class="photo-error" role="status">{{ failureText(photo) }}</p>
          <p v-if="photo.giveUp && photo.error" class="photo-error-detail">{{ photo.error }}</p>
          <div class="photo-failure-actions">
            <button type="button" class="btn sm danger" @click="retryUpload(photo.id)">Retry</button>
            <button type="button" class="btn sm" @click="discardPhoto(photo)">Discard</button>
          </div>
        </div>
        <p v-else-if="photo.caption" class="photo-caption">{{ photo.caption }}</p>
      </li>
    </ul>

    <Teleport to="body">
      <div
        v-if="viewer"
        class="photo-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="Full-resolution photo"
        @click.self="closeViewer"
      >
        <button ref="closeButton" type="button" class="btn viewer-close" aria-label="Close photo viewer" @click="closeViewer">
          Close
        </button>
        <img
          v-if="viewerUrl && !viewerUnavailable"
          class="viewer-image"
          :src="viewerUrl"
          :alt="viewer.caption || 'Full-resolution job photo'"
          @error="viewerUnavailable = true"
        >
        <div v-else class="viewer-fallback">
          <p>Photo unavailable</p>
          <p>Reconnect to load this photo, or try again later.</p>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.photos { margin-top: var(--space-3); }
.photo-actions { position: relative; display: flex; justify-content: flex-end; margin-bottom: var(--space-3); }
/* Not display:none: WebKit will not open a file input, or fire its change
   event, when the control is hidden that way. The button is what people see. */
.photo-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  opacity: 0;
  border: 0;
}
.photo-alert {
  margin: 0 0 var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-error);
  border-radius: var(--qm-radius-md);
  background: var(--color-error-container);
  color: var(--color-on-error-container);
  font-size: var(--text-md);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.empty-photos { padding: var(--space-5) var(--space-4); text-align: center; }

.photo-grid {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: var(--space-3);
}
.photo-card {
  min-width: 0;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--line);
  border-radius: var(--qm-radius-lg);
  box-shadow: var(--qm-shadow-sm);
}
.photo-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 1;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: var(--color-surface-variant);
  text-align: left;
}
.photo-thumb:disabled { opacity: 1; }
.photo-thumb:focus-visible { outline: 3px solid var(--color-secondary); outline-offset: -3px; }
.photo-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.photo-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: var(--space-3);
  color: var(--color-on-surface-variant);
  font-size: var(--qm-text-sm);
  font-weight: 600;
  text-align: center;
}
.photo-placeholder small { color: var(--color-text-muted); font-size: var(--qm-text-xs); font-weight: 500; }
.photo-state {
  position: absolute;
  left: var(--space-2);
  bottom: var(--space-2);
  max-width: calc(100% - var(--space-4));
  text-transform: none;
  pointer-events: none;
  box-shadow: 0 1px 4px rgba(15, 23, 42, .16);
}
.photo-state.queued { background: var(--color-surface-container); color: var(--color-on-surface-variant); }
.photo-state.uploading { background: var(--color-secondary-container); color: var(--color-secondary); }
.photo-state.uploaded { background: var(--color-success-container); color: var(--color-success); }
.photo-state.failed { background: var(--color-error-container); color: var(--color-error); }
.photo-failure { padding: var(--space-3); }
.photo-error {
  margin: 0 0 var(--space-2);
  color: var(--color-error);
  font-size: var(--qm-text-sm);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.photo-error-detail {
  margin: 0 0 var(--space-2);
  color: var(--color-on-surface-variant);
  font-size: var(--qm-text-xs);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.photo-failure-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.photo-failure .btn { width: 100%; min-height: 44px; }
.photo-caption {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  color: var(--color-on-surface-variant);
  font-size: var(--qm-text-sm);
  overflow-wrap: anywhere;
}

.photo-viewer {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--safe-top) + var(--space-12)) var(--space-3) calc(var(--safe-bottom) + var(--space-4));
  background: rgba(0, 0, 0, .94);
}
.viewer-image { display: block; max-width: 100%; max-height: 100%; object-fit: contain; }
.viewer-close {
  position: absolute;
  top: calc(var(--safe-top) + var(--space-3));
  right: var(--space-3);
  z-index: 1;
  min-width: 44px;
  min-height: 44px;
}
.viewer-fallback { padding: var(--space-6); color: #fff; text-align: center; }
.viewer-fallback p { margin: 0 0 var(--space-2); }
.viewer-fallback p:first-child { font-size: var(--qm-text-lg); font-weight: 700; }

@media (max-width: 420px) {
  .photo-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
}
</style>