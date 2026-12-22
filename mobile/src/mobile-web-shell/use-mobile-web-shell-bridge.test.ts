import {
  createElement,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type ReactElement
} from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { QuirkyMobileWebShellViewHandle } from '../../modules/quirky-mobile-web-shell/src'
import { BRIDGE_NATIVE_VERB_NAMES } from './bridge/bridge-native-verbs'
import {
  BRIDGE_HAPTICS_GRANT,
  BRIDGE_HAPTICS_NOTIFY,
  type BridgeHapticsKind
} from './bridge/bridge-haptics-notify'
import { BRIDGE_SCREENCAST_BINARY_GRANT } from './bridge/bridge-screencast-grant'
import { BRIDGE_BACK_CLAIM_NOTIFY, BRIDGE_BACK_FRAME } from './bridge/bridge-page-back'
import { BRIDGE_PAGE_PAINTED } from './bridge/bridge-page-painted'
import {
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  readBridgeHostMessage,
  type BridgeHostMessage
} from './bridge/bridge-envelope'
import type { BridgeErrorCapture } from './bridge/bridge-error-capture'
import type { MobileWebShellSessionState } from './mobile-web-shell-session-contract'
import type { FakeRpcClient } from './bridge-host-test-fakes'

const doubles = vi.hoisted((): { client: FakeRpcClient | null } => ({ client: null }))

// Reaching the real one imports the Expo runtime this test does not have; the hook reads one field.
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => ({ client: doubles.client })
}))

import {
  bridgeId,
  clientFrame,
  createFakeRpcClient,
  flushBridge,
  rpcSuccess
} from './bridge-host-test-fakes'
import {
  useMobileWebShellBridge,
  type MobileWebShellBridgeView
} from './use-mobile-web-shell-bridge'
import { mountTreeAsync } from '../test-support/mounted-react'
import { connectionLogStore } from '../transport/persisted-connection-log-store'

const ID = bridgeId(1)
const DIRECTORY = '/caches/mobile-web/deadbeef/generations/a1b2'
const OVERSIZED_FRAME = {
  opcode: 1 as const,
  seq: 1,
  format: 'jpeg' as const,
  metadata: {},
  image: new Uint8Array(500_000)
}

const READY = clientFrame({ type: 'ready' })
const STATUS_REQUEST = clientFrame({ type: 'request', id: ID, method: 'status.get' })
const SCREENCAST = clientFrame({
  type: 'subscribe',
  id: ID,
  method: 'browser.screencast',
  params: {},
  wantsBinary: true
})
const BACK_CLAIM = clientFrame({ type: 'notify', name: BRIDGE_BACK_CLAIM_NOTIFY, claimed: true })
const NAVIGATE_BACK = clientFrame({ type: 'notify', name: BRIDGE_NAVIGATE_BACK_NOTIFY })

const thrown = (message: string): BridgeErrorCapture => ({
  category: 'Error',
  message,
  isRpcDeliveryUnknown: false
})

const faultFrame = (message = 'the route threw') =>
  clientFrame({ type: 'notify', name: BRIDGE_FAULT_GRANT, error: thrown(message) })

/** Each post is stamped with the mount that carried it, which is the only way to see a retiring
 *  host's teardown land in the page that replaced it. */
type PostedFrame = { sessionId: string; json: string }

type Probe = {
  view: MobileWebShellBridgeView | null
  navigations: string[]
  externalLinks: string[]
  haptics: BridgeHapticsKind[]
  backPops: number
  storageWrites: { key: string; value: string | null }[]
  /** The running total after each dropped screencast frame, as the screen receives it. */
  droppedBinaryFrames: number[]
  /** One per paint the page reported, which is what lifts the screen's cover. */
  paints: number
  /** Every claim on the device Back key the host carried up, in order. */
  backClaims: boolean[]
}

