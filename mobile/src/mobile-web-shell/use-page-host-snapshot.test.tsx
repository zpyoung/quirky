import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'

type Doubles = {
  store: Map<string, string>
  writes: { key: string; value: string | null }[]
  hostsReject: boolean
  /** The stored name identity the app's host record carries, beside its resolved name. */
  hostIdentity: Record<string, string>
  /** Holds every store read open, which is how the two reads are made to answer out of order. */
  holdReads: boolean
  releaseReads: (() => void)[]
  rejectReads: boolean
}

const doubles = vi.hoisted((): Doubles => ({
  store: new Map(),
  writes: [],
  hostsReject: false,
  hostIdentity: {},
  holdReads: false,
  releaseReads: [],
  rejectReads: false
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    multiGet: async (keys: readonly string[]) => {
      if (doubles.rejectReads) {
        throw new Error('storage unavailable')
      }
      // Read first, held after: a store answers with what it held when it was asked, which is what
      // makes a write that lands while the read is open something the answer cannot know about.
      const answer = keys.map((key) => [key, doubles.store.get(key) ?? null])
      if (doubles.holdReads) {
        await new Promise<void>((resolve) => doubles.releaseReads.push(resolve))
      }
      return answer
    },
    setItem: async (key: string, value: string) => {
      doubles.writes.push({ key, value })
      doubles.store.set(key, value)
    },
    removeItem: async (key: string) => {
      doubles.writes.push({ key, value: null })
      doubles.store.delete(key)
    },
    // Read back by the mirror after every write it makes, which is how the note follows what the
    // store took rather than what it was handed (ruling 35).
    getItem: async (key: string) => doubles.store.get(key) ?? null
  }
}))
vi.mock('../transport/host-store', () => ({
  loadHosts: async () => {
    if (doubles.hostsReject) {
      throw new Error('the keychain would not answer')
    }
    return [
      {
        id: 'host-1',
        name: 'Host One',
        ...doubles.hostIdentity,
        endpoint: 'ws://host-1',
        lastConnected: 3
      }
    ]
  }
}))

import { savePinnedIds } from '../storage/preferences'
import { writeLastVisitedWorktree } from '../worktree/last-visited-worktree-repo'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from './page-storage-keys'
import { usePageHostSnapshot } from './use-page-host-snapshot'
import { persistMirrored, readMirroredStorage } from '../storage/mirrored-storage-keys'

const PINS = 'quirky:pins:host-1'
const LAST_VISITED = 'quirky:last-visited-worktree'
const CHAT_TABS = 'quirky:nativeChatTabs:host-1:wt-1'
const JOURNAL = 'quirky:mobileStructuredSendOperations:v1'
/** The route every case below mounts for: the one page route with workspace-scoped keys. */
const SESSION_ROUTE = '/h/host-1/session/wt-1'

async function mount(routePathname = SESSION_ROUTE) {
  const hook = await mountHookAsync(
    (route: string) => usePageHostSnapshot('host-1', route),
    routePathname
  )
  return {
    hook,
    view: () => hook.current,
    unmount: async () => {
      hook.unmount()
      await act(async () => {})
    }
  }
}

async function refresh(mounted: Awaited<ReturnType<typeof mount>>): Promise<void> {
  await act(async () => {
    mounted.view().refreshStorage()
  })
}

async function write(
  mounted: Awaited<ReturnType<typeof mount>>,
  key: string,
  value: string | null
): Promise<void> {
  await act(async () => {
    mounted.view().writeStorage(key, value)
  })
}

const stored = (mounted: Awaited<ReturnType<typeof mount>>) => mounted.view().readStorage().storage

beforeEach(() => {
  doubles.store.clear()
  doubles.writes.length = 0
  doubles.hostsReject = false
  doubles.hostIdentity = {}
  doubles.holdReads = false
  doubles.releaseReads.length = 0
  doubles.rejectReads = false
})

function releaseReads(): void {
  for (const release of doubles.releaseReads.splice(0)) {
    release()
  }
}

it.each([10, 100])('releases payloads from %i historical workspace snapshots', async (count) => {
  const keys: string[] = []
  for (let index = 0; index < count; index++) {
    const workspace = `folder:historical-${index}`
    const key = `quirky:terminalDrafts:host-1:${encodeURIComponent(workspace)}`
    const value = `${index}:${'x'.repeat(8 * 1024)}`
    keys.push(key)
    doubles.store.set(key, value)
    const mounted = await mount(`/h/host-1/session/${encodeURIComponent(workspace)}`)
    expect(stored(mounted)[key]).toBe(value)
    await mounted.unmount()
  }
  expect(Object.keys(readMirroredStorage(keys))).toHaveLength(0)
  expect(keys.every((key) => doubles.store.has(key))).toBe(true)
  const reopened = await mount('/h/host-1/session/folder%3Ahistorical-0')
  expect(stored(reopened)[keys[0]!]).toBe(doubles.store.get(keys[0]!))
})

