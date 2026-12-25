import { beforeEach, describe, expect, it } from 'vitest'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../page-storage-keys'
import pageAsyncStorage, { PageStorageRefusedError, publishPageStorage } from './page-async-storage'

type Write = { key: string; value: string | null }

const PINS = 'quirky:pins:host-1'
const JOURNAL = 'quirky:mobileStructuredSendOperations:v1'
const read = (key: string): Promise<string | null> => pageAsyncStorage.getItem(key)

const writes: Write[] = []
let granted = true

const HOST_ID = 'host-1'
const SESSION_ROUTE = '/h/host-1/session/wt-1'

function publish(entries: Record<string, string> = {}): void {
  writes.length = 0
  publishPageStorage(
    entries,
    (key, value) => {
      if (!granted) {
        return false
      }
      writes.push({ key, value })
      return true
    },
    HOST_ID,
    SESSION_ROUTE
  )
}

async function refusalOf(write: Promise<void>): Promise<PageStorageRefusedError> {
  try {
    await write
  } catch (error) {
    if (error instanceof PageStorageRefusedError) {
      return error
    }
    throw error
  }
  throw new Error('the write was not refused')
}

beforeEach(() => {
  granted = true
  publish()
})

describe('what init primed', () => {
  it('answers a read without waiting on the shell', async () => {
    publish({ [PINS]: '["wt-1"]' })
    await expect(read(PINS)).resolves.toBe('["wt-1"]')
    await expect(read('quirky:pins:host-2')).resolves.toBeNull()
  })

  it('reads several keys at once, which is how the list asks', async () => {
    publish({ [PINS]: '["wt-1"]' })
    await expect(
      pageAsyncStorage.multiGet(['quirky:pins:host-1', 'quirky:last-visited-worktree'])
    ).resolves.toEqual([
      ['quirky:pins:host-1', '["wt-1"]'],
      ['quirky:last-visited-worktree', null]
    ])
  })

  it('replaces what the last page held rather than adding to it', async () => {
    publish({ [PINS]: '["wt-1"]' })
    publish({ 'quirky:pins:host-2': '["wt-2"]' })
    await expect(read(PINS)).resolves.toBeNull()
  })
})