/** What the page cannot read for itself, as the screen hands it over. */
const SNAPSHOT = {
  host: { id: 'host-1', name: 'Host One', endpoint: 'ws://host-1', lastConnected: 7 }
}

/** Read on every `init` rather than captured once, so this is a function here as it is there. */
const STORAGE = { 'quirky:pins:host-1': '["wt-1"]' }

function fakeClient(): FakeRpcClient {
  const client = doubles.client
  if (client === null) {
    throw new Error('this test has no client')
  }
  return client
}

function FakeShellView(props: {
  sessionId: string
  viewRef: (handle: QuirkyMobileWebShellViewHandle | null) => void
  posted: PostedFrame[]
}): null {
  useImperativeHandle(
    props.viewRef,
    () => ({
      postBridgeMessage: (json: string) => {
        props.posted.push({ sessionId: props.sessionId, json })
        return Promise.resolve()
      }
    }),
    [props.posted, props.sessionId]
  )
  return null
}

/**
 * Delivers a frame from a layout effect of the hook's *parent*, which React runs after the hook's
 * own commit work and before any passive effect. That is where a native message lands while React
 * still has passive work queued, and it is the only window this suite can address.
 */
function DeliverDuringCommit(props: {
  /** Delivered in order from the parent's layout effect, so a session can be opened and used in
   *  one commit — which is what a native batch carrying both frames looks like. */
  deliver: readonly string[]
  posted: PostedFrame[]
  probe: Probe
  faults: BridgeErrorCapture[]
  readies: string[]
}): ReactElement {
  const { deliver, probe } = props
  useLayoutEffect(() => {
    for (const json of deliver) {
      probe.view?.onBridgeMessage({ nativeEvent: { json } })
    }
  }, [deliver, probe])
  return createElement(Harness, {
    session: readyState('session-one'),
    posted: props.posted,
    probe,
    faults: props.faults,
    readies: props.readies
  })
}

function Harness(props: {
  session: MobileWebShellSessionState
  /** What the screen's own reducer says about this session; false for every case but the fence's. */
  sessionEstablished?: boolean
  posted: PostedFrame[]
  probe: Probe
  faults: BridgeErrorCapture[]
  readies: string[]
}): ReactElement | null {
  // The screen's own reducer in miniature: the handshake is a fact about the session, so the
  // render that carries it is what a host rebuilt over that session is built from.
  const [handshook, setHandshook] = useState<string | null>(null)
  const sessionId = props.session.kind === 'ready' ? props.session.sessionId : null
  const view = useMobileWebShellBridge({
    hostId: 'host-1',
    session: props.session,
    sessionEstablished: props.sessionEstablished ?? (sessionId !== null && handshook === sessionId),
    // Built inline on every render, as a caller writes it: the host is not rebuilt for it.
    route: { pathname: '/h/host-1' },
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboardInset: 0,
    colorScheme: 'dark',
    pageRoutes: ['/h/[hostId]'],
    pageRouteGrants: [{ pathname: '/h/[hostId]', grants: ['navigate', 'storage'] }],
    routeGrants: [
      'navigate',
      'storage',
      'externalLink',
      BRIDGE_HAPTICS_GRANT,
      BRIDGE_SCREENCAST_BINARY_GRANT,
      ...BRIDGE_NATIVE_VERB_NAMES
    ],
    onNavigate: (href) => props.probe.navigations.push(href),
    onExternalLink: (url) => props.probe.externalLinks.push(url),
    onHaptic: (kind) => props.probe.haptics.push(kind),
    serveNativeVerb: () => Promise.resolve({ value: 'pasteboard' }),
    onNavigateBack: () => {
      props.probe.backPops += 1
      return 'popped'
    },
    snapshot: SNAPSHOT,
    readStorage: () => ({ storage: STORAGE, storageOversize: [] }),
    onStorageWrite: (key, value) => props.probe.storageWrites.push({ key, value }),
    // A fresh closure every render, which is the shape a screen passes and the one a ref must
    // absorb: rebuilding the host here would settle every pending request on each render.
    onPageFault: (error) => props.faults.push(error),
    onRouteRefused: () => {},
    onRouteParamClear: () => {},
    onBinaryFramesDropped: (total) => props.probe.droppedBinaryFrames.push(total),
    onPageReady: () => {
      setHandshook(sessionId)
      props.readies.push(sessionId ?? props.session.kind)
    },
    onPagePainted: () => {
      props.probe.paints += 1
    },
    onPageBackClaim: (claimed) => props.probe.backClaims.push(claimed),
    onPageLocation: () => {}
  })
  props.probe.view = view
  return props.session.kind === 'ready'
    ? createElement(FakeShellView, {
        key: props.session.sessionId,
        sessionId: props.session.sessionId,
        viewRef: view.viewRef,
        posted: props.posted
      })
    : null
}