it('hands a later key over beside the storage an older page would refuse it in', async () => {
  doubles.store.set('quirky:autoCardLayout', 'true')
  doubles.store.set(PINS, '["wt-1"]')
  const mounted = await mount()
  const { storage, laterStorage } = mounted.view().readStorage()
  expect(storage).toEqual({ [PINS]: '["wt-1"]' })
  expect(laterStorage).toEqual({ 'quirky:autoCardLayout': 'true' })
})

it('retains shared snapshot keys until their last mounted owner leaves', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"chat"}')
  const first = await mount()
  const second = await mount()
  await first.unmount()
  expect(stored(second)[CHAT_TABS]).toBe('{"tab":"chat"}')
  await second.unmount()
  expect(readMirroredStorage([CHAT_TABS])).toEqual({})
})

it('keeps the last active fallback through hydration failure and releases it on unmount', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"chat"}')
  const mounted = await mount()
  doubles.rejectReads = true
  await act(async () => mounted.view().refreshStorage())
  expect(stored(mounted)[CHAT_TABS]).toBe('{"tab":"chat"}')
  await mounted.unmount()
  expect(readMirroredStorage([CHAT_TABS])).toEqual({})
})

it('does not repopulate a retired route when its hydration completes late', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"chat"}')
  doubles.holdReads = true
  const mounted = await mount()
  await mounted.unmount()
  await act(async () => releaseReads())
  expect(readMirroredStorage([CHAT_TABS])).toEqual({})
})

it('does not let old hydration overwrite a freshly reopened route', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"old"}')
  doubles.holdReads = true
  const previous = await mount()
  await previous.unmount()
  doubles.store.set(CHAT_TABS, '{"tab":"new"}')
  doubles.holdReads = false
  const reopened = await mount()
  expect(stored(reopened)[CHAT_TABS]).toBe('{"tab":"new"}')
  await act(async () => releaseReads())
  expect(stored(reopened)[CHAT_TABS]).toBe('{"tab":"new"}')
})

it('waits for retry when an evicted route cannot reload its durable preferences', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"chat"}')
  const previous = await mount()
  await previous.unmount()
  doubles.rejectReads = true
  const reopened = await mount()
  expect(reopened.view().snapshot).toBeNull()
  expect(reopened.view().unreadable).toBe(true)
  doubles.rejectReads = false
  await act(async () => reopened.view().retry())
  expect(reopened.view().snapshot?.host.id).toBe('host-1')
  expect(stored(reopened)[CHAT_TABS]).toBe('{"tab":"chat"}')
})

it('becomes ready when an unrelated key is written during a cold route hydration', async () => {
  doubles.store.set(CHAT_TABS, '{"tab":"chat"}')
  doubles.holdReads = true
  const mounted = await mount()
  await act(async () => {
    await persistMirrored('quirky:unrelated-preference', 'x')
    releaseReads()
  })
  expect(mounted.view().unreadable).toBe(false)
  expect(mounted.view().snapshot?.host.id).toBe('host-1')
  expect(stored(mounted)[CHAT_TABS]).toBe('{"tab":"chat"}')
})

it('keeps host-wide keys mirrored while the next route hydrates', async () => {
  doubles.store.set(PINS, '["one"]')
  const mounted = await mount()
  doubles.holdReads = true
  await mounted.hook.rerenderAsync('/h/host-1/session/wt-2')
  expect(readMirroredStorage([PINS])).toEqual({ [PINS]: '["one"]' })
  await act(async () => releaseReads())
  expect(mounted.view().snapshot?.host.id).toBe('host-1')
})

