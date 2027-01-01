import { expect, it } from 'vitest'
import { withSaveLock } from '../../app/utils/saveLock'

it('unlocks Create job after a failed save and ignores a second tap while saving', async () => {
  const saving = { value: false }
  let runs = 0
  const first = withSaveLock(saving, async () => {
    runs++
    await withSaveLock(saving, async () => { runs++ })
    throw new Error('Add the customer’s name.')
  })
  await expect(first).rejects.toThrow(/customer/)
  expect(runs).toBe(1)
  expect(saving.value).toBe(false)
  await withSaveLock(saving, async () => { runs++ })
  expect(runs).toBe(2)
  expect(saving.value).toBe(true)
})