function readyState(sessionId: string): MobileWebShellSessionState {
  return {
    kind: 'ready',
    generationDirectory: DIRECTORY,
    sessionId,
    buildId: 'build-a',
    totalBytes: 4096,
    elapsedMs: 11
  }
}

let warned: MockInstance<typeof console.warn>

function newProbe(): Probe {
  return {
    view: null,
    navigations: [],
    externalLinks: [],
    haptics: [],
    backPops: 0,
    droppedBinaryFrames: [],
    paints: 0,
    backClaims: [],
    storageWrites: []
  }
}

// Read back through the page's own reader: a frame the page would refuse never arrives.
function read(frame: PostedFrame): BridgeHostMessage {
  const result = readBridgeHostMessage(frame.json)
  if (!result.ok) {
    throw new Error(`the page would refuse this frame: ${result.refusal}`)
  }
  return result.message
}

async function deliverTo(probe: Probe, ...frames: string[]): Promise<void> {
  for (const json of frames) {
    await act(async () => {
      probe.view?.onBridgeMessage({ nativeEvent: { json } })
    })
  }
}

async function mount(
  session: MobileWebShellSessionState,
  /** Overrides the harness's reducer model, to open a rebuilt host's pre-handshake gate. */
  sessionEstablished?: boolean
) {
  const posted: PostedFrame[] = []
  const probe = newProbe()
  const faults: BridgeErrorCapture[] = []
  const readies: string[] = []
  type Rendered = { probe?: Probe; faults?: BridgeErrorCapture[]; readies?: string[] }
  const render = (next: MobileWebShellSessionState, into: Rendered = {}): ReactElement =>
    createElement(Harness, {
      session: next,
      ...(sessionEstablished === undefined ? {} : { sessionEstablished }),
      posted,
      probe,
      faults,
      readies,
      ...into
    })
  const tree = await mountTreeAsync(render(session))
  return {
    tree,
    posted,
    probe,
    faults,
    readies,
    update: async (next: MobileWebShellSessionState, into?: Rendered) => {
      await act(async () => {
        tree.update(render(next, into))
      })
    },
    deliver: (...frames: string[]) => deliverTo(probe, ...frames),
    frames: (sessionId: string) => posted.filter((frame) => frame.sessionId === sessionId).map(read)
  }
}

/** A session-one mount whose page has said `ready`. */
async function openSession() {
  const mounted = await mount(readyState('session-one'))
  await mounted.deliver(READY)
  return mounted
}

beforeEach(() => {
  doubles.client = createFakeRpcClient()
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  // `spyOn` on an already-spied method hands back the same mock, calls and all.
  warned.mockClear()
})