describe('a write the page makes', () => {
  it('goes to the app, and is readable here at once', async () => {
    await pageAsyncStorage.setItem(PINS, '["wt-1","wt-2"]')
    expect(writes).toEqual([{ key: PINS, value: '["wt-1","wt-2"]' }])
    await expect(read(PINS)).resolves.toBe('["wt-1","wt-2"]')
  })

  it('removes by writing null, which is what the app then deletes', async () => {
    publish({ [PINS]: '["wt-1"]' })
    await pageAsyncStorage.removeItem('quirky:pins:host-1')
    expect(writes).toEqual([{ key: PINS, value: null }])
    await expect(read(PINS)).resolves.toBeNull()
  })

  it('is dropped, and not kept, for a key outside the allowlist', async () => {
    await expect(pageAsyncStorage.setItem('quirky:hosts', 'true')).resolves.toBeUndefined()
    expect(writes).toEqual([])
    await expect(read('quirky:hosts')).resolves.toBeNull()
  })

  it('carries each pair of a multi-write up to the first it cannot, and no further', async () => {
    await expect(
      pageAsyncStorage.multiSet([
        ['quirky:pins:host-1', '["wt-1"]'],
        ['quirky:remotePushHostRegistrations', '{}']
      ])
    ).resolves.toBeUndefined()
    expect(writes).toEqual([{ key: PINS, value: '["wt-1"]' }])
  })

  it('stops a multi-write at a refused first pair rather than applying the rest behind it', async () => {
    await expect(
      pageAsyncStorage.multiSet([
        ['quirky:remotePushHostRegistrations', '{}'],
        ['quirky:pins:host-1', '["wt-1"]']
      ])
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
  })

  it('never empties the app store, which is not this document to empty', async () => {
    publish({ [PINS]: '["wt-1"]' })
    await pageAsyncStorage.clear()
    expect(writes).toEqual([])
    await expect(read(PINS)).resolves.toBe('["wt-1"]')
  })
})

describe('a key added since the first pages shipped', () => {
  const AUTO = 'quirky:autoCardLayout'
  const publishLater = (laterStorage: Record<string, string> | null) => {
    writes.length = 0
    publishPageStorage(
      {},
      (key, value) => {
        writes.push({ key, value })
        return true
      },
      HOST_ID,
      SESSION_ROUTE,
      [],
      null,
      laterStorage
    )
  }

  it('reads and writes like any other in an app that keeps it', async () => {
    publishLater({ [AUTO]: 'true' })
    await expect(read(AUTO)).resolves.toBe('true')
    await pageAsyncStorage.removeItem(AUTO)
    expect(writes).toEqual([{ key: AUTO, value: null }])
  })

  it('refuses the write out loud in an older app, which would drop it unread', async () => {
    publishLater(null)
    const refusal = await refusalOf(pageAsyncStorage.setItem(AUTO, 'true'))
    expect(refusal.refusal).toBe('app-too-old')
    expect(writes).toEqual([])
    await expect(read(AUTO)).resolves.toBeNull()
  })
})

describe('what the page will not keep', () => {
  it("drops another host's pinned list, so a later read cannot answer with it", async () => {
    publish({ 'quirky:pins:host-1': '["mine"]' })
    await expect(
      pageAsyncStorage.setItem('quirky:pins:host-2', '["theirs"]')
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
    expect(await read('quirky:pins:host-2')).toBeNull()
  })

  it("drops another workspace's chat tabs on the session route it was not opened for", async () => {
    publish()
    await expect(
      pageAsyncStorage.setItem('quirky:nativeChatTabs:host-1:wt-2', '{}')
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
    await pageAsyncStorage.setItem('quirky:nativeChatTabs:host-1:wt-1', '{}')
    expect(writes).toEqual([{ key: 'quirky:nativeChatTabs:host-1:wt-1', value: '{}' }])
  })

  it('refuses a value over the envelope bound rather than caching what the wire will drop', async () => {
    publish()
    const oversized = 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS + 1)
    const refusal = await refusalOf(pageAsyncStorage.setItem(JOURNAL, oversized))
    expect(refusal.refusal).toBe('too-large')
    expect(refusal.message).toContain(JOURNAL)
    expect(refusal.message).toContain(String(PAGE_STORAGE_MAX_VALUE_CHARS))
    expect(writes).toEqual([])
    expect(await read(JOURNAL)).toBeNull()
  })

  it('rejects a batch of two oversize pairs once, leaving no rejection nobody holds', async () => {
    publish()
    const unhandled: unknown[] = []
    const record = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', record)
    const oversized = 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS + 1)
    const refusal = await refusalOf(
      pageAsyncStorage.multiSet([
        [JOURNAL, oversized],
        ['quirky:custom-accessory-keys', oversized]
      ])
    )
    await new Promise<void>((resolve) => setImmediate(() => resolve()))
    process.off('unhandledRejection', record)
    expect(unhandled).toEqual([])
    expect(refusal.key).toBe(JOURNAL)
    expect(writes).toEqual([])
  })

  it('still keeps a value exactly at the bound, so the refusal above discriminates', async () => {
    publish()
    const atBound = 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS)
    await pageAsyncStorage.setItem('quirky:last-visited-worktree', atBound)
    expect(writes).toEqual([{ key: 'quirky:last-visited-worktree', value: atBound }])
    expect(await read('quirky:last-visited-worktree')).toBe(atBound)
  })

  it('drops a write it may not make rather than rejecting, because nobody catches one', async () => {
    publish()
    await expect(
      pageAsyncStorage.setItem('quirky:notificationDeliveryPreferences', '{}')
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
    expect(await read('quirky:notificationDeliveryPreferences')).toBeNull()
  })

  it('drops a removal it may not make, for the same reason', async () => {
    publish()
    await expect(pageAsyncStorage.removeItem('quirky:pins:host-2')).resolves.toBeUndefined()
    expect(writes).toEqual([])
  })

  it('drops a write the shell would not take, rather than rejecting', async () => {
    granted = false
    await expect(pageAsyncStorage.setItem(PINS, '["wt-1"]')).resolves.toBeUndefined()
    await expect(read(PINS)).resolves.toBeNull()
  })
})
