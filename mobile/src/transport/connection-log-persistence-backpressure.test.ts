import { describe, expect, it, vi } from 'vitest'
import { createConnectionLogStore, type ConnectionLogPersistence } from './connection-log-buffer'
import type { ConnectionLogEntry } from './types'

const entry = (id: number): ConnectionLogEntry => ({
  id: String(id),
  ts: id,
  level: 'info',
  message: `event ${id}`
})

async function drainMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
  }
}

const drainTimers = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Storage that records each attempted write, can hold the next one open, and can fail. */
function controlledStorage() {
  const control = {
    attempted: [] as [string, string[]][],
    holdHost: null as string | null,
    failing: false,
    release: () => {},
    save: async (host: string, entries: readonly ConnectionLogEntry[]) => {
      control.attempted.push([host, entries.map((item) => item.id)])
      if (control.holdHost === host) {
        control.holdHost = null
        await new Promise<void>((resolve) => {
          control.release = resolve
        })
      }
      if (control.failing) {
        throw new Error('storage unavailable')
      }
    },
    ids: () => control.attempted.map(([, ids]) => ids)
  }
  return control
}

/** A hydrated store whose hydration writes are already forgotten. */
async function settledStore(cap: number, hosts: string[] = ['a']) {
  const storage = controlledStorage()
  const store = createConnectionLogStore(cap, { load: async () => [], save: storage.save })
  await Promise.all(hosts.map((host) => store.hydrate(host)))
  await drainMicrotasks()
  storage.attempted.length = 0
  return { store, storage }
}