describe('the bridge channel', () => {
  it('is closed until the session is ready and opens with it', async () => {
    const mounted = await mount({ kind: 'checking' })
    expect(mounted.probe.view?.bridgeEnabled).toBe(false)
    await mounted.update(readyState('session-one'))
    expect(mounted.probe.view?.bridgeEnabled).toBe(true)
  })

  it('answers the page through the handle of the session it belongs to', async () => {
    const mounted = await openSession()
    expect(mounted.frames('session-one')).toEqual([
      expect.objectContaining({ type: 'init', sessionId: 'session-one', buildId: 'build-a' })
    ])
  })

  it('names the screen the page stands in for, so its document at `/` is not what it opens', async () => {
    const mounted = await openSession()
    expect(mounted.frames('session-one')).toEqual([
      expect.objectContaining({
        type: 'init',
        route: { pathname: '/h/host-1' },
        pageRoutes: ['/h/[hostId]'],
        host: SNAPSHOT.host,
        storage: STORAGE
      })
    ])
  })

  it('opens a screen the page hands back, through the caller that owns the stack', async () => {
    const mounted = await openSession()
    await mounted.deliver(
      clientFrame({ type: 'notify', name: 'navigate', href: '/h/host-1/session/wt-1' })
    )
    expect(mounted.probe.navigations).toEqual(['/h/host-1/session/wt-1'])
  })

  it("hands the page's first paint to the caller that owns the cover over the view", async () => {
    const mounted = await openSession()
    expect(mounted.probe.paints).toBe(0)
    await mounted.deliver(clientFrame({ type: 'notify', name: BRIDGE_PAGE_PAINTED }))
    expect(mounted.probe.paints).toBe(1)
  })

  it('hands a URL the page asked for to the caller that can leave the app', async () => {
    const mounted = await openSession()
    await mounted.deliver(
      clientFrame({ type: 'notify', name: 'externalLink', url: 'https://example.com/x' })
    )
    expect(mounted.probe.externalLinks).toEqual(['https://example.com/x'])
    expect(mounted.probe.navigations).toEqual([])
  })

  it('pops the stack the page was pushed onto, through the caller that owns it', async () => {
    const mounted = await openSession()
    await mounted.deliver(NAVIGATE_BACK)
    expect(mounted.probe.backPops).toBe(1)
    expect(mounted.probe.navigations).toEqual([])
  })

  it('does not rebuild the host for a route object the caller built again', async () => {
    const mounted = await openSession()
    await mounted.deliver(STATUS_REQUEST)
    // The harness passes a fresh `{ pathname }` each render; a rebuild would settle that request.
    await mounted.update(readyState('session-one'))
    expect(mounted.frames('session-one').filter((frame) => frame.type === 'error')).toEqual([])
  })

  it('hands a page fault to the screen and asks the client for nothing', async () => {
    // The grant comes with the session, so the page asks for one before it reports anything.
    const mounted = await openSession()
    await mounted.deliver(faultFrame())
    expect(mounted.faults).toEqual([thrown('the route threw')])
    expect(fakeClient().requests).toEqual([])
  })

  it('reports a fault from the page on screen, never from the one it replaced', async () => {
    const mounted = await mount(readyState('session-one'))
    const stale = mounted.probe.view
    await mounted.update(readyState('session-two'))
    // The live page asks first, so the session fence is what refuses the stale frame.
    await mounted.deliver(READY)
    await act(async () => {
      stale?.onBridgeMessage({ nativeEvent: { json: faultFrame('a dead page') } })
    })
    expect(mounted.faults).toEqual([])
  })

  it('forwards to the client the hook was given', async () => {
    const mounted = await openSession()
    await mounted.deliver(STATUS_REQUEST)
    expect(fakeClient().requests.map((request) => request.method)).toEqual(['status.get'])
  })

  it('answers an early ready only once its bridge host exists', async () => {
    doubles.client = null
    const mounted = await mount(readyState('session-one'))
    expect(mounted.probe.view?.bridgeEnabled).toBe(true)
    await mounted.deliver(READY)
    expect(mounted.posted).toEqual([])

    doubles.client = createFakeRpcClient()
    await mounted.update(readyState('session-one'))
    expect(mounted.frames('session-one')).toEqual([
      expect.objectContaining({ type: 'init', sessionId: 'session-one' })
    ])
  })

  it('logs a frame it dropped for want of a host once per session, naming what is missing', async () => {
    doubles.client = null
    const dropped = () =>
      connectionLogStore
        .get('host-1')
        .filter((entry) => entry.message === 'Web shell: page frame with no bridge host')
    const before = dropped().length
    const mounted = await mount(readyState('session-one'))
    await mounted.deliver(READY, READY)
    expect(dropped().slice(before)).toEqual([
      expect.objectContaining({ detail: 'client=null snapshot=ok' })
    ])
    await mounted.update(readyState('session-two'))
    await mounted.deliver(READY)
    expect(dropped().slice(before)).toHaveLength(2)
  })
})

