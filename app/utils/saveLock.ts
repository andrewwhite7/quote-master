/** Ignore a second tap while a save is running. A failed save unlocks so the button works again. */
export async function withSaveLock(flag: { value: boolean }, work: () => Promise<void>) {
  if (flag.value) return
  flag.value = true
  try {
    await work()
  } catch (error) {
    flag.value = false
    throw error
  }
}
