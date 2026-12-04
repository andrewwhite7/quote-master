import { reactive } from 'vue'

// One app-wide toast with an optional action ("Undo"). Survives navigation,
// so "Quote deleted · Undo" still shows after leaving the quote screen.
const toast = reactive<{ text: string, action?: { label: string, run: () => void }, id: number }>({ text: '', id: 0 })
let timer: ReturnType<typeof setTimeout> | undefined

export function useAppToast() {
  function show(text: string, action?: { label: string, run: () => void }, ms = action ? 6000 : 2400) {
    clearTimeout(timer)
    toast.text = text
    toast.action = action
    toast.id++
    timer = setTimeout(hide, ms)
  }
  function hide() {
    toast.text = ''
    toast.action = undefined
  }
  return { toast, show, hide }
}