describe('teardown', () => {
  it('posts a retiring session nothing into the page that replaced it', async () => {
    const mounted = await mount(readyState('session-one'))
    await mounted.deliver(STATUS_REQUEST)
    await mounted.update(readyState('session-two'))
    expect(mounted.frames('session-two')).toEqual([])
    // The retiring host still tried, and the rejection is what said the view was gone.
    expect(warned).toHaveBeenCalledTimes(1)
  })

  it(`routes the next session's frames to the next host`, async () => {
    const mounted = await mount(readyState('session-one'))
    await mounted.update(readyState('session-two'))
    await mounted.deliver(READY)
    expect(mounted.frames('session-two')).toEqual([
      expect.objectContaining({ type: 'init', sessionId: 'session-two' })
    ])
  })

  it('disposes when the session leaves ready, and answers nothing after', async () => {
    const mounted = await openSession()
    await mounted.deliver(clientFrame({ type: 'subscribe', id: ID, method: 'x.sub', params: {} }))
    await mounted.update({ kind: 'failed', reason: 'render-process-gone', retriedOnce: false })
    expect(fakeClient().streams[0]?.unsubscribes).toBe(1)
    await mounted.deliver(STATUS_REQUEST, READY)
    // The `init` the session opened with, and nothing after the host left ready.
    expect(mounted.frames('session-one').filter((frame) => frame.type !== 'init')).toEqual([])
    expect(fakeClient().requests).toEqual([])
  })

  it('carries the dropped-frame total from the host to the screen', async () => {
    const mounted = await openSession()
    await mounted.deliver(SCREENCAST)
    await act(async () => {
      fakeClient().streams[0]?.emitBinary?.(OVERSIZED_FRAME)
      fakeClient().streams[0]?.emitBinary?.({ ...OVERSIZED_FRAME, seq: 2 })
    })
    // The leading 0 is the host announcing a fresh count as it is built; then one per drop.
    expect(mounted.probe.droppedBinaryFrames).toEqual([0, 1, 2])
    // Dropped, not ended: the stream is still the shell's to serve.
    expect(fakeClient().streams[0]?.unsubscribes).toBe(0)
  })

  // A count kept past its host would fall on the next drop, which reads as frames coming back.
  it('resets the dropped-frame total when the host is rebuilt', async () => {
    const mounted = await openSession()
    await mounted.deliver(SCREENCAST)
    await act(async () => {
      fakeClient().streams[0]?.emitBinary?.(OVERSIZED_FRAME)
    })
    expect(mounted.probe.droppedBinaryFrames).toEqual([0, 1])
    await mounted.update(readyState('session-two'))
    expect(mounted.probe.droppedBinaryFrames).toEqual([0, 1, 0])
  })

  it('disposes on unmount and settles what was in flight as delivery-unknown', async () => {
    const mounted = await openSession()
    await mounted.deliver(STATUS_REQUEST)
    await act(async () => {
      mounted.tree.unmount()
    })
    // The host is torn down while its view is still attached, so the page hears why.
    expect(mounted.frames('session-one').filter((frame) => frame.type !== 'init')).toEqual([
      expect.objectContaining({ type: 'error', id: ID })
    ])
    expect(warned).not.toHaveBeenCalled()
    fakeClient().requests[0]?.resolve(rpcSuccess('wire-1', 'ok'))
    await flushBridge()
    expect(mounted.posted).toHaveLength(2)
  })

  it('ignores a frame that arrives for a session the hook has moved past', async () => {
    const mounted = await mount(readyState('session-one'))
    const stale = mounted.probe.view
    await mounted.update(readyState('session-two'))
    await act(async () => {
      stale?.onBridgeMessage({ nativeEvent: { json: READY } })
    })
    expect(mounted.posted).toEqual([])
  })
})

