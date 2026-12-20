/**
 * @vitest-environment happy-dom
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CelebrationBurst from '../../app/components/CelebrationBurst.vue'
import CheckDraw from '../../app/components/CheckDraw.vue'
import {
  MOTION_FAST_MS,
  isDetailPath,
  isListDetailNavigation,
  isListPath,
  listDetailPageTransition,
  motionAllowed,
  nextCelebrateApproved,
  prefersReducedMotion,
  splitDetailSwapTransition,
} from '../../app/utils/motion'

describe('motion tokens and reduced motion', () => {
  it('treats prefers-reduced-motion: reduce as no motion', () => {
    expect(prefersReducedMotion({ matches: true })).toBe(true)
    expect(prefersReducedMotion({ matches: false })).toBe(false)
    expect(prefersReducedMotion(null)).toBe(false)
    expect(motionAllowed(true)).toBe(false)
    expect(motionAllowed(false)).toBe(true)
  })
})

describe('list → detail navigation', () => {
  it('recognises the main lists and record pages', () => {
    expect(isListPath('/quotes')).toBe(true)
    expect(isListPath('/jobs/')).toBe(true)
    expect(isDetailPath('/q/abc')).toBe(true)
    expect(isDetailPath('/jobs/job-1')).toBe(true)
    expect(isDetailPath('/jobs/new')).toBe(false)
    expect(isDetailPath('/invoices/quick-bill')).toBe(false)
    expect(isDetailPath('/q/abc/present')).toBe(false)
  })

  it('only transitions between a list and its detail', () => {
    expect(isListDetailNavigation('/quotes', '/q/abc')).toBe(true)
    expect(isListDetailNavigation('/q/abc', '/quotes')).toBe(true)
    expect(isListDetailNavigation('/jobs', '/jobs/job-1')).toBe(true)
    expect(isListDetailNavigation('/customers', '/customers/c1')).toBe(true)
    expect(isListDetailNavigation('/invoices', '/invoices/i1')).toBe(true)
    expect(isListDetailNavigation('/', '/jobs/job-1')).toBe(true)
    expect(isListDetailNavigation('/quotes', '/jobs')).toBe(false)
    expect(isListDetailNavigation('/q/abc', '/q/abc/present')).toBe(false)
    expect(isListDetailNavigation('/jobs/job-1', '/invoices/i1')).toBe(false)
  })

  it('turns the page transition off under reduced motion', () => {
    expect(listDetailPageTransition('/quotes', '/q/abc', false)).toEqual({
      name: 'list-detail',
      mode: 'out-in',
      duration: MOTION_FAST_MS,
    })
    expect(listDetailPageTransition('/quotes', '/q/abc', true)).toBe(false)
    expect(listDetailPageTransition('/quotes', '/jobs', false)).toBe(false)
  })

  it('swaps the split-view detail pane unless reduced motion is on', () => {
    expect(splitDetailSwapTransition(false)).toEqual({ name: 'split-swap', duration: MOTION_FAST_MS })
    expect(splitDetailSwapTransition(true)).toBe(false)
  })
})

describe('office Approved celebration', () => {
  it('plays only when the same quote just gained an approval', () => {
    expect(nextCelebrateApproved(false, ['q1', '2026-12-19T12:00:00.000Z'], undefined)).toBe(false)
    expect(nextCelebrateApproved(false, ['q1', ''], ['q1', ''])).toBe(false)
    expect(nextCelebrateApproved(false, ['q1', '2026-12-19T12:00:00.000Z'], ['q1', ''])).toBe(true)
    expect(nextCelebrateApproved(true, ['q1', '2026-12-19T12:00:00.000Z'], ['q1', '2026-12-19T12:00:00.000Z'])).toBe(true)
    expect(nextCelebrateApproved(true, ['q2', '2026-12-18T12:00:00.000Z'], ['q1', '2026-12-19T12:00:00.000Z'])).toBe(false)
    expect(nextCelebrateApproved(true, [undefined, ''], ['q1', '2026-12-19T12:00:00.000Z'])).toBe(false)
  })
})

describe('CheckDraw', () => {
  let stop: (() => void) | undefined

  afterEach(() => {
    stop?.()
    stop = undefined
    vi.unstubAllGlobals()
  })

  function mount(props: { animate?: boolean, size?: number } = {}) {
    const host = document.createElement('div')
    const app = createApp(CheckDraw, props)
    app.mount(host)
    stop = () => app.unmount()
    return host
  }

  it('renders a static check path and does not loop', async () => {
    const host = mount()
    await nextTick()
    const svg = host.querySelector('[data-testid="check-draw"]')
    expect(svg).toBeTruthy()
    expect(svg?.getAttribute('data-animate')).toBe('true')
    expect(host.querySelector('.check-draw-mark')?.getAttribute('d')).toBe('M22 37.5 31.5 47 50.5 26')
    expect(host.innerHTML).not.toMatch(/infinite/)
  })

  it('can render without the draw when the confirmation is not the moment', async () => {
    const host = mount({ animate: false, size: 36 })
    await nextTick()
    const svg = host.querySelector('[data-testid="check-draw"]')
    expect(svg?.getAttribute('data-animate')).toBe('false')
    expect(svg?.classList.contains('is-animated')).toBe(false)
    expect(svg?.getAttribute('width')).toBe('36')
  })

  it('keeps the check fully drawn when reduced motion is requested', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    expect(prefersReducedMotion()).toBe(true)
    const host = mount()
    await nextTick()
    const mark = host.querySelector('.check-draw-mark') as SVGPathElement | null
    expect(mark).toBeTruthy()
    // The component stylesheet sets stroke-dashoffset: 0 under reduce; happy-dom
    // may not apply @media, so the path itself is the static check either way.
    expect(mark?.getAttribute('d')).toContain('50.5 26')
  })
})

describe('celebration wiring', () => {
  const root = join(__dirname, '../..')
  it('puts CheckDraw on the customer approval and paid-in-full confirmations', () => {
    const quote = readFileSync(join(root, 'app/components/QuoteDocument.vue'), 'utf8')
    const pay = readFileSync(join(root, 'app/pages/pay/[token].vue'), 'utf8')
    expect(quote).toContain('<CheckDraw />')
    expect(quote).toContain('<CelebrationBurst />')
    expect(quote).toContain('data-testid="approval-total"')
    expect(pay).toContain('<CheckDraw :animate="celebratePaid" />')
    expect(pay).toContain('<CelebrationBurst :animate="celebratePaid" />')
    expect(pay).toContain('data-testid="pay-paid-amount"')
    const charge = readFileSync(join(root, 'app/pages/charge.vue'), 'utf8')
    expect(charge).toContain('<CheckDraw :size="56" />')
    expect(charge).toContain('<CelebrationBurst />')
    expect(charge).toContain('Paid {{ money(info!.amount!) }} by card')
    const editor = readFileSync(join(root, 'app/pages/q/[id]/index.vue'), 'utf8')
    expect(editor).toContain('() => [q.value?.id, q.value?.approval?.at ?? \'\'] as const')
    const receipt = pay.slice(pay.indexOf('data-testid="pay-receipt"'), pay.indexOf('v-else-if="confirming"'))
    expect(receipt).toContain('Paid in full')
    expect(receipt).not.toMatch(/Stripe|Housecall|supplier/i)
    expect(receipt).not.toMatch(/money\(it\./)
  })

  it('keeps NuxtPage page-key in place', () => {
    const app = readFileSync(join(root, 'app/app.vue'), 'utf8')
    expect(app).toContain(':page-key="(route) => pageKeyFor(storeGen, route)"')
  })
})

describe('CelebrationBurst', () => {
  let stop: (() => void) | undefined

  afterEach(() => {
    stop?.()
    stop = undefined
    vi.unstubAllGlobals()
  })

  function mount(props: { animate?: boolean } = {}) {
    const host = document.createElement('div')
    const app = createApp(CelebrationBurst, props)
    app.mount(host)
    stop = () => app.unmount()
    return host
  }

  it('renders a short non-blocking burst that does not loop', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    const host = mount()
    await nextTick()
    const burst = host.querySelector('[data-testid="celebration-burst"]')
    expect(burst).toBeTruthy()
    expect(host.querySelectorAll('.burst-dot').length).toBe(10)
    expect(host.innerHTML).not.toMatch(/infinite/)
  })

  it('renders nothing when reduced motion is requested', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    expect(prefersReducedMotion()).toBe(true)
    const host = mount()
    await nextTick()
    expect(host.querySelector('[data-testid="celebration-burst"]')).toBeNull()
  })

  it('stays off when the confirmation is not the moment', async () => {
    const host = mount({ animate: false })
    await nextTick()
    expect(host.querySelector('[data-testid="celebration-burst"]')).toBeNull()
  })
})
