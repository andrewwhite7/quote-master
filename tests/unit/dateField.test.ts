/**
 * @vitest-environment happy-dom
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import DateField from '../../app/components/DateField.vue'
import { fieldGesture, parseDate, placeCalendar } from '../../app/utils/dateField'

describe('parseDate', () => {
  it('accepts an empty field and both typed shapes', () => {
    expect(parseDate('')).toBe('')
    expect(parseDate('  ')).toBe('')
    expect(parseDate('2026-12-31')).toBe('2026-12-31')
    expect(parseDate('2026-1-2')).toBe('2026-01-02')
    expect(parseDate('12/31/2026')).toBe('2026-12-31')
    expect(parseDate('12-31-2026')).toBe('2026-12-31')
    expect(parseDate('2/3/2026')).toBe('2026-02-03')
  })

  it('rejects a date that is not a real day', () => {
    expect(parseDate('nope')).toBeNull()
    expect(parseDate('13/01/2026')).toBeNull()
    expect(parseDate('2026-02-31')).toBeNull()
    expect(parseDate('2026-00-10')).toBeNull()
    expect(parseDate('12/31/26')).toBeNull()
  })
})

describe('fieldGesture', () => {
  it('lets a mouse click type, and a finger tap open the calendar', () => {
    expect(fieldGesture('mouse', false, false)).toBe('type')
    expect(fieldGesture('mouse', false, true)).toBe('type')
    expect(fieldGesture('touch', false, false)).toBe('open')
    expect(fieldGesture('pen', false, false)).toBe('open')
  })

  it('keeps typing when the field is already being edited, and a second tap types', () => {
    expect(fieldGesture('touch', true, false)).toBe('type')
    expect(fieldGesture('touch', true, true)).toBe('type')
    expect(fieldGesture('touch', false, true)).toBe('close-to-type')
  })
})

describe('placeCalendar', () => {
  const viewport = { width: 393, height: 852 }

  it('opens below a field near the top, aligned to the field’s right edge', () => {
    const box = placeCalendar({ top: 100, right: 370, bottom: 148, left: 16 }, viewport, true)
    expect(box).toEqual({ top: 152, left: 24, width: 346, maxHeight: 692 })
  })

  it('opens above a field that sits on the bottom edge', () => {
    const box = placeCalendar({ top: 780, right: 370, bottom: 828, left: 16 }, viewport, true)
    expect(box).toEqual({ top: 336, left: 24, width: 346, maxHeight: 440 })
  })

  it('keeps a wide touch calendar inside a narrow viewport', () => {
    const box = placeCalendar({ top: 80, right: 180, bottom: 128, left: 8 }, { width: 200, height: 500 }, true)
    expect(box.width).toBe(184)
    expect(box.left).toBeGreaterThanOrEqual(8)
    expect(box.left + box.width).toBeLessThanOrEqual(192)
  })

  it('uses the desktop width for a fine pointer', () => {
    const box = placeCalendar({ top: 100, right: 800, bottom: 148, left: 400 }, { width: 1280, height: 800 }, false)
    expect(box.width).toBe(304)
    expect(box.top).toBe(152)
    expect(box.left).toBe(496)
  })
})

describe('DateField', () => {
  let stop: (() => void) | undefined

  afterEach(() => {
    stop?.()
    stop = undefined
    document.body.innerHTML = ''
  })

  function mount(opts: { value?: string, max?: string } = {}) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const state = reactive({ value: opts.value ?? '' })
    const app = createApp({
      setup() {
        return () => h(DateField, {
          id: 'job-date',
          max: opts.max,
          modelValue: state.value,
          'onUpdate:modelValue': (v: string) => { state.value = v },
        })
      },
    })
    app.mount(host)
    stop = () => app.unmount()
    return state
  }
  const field = () => document.getElementById('job-date') as HTMLInputElement
  const calendar = () => document.querySelector('[data-testid="calendar"]')
  const press = (el: Element, type: string, pointerType: string) => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType }))
  }

  it('does not open a native date input', () => {
    const src = readFileSync(join(process.cwd(), 'app/components/DateField.vue'), 'utf8')
    const code = src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code.includes('showPicker')).toBe(false)
    expect(code.includes('type="date"')).toBe(false)
    expect(code.includes('native-picker')).toBe(false)
  })

  it('a mouse press in the field does not open the calendar', async () => {
    mount()
    await nextTick()
    press(field(), 'pointerdown', 'mouse')
    await nextTick()
    expect(calendar()).toBeNull()
  })

  it('a finger tap opens the calendar and the same gesture does not close it', async () => {
    const state = mount()
    await nextTick()
    const input = field()
    // WebKit fires pointerdown before touchstart. Opening must not be undone
    // when touchstart then sees the calendar already open.
    press(input, 'pointerdown', 'touch')
    input.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(calendar()).not.toBeNull()
    expect(document.querySelector('input[type="date"]')).toBeNull()

    const day = calendar()!.querySelector('.cal-day:not(.out)') as HTMLButtonElement
    const iso = day.dataset.date!
    // A press on a day is inside the dialog, so the outside-tap listener must not close it.
    press(day, 'pointerdown', 'touch')
    await nextTick()
    expect(calendar()).not.toBeNull()
    day.click()
    await nextTick()
    expect(state.value).toBe(iso)
    expect(field().value).toBe(iso)
    expect(calendar()).toBeNull()
  })

  it('touchstart before pointerdown also leaves the calendar open', async () => {
    mount()
    await nextTick()
    const input = field()
    input.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    press(input, 'pointerdown', 'touch')
    await nextTick()
    expect(calendar()).not.toBeNull()
    expect(calendar()!.querySelector('.cal-type')).not.toBeNull()
  })

  it('a finger tap on the calendar button opens the calendar and keeps it open', async () => {
    mount()
    await nextTick()
    const btn = document.querySelector('button[aria-label="Open calendar"]') as HTMLButtonElement
    press(btn, 'pointerdown', 'touch')
    btn.click()
    await nextTick()
    expect(calendar()).not.toBeNull()
    expect(calendar()!.querySelector('.cal-type')).not.toBeNull()
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }))
    await nextTick()
    expect(calendar()).toBeNull()
  })

  it('will not pick a day after max', async () => {
    const state = mount({ value: '2026-01-15', max: '2026-01-15' })
    await nextTick()
    const btn = document.querySelector('button[aria-label="Open calendar"]') as HTMLButtonElement
    press(btn, 'pointerdown', 'mouse')
    btn.click()
    await nextTick()
    const later = calendar()!.querySelector('.cal-day[data-date="2026-01-16"]') as HTMLButtonElement
    const same = calendar()!.querySelector('.cal-day[data-date="2026-01-15"]') as HTMLButtonElement
    expect(later.disabled).toBe(true)
    later.click()
    expect(state.value).toBe('2026-01-15')
    expect(calendar()).not.toBeNull()
    same.click()
    await nextTick()
    expect(state.value).toBe('2026-01-15')
    expect(calendar()).toBeNull()
  })

  it('a mouse click on the calendar button opens the grid without the type row', async () => {
    mount()
    await nextTick()
    const btn = document.querySelector('button[aria-label="Open calendar"]') as HTMLButtonElement
    press(btn, 'pointerdown', 'mouse')
    btn.click()
    await nextTick()
    expect(calendar()).not.toBeNull()
    expect(calendar()!.querySelector('.cal-type')).toBeNull()
  })
})
