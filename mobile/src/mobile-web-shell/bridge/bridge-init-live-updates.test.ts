import { afterEach, describe, expect, it } from 'vitest'
import { createFakeBridgePortPair } from './bridge-port-pair-test-harness'
import { readBridgeHostMessage, type BridgeInitRoute } from './bridge-envelope'
import { createBridgeInitFrame } from './bridge-init-frame'
import { readShellSession } from './bridge-client-session'
import { ZERO_SAFE_AREA_INSETS, type BridgeSafeAreaInsets } from './bridge-safe-area-insets'

const PHONE: BridgeSafeAreaInsets = { top: 52, right: 0, bottom: 24, left: 0 }
const SESSION = '/h/host-a/session/wt-1'

type Pair = ReturnType<typeof createFakeBridgePortPair>

let openPairs: Pair[] = []

afterEach(() => {
  for (const pair of openPairs) {
    pair.client.close()
    pair.host.dispose()
  }
  openPairs = []
})

async function opened(options?: Parameters<typeof createFakeBridgePortPair>[0]): Promise<Pair> {
  const pair = createFakeBridgePortPair(options)
  openPairs.push(pair)
  await pair.flush()
  return pair
}

function inits(pair: Pair): number {
  return pair.readToPage().filter((frame) => frame.type === 'init').length
}

function initFrame(extra: { keyboardInset?: number; safeAreaInsets?: BridgeSafeAreaInsets } = {}) {
  return createBridgeInitFrame({
    sessionId: 'session-a',
    buildId: 'build-a',
    connection: {
      state: 'connected',
      reconnectAttempt: 0,
      lastConnectedAt: null,
      lastInboundAt: null,
      generation: null
    },
    route: { pathname: '/h/host-a' },
    pageRoutes: ['/h/[hostId]'],
    granted: [],
    host: { id: 'host-a', name: 'Host A', endpoint: 'ws://host-a', lastConnected: 0 },
    storage: {},
    ...extra
  })
}

/** The init as the page reads it off the wire. */
function readInit(frame: unknown) {
  const read = readBridgeHostMessage(JSON.stringify(frame))
  if (!read.ok || read.message.type !== 'init') {
    throw new Error(
      `not an init the page would read: ${read.ok ? read.message.type : read.refusal}`
    )
  }
  return read.message
}

function accepts(frame: unknown): boolean {
  return readBridgeHostMessage(JSON.stringify(frame)).ok
}

/** Same session and route: an init update is not a replacement. */
function expectSameSession(pair: Pair, before: ReturnType<Pair['client']['getShellSession']>) {
  expect(pair.client.getShellSession()?.sessionId).toBe(before?.sessionId)
  expect(pair.client.getShellSession()?.route).toEqual(before?.route)
}

describe('keyboardInset on init', () => {
  it('reads an init without the field as 0, which is every shell before it', () => {
    const init = readInit(initFrame())
    expect('keyboardInset' in init).toBe(false)
    expect(readShellSession(init).keyboardInset).toBe(0)
  })

  it('passes the keyboard height through to the session the page holds', () => {
    const init = readInit(initFrame({ keyboardInset: 312 }))
    expect(readShellSession(init).keyboardInset).toBe(312)
  })

  it('omits 0, since absent and closed are the same answer', () => {
    expect('keyboardInset' in initFrame({ keyboardInset: 0 })).toBe(false)
  })

  it('refuses an init whose keyboard no device produces', () => {
    for (const bad of [-1, 1e9, Number.NaN, '312']) {
      expect(accepts({ ...initFrame(), keyboardInset: bad }), String(bad)).toBe(false)
    }
  })
})

