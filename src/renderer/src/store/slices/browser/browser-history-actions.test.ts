import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'

const INITIAL_HISTORY = useAppStore.getState().browserUrlHistory
const URL = 'https://example.com/inbox'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  useAppStore.setState({ browserUrlHistory: [] })
})

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState({ browserUrlHistory: INITIAL_HISTORY })
})

describe('addBrowserHistoryEntry', () => {
  it('renames the row without counting a visit or refreshing recency when bump is false', () => {
    const { addBrowserHistoryEntry } = useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox')
    vi.setSystemTime(5_000)
    addBrowserHistoryEntry(URL, 'Inbox (3)', 'https://example.com/icon.png', { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({
        title: 'Inbox (3)',
        faviconUrl: 'https://example.com/icon.png',
        visitCount: 1,
        lastVisitedAt: 1_000
      })
    ])
  })

  it('keeps the same history array when a non-counting report changes nothing', () => {
    const { addBrowserHistoryEntry } = useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox', 'https://example.com/icon.png')
    const before = useAppStore.getState().browserUrlHistory
    addBrowserHistoryEntry(URL, 'Inbox', 'https://example.com/icon.png', { bump: false })
    addBrowserHistoryEntry(URL, 'Inbox', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toBe(before)
  })

  it('still files a page with no row when its first report does not count', () => {
    useAppStore.getState().addBrowserHistoryEntry(URL, 'Inbox', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({ title: 'Inbox', visitCount: 1 })
    ])
  })
})

it('merges imports idempotently, keeps live titles, and clears imported rows through the same history owner', () => {
  const {
    addBrowserHistoryEntry,
    clearBrowserHistory,
    mergeImportedBrowserHistory,
    restoreBrowserHistory
  } = useAppStore.getState()
  addBrowserHistoryEntry(URL, 'Live title')
  const imported = {
    url: URL,
    normalizedUrl: URL,
    title: 'Imported title',
    lastVisitedAt: 2_000,
    visitCount: 3
  }
  expect(mergeImportedBrowserHistory([imported])).toBe(1)
  expect(mergeImportedBrowserHistory([imported])).toBe(0)
  expect(useAppStore.getState().browserUrlHistory).toEqual([
    { ...imported, title: 'Live title', imported: true }
  ])
  const removed = clearBrowserHistory()
  expect(useAppStore.getState().browserUrlHistory).toEqual([])
  restoreBrowserHistory(removed)
  expect(useAppStore.getState().browserUrlHistory[0]?.imported).toBe(true)
})

it('keeps the newest history first when the clock goes backwards after import', () => {
  const { addBrowserHistoryEntry, mergeImportedBrowserHistory } = useAppStore.getState()
  mergeImportedBrowserHistory([
    { url: URL, normalizedUrl: URL, title: 'Imported', lastVisitedAt: 2_000, visitCount: 3 }
  ])
  const newUrl = 'https://example.com/after-clock-adjustment'
  addBrowserHistoryEntry(newUrl, 'New visit')
  expect(useAppStore.getState().browserUrlHistory.map((entry) => entry.url)).toEqual([URL, newUrl])
})