describe('diagnostics', () => {
  it('warns once for the frames one page has refused, not once each', async () => {
    const mounted = await mount(readyState('session-one'))
    await mounted.deliver(
      '{"v":1,"type":',
      clientFrame({ type: 'request', id: 'short', method: 'x' })
    )
    expect(warned).toHaveBeenCalledTimes(1)
  })

  it('names the notification it refused and why, rather than blaming the view', async () => {
    const mounted = await mount(readyState('session-one'))
    // No `ready` first, so the page holds nothing the host issued and the frame is refused for it.
    await mounted.deliver(faultFrame('too early'))
    expect(mounted.faults).toEqual([])
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('refused a page notification'), {
      name: BRIDGE_FAULT_GRANT,
      why: 'before-ready'
    })
  })

  it('starts the count over for the next page', async () => {
    const mounted = await mount(readyState('session-one'))
    await mounted.deliver('{"v":1,"type":')
    await mounted.update(readyState('session-two'))
    await mounted.deliver('{"v":1,"type":')
    expect(warned).toHaveBeenCalledTimes(2)
  })
})

describe('the callbacks a render passes', () => {
  it('faults into the latest render, not into the closure the host was built with', async () => {
    const mounted = await mount(readyState('session-one'))
    const second: BridgeErrorCapture[] = []
    // One session throughout, so only the ref refresh can carry the second render's callback.
    await mounted.update(readyState('session-one'), { faults: second })
    await mounted.deliver(READY, faultFrame())
    expect(mounted.faults).toEqual([])
    expect(second).toEqual([thrown('the route threw')])
  })
})

describe('client changes', () => {
  it('rebuilds the host on a new client, so nothing crosses to the one that was replaced', async () => {
    const first = fakeClient()
    const mounted = await openSession()
    const next = createFakeRpcClient()
    doubles.client = next
    await mounted.update(readyState('session-one'))
    await mounted.deliver(STATUS_REQUEST)
    expect(next.requests).toHaveLength(1)
    expect(first.requests).toHaveLength(0)
  })

  // A client swapped under a live page is not a new document, so the claim belongs to the session.
  it('keeps delivering Back to an open sheet after the host is rebuilt under it', async () => {
    const mounted = await openSession()
    await mounted.deliver(BACK_CLAIM)
    expect(mounted.probe.backClaims).toEqual([true])
    doubles.client = createFakeRpcClient()
    await mounted.update(readyState('session-one'))
    expect(mounted.probe.backClaims).toEqual([true])
    const before = mounted.frames('session-one').length
    await act(async () => {
      expect(mounted.probe.view?.sendBack()).toBe(true)
    })
    expect(mounted.frames('session-one').slice(before)).toEqual([{ v: 1, type: BRIDGE_BACK_FRAME }])
  })

  it('drops the carried claim when the next document says ready', async () => {
    const mounted = await openSession()
    await mounted.deliver(BACK_CLAIM)
    doubles.client = createFakeRpcClient()
    await mounted.update(readyState('session-one'))
    await mounted.deliver(READY)
    expect(mounted.probe.backClaims).toEqual([true, false])
  })

  it('hands the host over in the commit, so no frame reaches the replaced client', async () => {
    const first = fakeClient()
    const posted: PostedFrame[] = []
    const probe = newProbe()
    const render = (deliver: readonly string[]): ReactElement =>
      createElement(DeliverDuringCommit, { deliver, posted, probe, faults: [], readies: [] })
    const tree = await mountTreeAsync(render([]))
    const next = createFakeRpcClient()
    doubles.client = next
    // Same session id, so only the commit handover keeps this off the replaced client. The `ready`
    // rides along because the rebuilt host serves no request before one.
    await act(async () => {
      tree.update(render([READY, STATUS_REQUEST]))
    })
    expect(first.requests).toHaveLength(0)
    expect(next.requests).toHaveLength(1)
  })
})

