import { test, expect, newQuote, dbQuote } from './fixtures'

// Field-first, tap-don't-type (Andrew's standing rule): quantities by
// stepper, the customer note by voice.

test('quantity steps with − and + instead of typing', async ({ page, team }) => {
  const id = await newQuote(page)
  const opt = page.locator('.opt-ed').first()
  await opt.locator('.summary').click()
  const item = opt.locator('.item').first()
  const qty = item.locator('input.qty')
  await expect(qty).toHaveValue('1')
  await expect(item.getByRole('button', { name: 'Decrease quantity' })).toBeDisabled()
  await item.getByRole('button', { name: 'Increase quantity' }).click()
  await item.getByRole('button', { name: 'Increase quantity' }).click()
  await expect(qty).toHaveValue('3')
  await item.getByRole('button', { name: 'Decrease quantity' }).click()
  await expect(qty).toHaveValue('2')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.options[0].items[0].qty).toBe(2)
})

test('the customer note can be dictated, adding to what’s there', async ({ page, team }) => {
  // A stand-in for the browser's speech recognition that "hears" a phrase.
  await page.addInitScript(() => {
    class FakeRecognition {
      lang = ''; interimResults = false; continuous = false
      onresult: ((e: unknown) => void) | null = null
      onend: (() => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      start() { setTimeout(() => { this.onresult?.({ results: [[{ transcript: 'both springs are worn out' }]] }); this.onend?.() }, 50) }
      stop() { this.onend?.() }
    }
    const w = window as unknown as { webkitSpeechRecognition: unknown, SpeechRecognition: unknown }
    w.SpeechRecognition = FakeRecognition
    w.webkitSpeechRecognition = FakeRecognition
  })
  const id = await newQuote(page)
  const note = page.getByRole('textbox', { name: 'Note to customer' })
  await note.fill('Checked the door.')
  await page.getByRole('button', { name: 'Dictate' }).click()
  await expect(note).toHaveValue('Checked the door. Both springs are worn out.')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('Checked the door. Both springs are worn out.')
})

test('Dictate is a mic icon with a tooltip, and the mic message stays hidden until a real denial', async ({ page }) => {
  await page.addInitScript(() => {
    let state: PermissionState = 'prompt'
    navigator.permissions.query = (async () => ({ state, addEventListener() {}, removeEventListener() {} })) as typeof navigator.permissions.query
    class FakeRecognition {
      lang = ''; interimResults = false; continuous = false
      onresult: ((e: unknown) => void) | null = null
      onend: (() => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      start() { this.onerror?.({ error: 'not-allowed' }) }
      stop() { this.onend?.() }
    }
    const w = window as unknown as { webkitSpeechRecognition: unknown, SpeechRecognition: unknown, __mic: (s: PermissionState) => void }
    w.SpeechRecognition = FakeRecognition
    w.webkitSpeechRecognition = FakeRecognition
    w.__mic = (s) => { state = s }
  })
  await newQuote(page)
  const dictate = page.getByRole('button', { name: 'Dictate', exact: true })
  await expect(dictate).toBeVisible()
  expect((await dictate.innerText()).trim()).not.toMatch(/Dictate/)
  await expect(page.getByText('Allow the microphone to dictate.')).toHaveCount(0)
  await dictate.hover()
  await expect(page.getByRole('tooltip', { name: 'Dictate' })).toBeVisible()
  // Speech recognition says not-allowed before anyone answers the prompt: no message.
  await dictate.click()
  await page.waitForTimeout(250)
  await expect(page.getByText('Allow the microphone to dictate.')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __mic: (s: PermissionState) => void }).__mic('denied'))
  await dictate.click()
  await expect(page.getByText('Allow the microphone to dictate.')).toBeVisible()
})

test('a missing microphone is reported only after Dictate is tapped', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeRecognition {
      lang = ''; interimResults = false; continuous = false
      onresult: ((e: unknown) => void) | null = null
      onend: (() => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      start() { this.onerror?.({ error: 'audio-capture' }) }
      stop() {}
    }
    const w = window as unknown as { webkitSpeechRecognition: unknown, SpeechRecognition: unknown }
    w.SpeechRecognition = FakeRecognition
    w.webkitSpeechRecognition = FakeRecognition
  })
  await newQuote(page)
  await expect(page.getByText('No microphone is available.')).toHaveCount(0)
  await page.getByRole('button', { name: 'Dictate', exact: true }).click()
  await expect(page.getByText('No microphone is available.')).toBeVisible()
})

test('no Dictate button where the browser can’t do speech', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition
  })
  await newQuote(page)
  await expect(page.getByRole('textbox', { name: 'Note to customer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Dictate' })).toHaveCount(0)
})