describe('what the shell puts on every init', () => {
  it('carries the write the page just made, not the map it was primed with', async () => {
    doubles.store.set(PINS, '["one"]')
    const mounted = await mount()
    expect(stored(mounted)).toEqual({ [PINS]: '["one"]' })
    // A document reloading inside this mount is primed from this map.
    await write(mounted, PINS, '["one","two"]')
    expect(stored(mounted)).toEqual({ [PINS]: '["one","two"]' })
    expect(doubles.writes).toEqual([{ key: PINS, value: '["one","two"]' }])
  })

  it('drops a key the page removed', async () => {
    doubles.store.set(PINS, '["one"]')
    const mounted = await mount()
    await write(mounted, PINS, null)
    expect(stored(mounted)).toEqual({})
  })

  it('carries what the app wrote from its own screens on the next init, not the one after', async () => {
    const mounted = await mount()
    expect(stored(mounted)).toEqual({})
    // The next `init` is built with no store read in between.
    writeLastVisitedWorktree({ hostId: 'host-1', worktreeId: 'host-1/repo/wt' })
    await savePinnedIds('host-1', new Set(['one']))
    expect(stored(mounted)).toEqual({
      [LAST_VISITED]: JSON.stringify({ hostId: 'host-1', worktreeId: 'host-1/repo/wt' }),
      [PINS]: '["one"]'
    })
  })

  it('keeps a write that landed while the store read was still open', async () => {
    doubles.store.set(PINS, '["stored"]')
    const mounted = await mount()
    doubles.holdReads = true
    await act(async () => {
      const seated = mounted.view().refreshStorage()
      mounted.view().writeStorage(PINS, '["just-written"]')
      releaseReads()
      await seated
    })
    expect(stored(mounted)).toEqual({ [PINS]: '["just-written"]' })
  })

  it('picks up what the app changed underneath, on the next ask', async () => {
    const mounted = await mount()
    expect(stored(mounted)).toEqual({})
    doubles.store.set(PINS, '["set-by-the-app"]')
    await refresh(mounted)
    expect(stored(mounted)).toEqual({ [PINS]: '["set-by-the-app"]' })
  })

  it('never carries another host key, whatever the store holds', async () => {
    doubles.store.set(PINS, '["mine"]')
    doubles.store.set('quirky:pins:host-2', '["theirs"]')
    const mounted = await mount()
    await refresh(mounted)
    expect(stored(mounted)).toEqual({ [PINS]: '["mine"]' })
    // A write for one is refused rather than mirrored.
    await write(mounted, 'quirky:pins:host-2', '["theirs"]')
    expect(stored(mounted)).toEqual({ [PINS]: '["mine"]' })
  })

  it("carries the session route's own workspace, and never the workspace beside it", async () => {
    doubles.store.set(CHAT_TABS, '{"tab-1":"chat"}')
    doubles.store.set('quirky:nativeChatTabs:host-1:wt-2', '{"tab-9":"chat"}')
    const mounted = await mount()
    await refresh(mounted)
    expect(stored(mounted)).toEqual({ [CHAT_TABS]: '{"tab-1":"chat"}' })
    await write(mounted, 'quirky:nativeChatTabs:host-1:wt-2', '{}')
    expect(stored(mounted)).toEqual({ [CHAT_TABS]: '{"tab-1":"chat"}' })
  })

  it('hands a route that names no workspace neither of the two, so the line above is the route', async () => {
    doubles.store.set(CHAT_TABS, '{"tab-1":"chat"}')
    const mounted = await mount('/h/host-1')
    await refresh(mounted)
    expect(stored(mounted)).toEqual({})
  })

  it('leaves out a value the page would refuse the whole frame over, and says which', async () => {
    // `init` is refined on this bound, so one oversized value would refuse the whole frame.
    const warned: unknown[][] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => warned.push(args)
    try {
      doubles.store.set(PINS, '["one"]')
      doubles.store.set(JOURNAL, 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS + 1))
      const mounted = await mount()
      await refresh(mounted)
      expect(stored(mounted)).toEqual({ [PINS]: '["one"]' })
    } finally {
      console.warn = warn
    }
    expect(JSON.stringify(warned)).toContain(JOURNAL)
  })

  it('carries the same journal at exactly the bound, so the drop above discriminates', async () => {
    const atBound = 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS)
    doubles.store.set(JOURNAL, atBound)
    const mounted = await mount()
    await refresh(mounted)
    expect(stored(mounted)).toEqual({ [JOURNAL]: atBound })
  })
})

describe('the host the page is handed', () => {
  it('is not built until the store has answered as well as the keychain', async () => {
    // A profile that beat the store would prime the page from an empty map.
    doubles.store.set(PINS, '["one"]')
    doubles.holdReads = true
    const mounted = await mount()
    expect(mounted.view().snapshot).toBeNull()
    await act(async () => {
      releaseReads()
    })
    expect(mounted.view().snapshot?.host.id).toBe('host-1')
    expect(stored(mounted)).toEqual({ [PINS]: '["one"]' })
  })

  it("carries the stored name identity, so the page can tell the phone's override from the desktop's name", async () => {
    doubles.hostIdentity = {
      personalName: 'Host One',
      lastKnownMachineName: 'm4airs-Air',
      lastKnownHostPlatform: 'darwin'
    }
    const mounted = await mount()
    expect(mounted.view().snapshot?.host).toEqual({
      id: 'host-1',
      name: 'Host One',
      personalName: 'Host One',
      lastKnownMachineName: 'm4airs-Air',
      lastKnownHostPlatform: 'darwin',
      endpoint: 'ws://host-1',
      lastConnected: 3
    })
  })
})

describe('a host the app store would not answer for', () => {
  it('says so rather than leaving the caller holding a session with no host', async () => {
    doubles.hostsReject = true
    const mounted = await mount()
    expect(mounted.view().snapshot).toBeNull()
    expect(mounted.view().unreadable).toBe(true)
  })

  it('is not the same as a host that is simply not there', async () => {
    const mounted = await mount()
    expect(mounted.view().snapshot?.host.id).toBe('host-1')
    expect(mounted.view().unreadable).toBe(false)
  })
})