describe('the props one render passed', () => {
  // A rebuild would settle the open request as an `error` and announce a fresh dropped count.
  it('routes each of them into the latest render, without rebuilding the host', async () => {
    const mounted = await openSession()
    const { probe: first, faults: firstFaults, readies: firstReadies } = mounted
    const second = newProbe()
    const secondFaults: BridgeErrorCapture[] = []
    const secondReadies: string[] = []
    // Left open across the re-render: a rebuilt host settles it delivery-unknown on its way out.
    await mounted.deliver(STATUS_REQUEST)
    await mounted.update(readyState('session-one'), {
      probe: second,
      faults: secondFaults,
      readies: secondReadies
    })
    await deliverTo(
      second,
      clientFrame({ type: 'notify', name: 'navigate', href: '/h/host-1/session/wt-2' }),
      clientFrame({ type: 'notify', name: 'externalLink', url: 'https://example.com/y' }),
      clientFrame({ type: 'notify', name: BRIDGE_HAPTICS_NOTIFY, kind: 'selection' }),
      NAVIGATE_BACK,
      // Answered out of `readStorage`, so this frame pins that callback as well as the write.
      clientFrame({
        type: 'notify',
        name: 'storage',
        key: 'quirky:pins:host-1',
        value: '["wt-2"]'
      }),
      faultFrame(),
      READY
    )
    const heard = (probe: Probe, faults: BridgeErrorCapture[], readies: string[]) => ({
      navigations: probe.navigations,
      externalLinks: probe.externalLinks,
      haptics: probe.haptics,
      backPops: probe.backPops,
      storageWrites: probe.storageWrites,
      faults,
      readies
    })
    expect(heard(first, firstFaults, firstReadies)).toEqual({
      navigations: [],
      externalLinks: [],
      haptics: [],
      backPops: 0,
      storageWrites: [],
      faults: [],
      // The handshake the first render was on screen for, and nothing after it.
      readies: ['session-one']
    })
    expect(heard(second, secondFaults, secondReadies)).toEqual({
      navigations: ['/h/host-1/session/wt-2'],
      externalLinks: ['https://example.com/y'],
      haptics: ['selection'],
      backPops: 1,
      storageWrites: [{ key: 'quirky:pins:host-1', value: '["wt-2"]' }],
      faults: [thrown('the route threw')],
      readies: ['session-one']
    })
    expect(mounted.posted.map((frame) => read(frame).type)).not.toContain('error')
    // Announced once, to the render that was on screen when the one host was built.
    expect(first.droppedBinaryFrames).toEqual([0])
    expect(second.droppedBinaryFrames).toEqual([])
  })
})

describe('a session that handshook before this host existed', () => {
  it('serves a request from a page that never said `ready` to this host', async () => {
    const mounted = await mount(readyState('session-one'), true)
    await mounted.deliver(STATUS_REQUEST)
    expect(fakeClient().requests.map((request) => request.method)).toEqual(['status.get'])
  })

  // The control: the same frame on a session the caller has not opened is still refused.
  it('refuses one on a session the caller says nothing about', async () => {
    const mounted = await mount(readyState('session-one'))
    await mounted.deliver(STATUS_REQUEST)
    expect(fakeClient().requests).toEqual([])
  })
})
