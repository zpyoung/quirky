// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReadingPositionStore from './native-chat-reading-position-store'

const STORAGE_KEY = 'quirky.chat.readingPosition.v1'

/** A fresh renderer: module memory is gone, localStorage is not. */
async function reload(): Promise<typeof ReadingPositionStore> {
  vi.resetModules()
  return import('./native-chat-reading-position-store')
}

function storedSessionIds(): string[] {
  return Object.keys(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
}

describe('native chat reading position store', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns nothing for a chat that was never saved', async () => {
    const store = await reload()
    expect(store.readChatReadingPosition('chat-1')).toBeNull()
  })

  it('reads a saved position back before it is written to storage', async () => {
    const store = await reload()
    store.saveChatReadingPosition('chat-1', {
      atBottom: false,
      anchorItemId: 'item-7',
      offsetPx: 12
    })
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(store.readChatReadingPosition('chat-1')).toEqual({
      atBottom: false,
      anchorItemId: 'item-7',
      offsetPx: 12
    })
  })

  it('writes once, 250 ms after the first save, with the latest position', async () => {
    const store = await reload()
    store.saveChatReadingPosition('chat-1', { atBottom: false, anchorItemId: 'a', offsetPx: 1 })
    vi.advanceTimersByTime(200)
    store.saveChatReadingPosition('chat-1', { atBottom: true })
    vi.advanceTimersByTime(49)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')['chat-1'].position).toEqual({
      atBottom: true
    })
  })

  it('gives a saved position back to a reloaded renderer', async () => {
    const first = await reload()
    first.saveChatReadingPosition('chat-1', { atBottom: false, anchorItemId: 'a', offsetPx: -4 })
    vi.advanceTimersByTime(250)
    const second = await reload()
    expect(second.readChatReadingPosition('chat-1')).toEqual({
      atBottom: false,
      anchorItemId: 'a',
      offsetPx: -4
    })
  })

  it('flushes on pagehide without waiting for the delay', async () => {
    const store = await reload()
    store.saveChatReadingPosition('chat-1', { atBottom: true })
    window.dispatchEvent(new Event('pagehide'))
    expect(storedSessionIds()).toEqual(['chat-1'])
  })

  it('keeps at most 200 chats and evicts the least recently saved', async () => {
    const store = await reload()
    for (let index = 0; index < 201; index += 1) {
      store.saveChatReadingPosition(`chat-${index}`, { atBottom: true })
    }
    store.saveChatReadingPosition('chat-0', { atBottom: true })
    vi.advanceTimersByTime(250)
    const ids = storedSessionIds()
    expect(ids).toHaveLength(200)
    expect(ids).toContain('chat-0')
    expect(ids).not.toContain('chat-1')
  })

  it('keeps positions another window already stored', async () => {
    const store = await reload()
    store.saveChatReadingPosition('chat-1', { atBottom: true })
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ 'chat-2': { position: { atBottom: true }, savedAt: 5 } })
    )
    vi.advanceTimersByTime(250)
    expect(storedSessionIds().sort()).toEqual(['chat-1', 'chat-2'])
  })

  it('ignores stored data it cannot read', async () => {
    localStorage.setItem(STORAGE_KEY, '{not json')
    const store = await reload()
    expect(store.readChatReadingPosition('chat-1')).toBeNull()
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        'chat-1': { position: { atBottom: false, anchorItemId: 'a' }, savedAt: 1 },
        'chat-2': { position: { atBottom: false, anchorItemId: 'b', offsetPx: 3 }, savedAt: 2 }
      })
    )
    expect(store.readChatReadingPosition('chat-1')).toBeNull()
    expect(store.readChatReadingPosition('chat-2')).toEqual({
      atBottom: false,
      anchorItemId: 'b',
      offsetPx: 3
    })
  })
})
