import { expect, it, vi } from 'vitest'
import { useHcpImportFile } from '~/composables/useHcpImportFile'

it('discards the preview and file on Cancel and clears the notice on reselection', () => {
  const clear = vi.fn()
  const picker = useHcpImportFile(clear)
  const input = { value: 'customers.csv' } as HTMLInputElement
  picker.fileInput.value = input
  picker.cancelPreview()
  expect(clear).toHaveBeenCalledOnce()
  expect(input.value).toBe('')
  expect(picker.notice.value).toContain('Nothing was imported')
  const file = { name: 'customers.csv' }
  expect(picker.selectedFile({ target: { files: [file] } } as unknown as Event)).toBe(file)
  expect(picker.notice.value).toBe('')
})

it('discards the preview even when change supplies no file', () => {
  const clear = vi.fn()
  const picker = useHcpImportFile(clear)
  expect(picker.selectedFile({ target: { files: [] } } as unknown as Event)).toBeUndefined()
  expect(clear).toHaveBeenCalledOnce()
})