describe('connection log persistence backpressure', () => {
  it('writes only the latest pending snapshot when storage falls behind', async () => {
    const { store, storage } = await settledStore(200)
    storage.holdHost = 'a'
    store.append('a', entry(0))
    await drainMicrotasks()
    for (let i = 1; i <= 1000; i++) {
      store.append('a', entry(i))
      await drainMicrotasks()
    }
    expect(storage.ids()).toEqual([['0']])
    storage.release()
    for (let i = 0; i < 1000; i++) {
      await drainMicrotasks()
    }
    expect(storage.attempted).toHaveLength(2)
    expect(storage.ids()[1]).toEqual(store.get('a').map((item) => item.id))
  })

  it('persists a different host while one host has a stalled save', async () => {
    const { store, storage } = await settledStore(200, ['a', 'b'])
    storage.holdHost = 'a'
    store.append('a', entry(1))
    await drainMicrotasks()
    store.append('a', entry(2))
    store.append('b', entry(3))
    await drainMicrotasks()
    expect(storage.attempted).toEqual([
      ['a', ['1']],
      ['b', ['3']]
    ])
    storage.release()
    await drainMicrotasks()
    expect(storage.attempted.at(-1)).toEqual(['a', ['1', '2']])
  })

  it('saves the latest snapshot after an older in-flight revision fails', async () => {
    let rejectSave: (error: Error) => void = () => {}
    let failing = false
    let persisted: readonly ConnectionLogEntry[] = []
    const saved: string[][] = []
    const persistence = {
      load: async () => persisted,
      save: async (_host: string, entries: readonly ConnectionLogEntry[]) => {
        saved.push(entries.map((item) => item.id))
        if (failing && entries.length === 1) {
          if (saved.length === 1) {
            await new Promise<void>((_resolve, reject) => {
              rejectSave = reject
            })
          }
          throw new Error('storage unavailable')
        }
        persisted = entries
      }
    }
    const store = createConnectionLogStore(2, persistence)
    await store.hydrate('a')
    await drainMicrotasks()
    saved.length = 0
    failing = true
    store.append('a', entry(1))
    await drainMicrotasks()
    store.append('a', entry(2))
    await drainMicrotasks()
    store.append('a', entry(3))
    await drainMicrotasks()
    rejectSave(new Error('storage unavailable'))
    await drainMicrotasks()
    expect(saved).toEqual([['1'], ['2', '3']])
    const reloaded = createConnectionLogStore(2, persistence)
    await reloaded.hydrate('a')
    expect(reloaded.get('a')).toEqual(store.get('a'))
  })

  it.each([false, true])(
    'includes an append during save settlement (deferred=%s)',
    async (deferred) => {
      let afterSave = () => {}
      const saved: string[][] = []
      const store = createConnectionLogStore(200, {
        load: async () => [],
        save: async (_host, entries) => {
          saved.push(entries.map((item) => item.id))
          afterSave()
        }
      })
      await store.hydrate('a')
      await drainMicrotasks()
      saved.length = 0
      afterSave = () => {
        afterSave = () => {}
        if (deferred) {
          queueMicrotask(() => store.append('a', entry(2)))
        } else {
          store.append('a', entry(2))
        }
      }
      store.append('a', entry(1))
      await drainMicrotasks()
      expect(saved).toEqual([['1'], ['1', '2']])
    }
  )

  it('attempts the newest snapshot instead of replaying superseded ones', async () => {
    const { store, storage } = await settledStore(2)
    storage.holdHost = 'a'
    storage.failing = true
    for (let i = 1; i <= 3; i++) {
      store.append('a', entry(i))
      await drainMicrotasks()
    }
    expect(storage.ids()).toEqual([['1']])
    storage.release()
    await drainMicrotasks()
    // The superseded ['1'] snapshot is never replayed; only the newest one is attempted.
    expect(storage.ids()).toEqual([['1'], ['2', '3']])
  })

  it('bounds writes when a long stall unblocks against failing storage', async () => {
    vi.useFakeTimers()
    try {
      const { store, storage } = await settledStore(200)
      storage.holdHost = 'a'
      storage.failing = true
      for (let i = 0; i < 500; i++) {
        store.append('a', entry(i))
        await drainMicrotasks()
      }
      expect(storage.attempted).toHaveLength(1)
      storage.release()
      for (let i = 0; i < 20; i++) {
        await drainMicrotasks()
      }
      // 500 stalled appends cost the held write plus one attempt at the newest snapshot.
      expect(storage.attempted).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(5_000)
      // Draining the backoff adds that snapshot's single retry and nothing more.
      expect(storage.attempted).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('flush persists the newest snapshot after a failed save and a quiet log', async () => {
    const { store, storage } = await settledStore(200)
    storage.failing = true
    store.append('a', entry(1))
    store.append('a', entry(2))
    await drainMicrotasks()
    storage.failing = false
    storage.attempted.length = 0
    await store.flush()
    expect(storage.ids()).toEqual([['1', '2']])
    await store.flush()
    expect(storage.attempted).toHaveLength(1)
  })
})

describe('connection log persistence revisions', () => {
  it('writes a synchronous burst once per host after hydration', async () => {
    const save = vi.fn<ConnectionLogPersistence['save']>(async () => {})
    const store = createConnectionLogStore(200, { load: async () => [], save })
    await Promise.all(['a', 'b'].map((host) => store.hydrate(host)))
    await drainTimers()
    save.mockClear()
    for (let i = 0; i < 1000; i++) {
      store.append('a', entry(i))
      store.append('b', entry(i + 2000))
    }
    await drainTimers()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenCalledWith('a', store.get('a'))
    expect(save).toHaveBeenCalledWith('b', store.get('b'))
  })

  it('shares one snapshot across startup appends waiting on hydration', async () => {
    let loaded!: (entries: ConnectionLogEntry[]) => void
    const save = vi.fn<ConnectionLogPersistence['save']>(async () => {})
    const store = createConnectionLogStore(200, {
      load: () =>
        new Promise((resolve) => {
          loaded = resolve
        }),
      save
    })
    for (let i = 1; i <= 100; i++) {
      store.append('a', entry(i))
    }
    loaded([entry(0)])
    await store.hydrate('a')
    await drainTimers()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenLastCalledWith(
      'a',
      Array.from({ length: 101 }, (_, i) => entry(i))
    )
  })

  it('attempts a failed snapshot once and carries the entries into the next write', async () => {
    const save = vi.fn<ConnectionLogPersistence['save']>(async () => {})
    const store = createConnectionLogStore(200, { load: async () => [], save })
    await store.hydrate('a')
    await drainTimers()
    save.mockClear()
    save.mockRejectedValueOnce(new Error('first'))
    store.append('a', entry(1))
    store.append('a', entry(2))
    store.append('a', entry(3))
    await drainTimers()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[1]).toEqual([entry(1), entry(2), entry(3)])
    store.append('a', entry(4))
    await drainTimers()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith('a', store.get('a'))
  })
})