describe('safeAreaInsets on init', () => {
  it('reads an init without the field as zeros, which is every shell before it', () => {
    const init = readInit(initFrame())
    expect('safeAreaInsets' in init).toBe(false)
    expect(readShellSession(init).safeAreaInsets).toEqual(ZERO_SAFE_AREA_INSETS)
  })

  it('passes the shell insets through to the session the page holds', () => {
    const init = readInit(initFrame({ safeAreaInsets: PHONE }))
    expect(readShellSession(init).safeAreaInsets).toEqual(PHONE)
  })

  it('omits all-zero insets, since absent and zero are the same answer', () => {
    expect('safeAreaInsets' in initFrame({ safeAreaInsets: ZERO_SAFE_AREA_INSETS })).toBe(false)
  })

  it('refuses an init whose insets no device produces, rather than padding by them', () => {
    for (const bad of [{ ...PHONE, top: -1 }, { ...PHONE, bottom: 1e9 }, { top: 1 }]) {
      expect(accepts({ ...initFrame(), safeAreaInsets: bad }), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('a keyboard that moves under a live page', () => {
  it('re-sends init on show, height change and hide, and the page reads each in place', async () => {
    const pair = await opened()
    const session = pair.client.getShellSession()
    expect(session?.keyboardInset).toBe(0)
    const seen: number[] = []
    pair.client.onKeyboardInsetUpdate((height) => seen.push(height))

    for (const height of [312, 346, 0]) {
      pair.host.publishKeyboardInset(height)
      await pair.flush()
      expect(pair.client.getShellSession()?.keyboardInset).toBe(height)
    }
    expect(seen).toEqual([312, 346, 0])
    expectSameSession(pair, session)
  })

  it('sends nothing for a height that did not move', async () => {
    const pair = await opened({ keyboardInset: 312 })
    const before = inits(pair)
    pair.host.publishKeyboardInset(312)
    await pair.flush()
    expect(inits(pair)).toBe(before)
    expect(pair.client.getShellSession()?.keyboardInset).toBe(312)
  })
})

describe('insets that move under a live page', () => {
  it('re-sends init to a page that takes one, and the page reads it in place', async () => {
    const pair = await opened({ safeAreaInsets: PHONE })
    const session = pair.client.getShellSession()
    expect(session?.safeAreaInsets).toEqual(PHONE)
    const seen: BridgeSafeAreaInsets[] = []
    pair.client.onSafeAreaInsetsUpdate((insets) => seen.push(insets))

    const keyboardUp = { ...PHONE, bottom: 0 }
    pair.host.publishSafeAreaInsets(keyboardUp)
    await pair.flush()
    expect(seen).toEqual([keyboardUp])
    expect(pair.client.getShellSession()?.safeAreaInsets).toEqual(keyboardUp)
    expectSameSession(pair, session)
  })

  it('sends nothing for insets that did not move', async () => {
    const pair = await opened({ safeAreaInsets: PHONE })
    const before = inits(pair)
    pair.host.publishSafeAreaInsets({ ...PHONE })
    await pair.flush()
    expect(inits(pair)).toBe(before)
  })
})

describe('a color scheme that changes under a live page', () => {
  it('reads an init without colorScheme as dark, then repaints once per scheme change in place', async () => {
    const pair = await opened()
    const init = pair.readToPage().find((frame) => frame.type === 'init')
    expect(init !== undefined && 'colorScheme' in init).toBe(false)
    const session = pair.client.getShellSession()
    expect(session?.colorScheme).toBe('dark')
    const seen: string[] = []
    pair.client.onColorSchemeUpdate((scheme) => seen.push(scheme))

    for (const scheme of ['light', 'light', 'dark'] as const) {
      pair.host.publishColorScheme(scheme)
      await pair.flush()
      expect(pair.client.getShellSession()?.colorScheme).toBe(scheme)
    }
    expect(seen).toEqual(['light', 'dark'])
    expect(pair.client.getShellSession()?.sessionId).toBe(session?.sessionId)
  })
})

describe('a route update over a re-sent init', () => {
  /** The route the session switch hands the shell, with the tap's pane key on it or without. */
  function sessionRoute(paneKey?: string): BridgeInitRoute {
    return {
      pathname: SESSION,
      params: { name: 'my worktree', ...(paneKey === undefined ? {} : { paneKey }) }
    }
  }

  /** Every pane key the page was told about, in order, including the clears. */
  async function onSession() {
    const pair = await opened({
      route: sessionRoute(),
      storage: { 'quirky:hostDockWidth': '320' }
    })
    const seen: string[] = []
    pair.client.onRouteUpdate((route) => {
      seen.push(route?.params?.paneKey ?? '')
    })
    const publish = async (paneKey?: string): Promise<void> => {
      pair.host.publishRoute(sessionRoute(paneKey))
      await pair.flush()
    }
    const reask = async (): Promise<void> => {
      pair.host.receive(JSON.stringify({ v: 1, type: 'ready' }))
      await pair.flush()
    }
    return { pair, seen, publish, reask }
  }

  it('reaches the page twice for a repeat tap on the same pane', async () => {
    const { seen, publish } = await onSession()
    await publish('pane-1')
    // the native switch clears after posting, so a later `init` cannot replay a spent tap
    await publish()
    await publish('pane-1')
    expect(seen).toEqual(['pane-1', '', 'pane-1'])
  })

  it('reaches the page for a different pane without opening a second session', async () => {
    const { pair, seen, publish } = await onSession()
    const before = pair.client.getShellSession()
    await publish('pane-1')
    await publish('pane-2')
    expect(seen).toEqual(['pane-1', 'pane-2'])
    expect(pair.pageReadyCount()).toBe(1)
    expect(pair.client.getShellSession()?.sessionId).toBe(before?.sessionId)
  })

  it('publishes nothing for a re-asked ready that carries the route the page holds', async () => {
    const { seen, publish, reask } = await onSession()
    await reask()
    expect(seen).toEqual([])
    await publish('pane-1')
    await reask()
    expect(seen).toEqual(['pane-1'])
  })

  it('leaves a request pending across the update still resolving', async () => {
    const { pair, publish } = await onSession()
    const pending = pair.client.sendRequest('worktree.list')
    await pair.flush()
    await publish('pane-1')
    const sent = pair.rpc.requests.find((request) => request.method === 'worktree.list')
    sent?.resolve({ id: 'r1', ok: true, result: { worktrees: [] } })
    await pair.flush()
    await expect(pending).resolves.toMatchObject({ ok: true })
  })

  it('leaves the storage snapshot the same object the page already held', async () => {
    const { pair, publish } = await onSession()
    const before = pair.client.getShellSession()?.storage
    await publish('pane-1')
    expect(pair.client.getShellSession()?.storage).toBe(before)
  })

  it('sends the second init to a page whose ready declares nothing', async () => {
    const { pair, publish, reask } = await onSession()
    await reask()
    const framesBefore = pair.toPage.length
    await publish('pane-1')
    expect(pair.toPage.length).toBe(framesBefore + 1)
  })
})
