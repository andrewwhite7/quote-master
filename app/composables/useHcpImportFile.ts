import { ref } from 'vue'

export function useHcpImportFile(clearPreview: () => void) {
  const fileInput = ref<HTMLInputElement>()
  const notice = ref('')

  // Clear before opening the picker so choosing the same CSV fires change.
  function resetFile() {
    if (fileInput.value) fileInput.value.value = ''
    notice.value = ''
    clearPreview()
  }

  function cancelPreview() {
    resetFile()
    notice.value = 'Preview canceled. Nothing was imported.'
  }

  function selectedFile(event: Event) {
    // A change can also clear the selection without a preceding click.
    notice.value = ''
    clearPreview()
    return (event.target as HTMLInputElement).files?.[0]
  }

  return { fileInput, notice, resetFile, cancelPreview, selectedFile }
}
