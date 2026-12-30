// Create-job date input must not add or remove a node in .job-form.
// A childList change used to dismiss the iPhone date picker (#221) and still
// shifts the calendar while it is open.
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

/** The next date with this weekday (0 = Sunday), always after today. */
function upcoming(weekday: number) {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  const delta = (weekday - d.getDay() + 7) % 7 || 7
  d.setDate(d.getDate() + delta)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const THURSDAY = upcoming(4)
const SUNDAY = upcoming(0)

export async function expectCreateDateInputKeepsFormNodes(page: Page) {
  const members = page.waitForResponse((r) => r.url().includes('/rest/v1/members') && r.ok(), { timeout: 15_000 })
  await page.goto('/jobs/new')
  await members
  await expect(page.locator('.job-form')).toBeVisible()
  await expect.poll(() => page.getByTestId('assignee-picker').getByRole('button').count()).toBeGreaterThan(0)

  const result = await page.locator('#job-date').evaluate(async (el: HTMLInputElement, dates: { thursday: string, sunday: string }) => {
    const form = el.closest('.job-form')!
    let added = 0
    let removed = 0
    const obs = new MutationObserver((records) => {
      for (const r of records) {
        added += r.addedNodes.length
        removed += r.removedNodes.length
      }
    })
    obs.observe(form, { childList: true, subtree: true })
    const fire = async (value: string) => {
      added = 0
      removed = 0
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 50))
      const confirm = form.querySelector('.confirm-row') as HTMLElement | null
      const warn = form.querySelector('.warn-box') as HTMLElement | null
      return {
        added,
        removed,
        confirmShown: !!confirm && getComputedStyle(confirm).display !== 'none',
        warnShown: !!warn && getComputedStyle(warn).display !== 'none',
        date: (document.querySelector('#job-date') as HTMLInputElement).value,
      }
    }
    const thursday = await fire(dates.thursday)
    const sunday = await fire(dates.sunday)
    obs.disconnect()
    return { thursday, sunday }
  }, { thursday: THURSDAY, sunday: SUNDAY })

  expect(result.thursday).toEqual({ added: 0, removed: 0, confirmShown: true, warnShown: false, date: THURSDAY })
  expect(result.sunday).toEqual({ added: 0, removed: 0, confirmShown: true, warnShown: true, date: SUNDAY })
  await expect(page.getByRole('alert').filter({ hasText: 'closed on Sundays' })).toBeVisible()
}
