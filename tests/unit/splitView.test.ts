import { describe, expect, it } from 'vitest'
import {
  SPLIT_EMPTY,
  SPLIT_LIST_MAX_PX,
  SPLIT_LIST_MIN_PX,
  SPLIT_MIN_WIDTH,
  firstVisibleId,
  isSplitWidth,
  rowIsSelected,
  showSplitEmptyPrompt,
  skipSplitPageTransition,
  splitDetailPath,
  splitKindForPath,
  splitListPath,
  splitListWidth,
  splitPaneForPath,
  splitSelectedId,
  splitViewActive,
} from '../../app/utils/splitView'

describe('split view width', () => {
  it('turns on at 1024px for desktop and iPad landscape, and stays off below that', () => {
    expect(SPLIT_MIN_WIDTH).toBe(1024)
    expect(isSplitWidth(375)).toBe(false)
    expect(isSplitWidth(768)).toBe(false)
    expect(isSplitWidth(1023)).toBe(false)
    expect(isSplitWidth(1024)).toBe(true)
    expect(isSplitWidth(1280)).toBe(true)
    expect(isSplitWidth(Number.NaN)).toBe(false)
  })

  it('keeps the list pane between 360 and 400px on wide screens', () => {
    expect(splitListWidth(375)).toBe(0)
    expect(splitListWidth(768)).toBe(0)
    expect(splitListWidth(1024)).toBe(SPLIT_LIST_MIN_PX)
    expect(splitListWidth(1280)).toBeGreaterThanOrEqual(SPLIT_LIST_MIN_PX)
    expect(splitListWidth(1280)).toBeLessThanOrEqual(SPLIT_LIST_MAX_PX)
    expect(splitListWidth(1600)).toBe(SPLIT_LIST_MAX_PX)
  })
})

describe('split view routes', () => {
  it('maps Jobs, Quotes, and Customers list and detail paths', () => {
    expect(splitKindForPath('/jobs')).toBe('jobs')
    expect(splitKindForPath('/jobs/job-1')).toBe('jobs')
    expect(splitKindForPath('/quotes')).toBe('quotes')
    expect(splitKindForPath('/q/abc')).toBe('quotes')
    expect(splitKindForPath('/customers')).toBe('customers')
    expect(splitKindForPath('/customers/c1')).toBe('customers')
    expect(splitPaneForPath('/jobs')).toBe('list')
    expect(splitPaneForPath('/jobs/job-1')).toBe('detail')
    expect(splitPaneForPath('/quotes')).toBe('list')
    expect(splitPaneForPath('/q/abc')).toBe('detail')
    expect(splitSelectedId('/jobs/job-1')).toBe('job-1')
    expect(splitSelectedId('/q/abc')).toBe('abc')
    expect(splitSelectedId('/customers/c1')).toBe('c1')
    expect(splitSelectedId('/jobs')).toBe('')
    expect(splitListPath('quotes')).toBe('/quotes')
    expect(splitDetailPath('quotes', 'abc')).toBe('/q/abc')
    expect(splitDetailPath('jobs', 'job-1')).toBe('/jobs/job-1')
  })

  it('leaves new, edit, present, and other screens out of the split shell', () => {
    expect(splitKindForPath('/jobs/new')).toBeNull()
    expect(splitKindForPath('/jobs/job-1/edit')).toBeNull()
    expect(splitKindForPath('/q/abc/present')).toBeNull()
    expect(splitKindForPath('/')).toBeNull()
    expect(splitKindForPath('/invoices/i1')).toBeNull()
    expect(splitPaneForPath('/settings')).toBeNull()
    expect(splitViewActive('/jobs', 768)).toBe(false)
    expect(splitViewActive('/jobs', 1024)).toBe(true)
    expect(splitViewActive('/jobs/new', 1280)).toBe(false)
  })
})

describe('split view selection', () => {
  it('highlights the row that matches the detail URL', () => {
    expect(rowIsSelected('job-1', 'job-1')).toBe(true)
    expect(rowIsSelected('job-1', 'job-2')).toBe(false)
    expect(rowIsSelected('job-1', '')).toBe(false)
    expect(rowIsSelected('', 'job-1')).toBe(false)
  })

  it('can name the first visible row without rewriting the list URL', () => {
    expect(firstVisibleId(['a', 'b'])).toBe('a')
    expect(firstVisibleId(['', 'b'])).toBe('b')
    expect(firstVisibleId([])).toBe('')
    expect(showSplitEmptyPrompt('/jobs', 1280)).toBe(true)
    expect(showSplitEmptyPrompt('/jobs/job-1', 1280)).toBe(false)
    expect(showSplitEmptyPrompt('/jobs', 768)).toBe(false)
    expect(SPLIT_EMPTY.jobs.title).toBe('Select a job')
    expect(SPLIT_EMPTY.quotes.title).toBe('Select a quote')
    expect(SPLIT_EMPTY.customers.title).toBe('Select a customer')
  })

  it('skips the list-detail fade only while moving inside one wide split', () => {
    expect(skipSplitPageTransition('/jobs', '/jobs/job-1', 1280)).toBe(true)
    expect(skipSplitPageTransition('/q/abc', '/quotes', 1024)).toBe(true)
    expect(skipSplitPageTransition('/jobs', '/jobs/job-1', 768)).toBe(false)
    expect(skipSplitPageTransition('/jobs', '/quotes', 1280)).toBe(false)
    expect(skipSplitPageTransition('/jobs', '/invoices/i1', 1280)).toBe(false)
  })
})
