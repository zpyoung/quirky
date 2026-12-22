import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import type { MobileWebBundleFetchResult } from '../transport/mobile-web-bundle-fetch'
import type { MobileWebBundleManifestRead } from '../transport/mobile-web-bundle-reply-schemas'
import type { ActiveGeneration, GenerationStore } from './generation-store'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'

// The runner, not the rules: abandoning and aborting effects whose session is gone.
type Settle<T> = (value: T) => void

type Doubles = {
  connection: { client: object | null; state: string }
  gates: {
    statusPending: boolean
    statusReadable: boolean
    hostCapabilities: string[]
    hostProtocolWindow: { protocolVersion: number; minCompatibleMobileVersion: number }
  }
  manifestReads: number
  manifestClients: unknown[]
  manifestRejection: unknown
  fetches: { signal: AbortSignal; settle: Settle<MobileWebBundleFetchResult> }[]
  manifest: MobileWebBundleManifestRead
}

const doubles = vi.hoisted((): Doubles => {
  const manifest: MobileWebBundleManifestRead = {
    schemaVersion: 1,
    buildId: 'b'.repeat(64),
    minCompatibleRuntimeProtocolVersion: 2,
    runtimeProtocolVersion: 5,
    pageVersion: 1,
    entrypoint: 'index.html',
    totalBytes: 2048,
    assets: [
      { path: 'index.html', sha256: 'c'.repeat(64), byteLength: 2048, contentType: 'text/html' }
    ],
    routes: [{ pathname: '/h/[hostId]', grants: ['navigate'] }]
  }
  return {
    connection: { client: {}, state: 'connected' },
    gates: {
      statusPending: false,
      statusReadable: true,
      // Filled in `beforeEach`: a hoisted factory runs before this module's imports do.
      hostCapabilities: [],
      hostProtocolWindow: { protocolVersion: 10, minCompatibleMobileVersion: 1 }
    },
    manifestReads: 0,
    manifestClients: [],
    manifestRejection: null,
    fetches: [],
    manifest
  }
})

vi.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length) }))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: { cache: '' } }))
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }))
vi.mock('../transport/encode-base64url', () => ({ encodeBase64Url: () => 'session-id' }))
vi.mock('../components/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => doubles.gates
}))
vi.mock('../transport/host-client-hooks', () => ({ useHostClient: () => doubles.connection }))
vi.mock('../transport/rpc-operation', () => ({
  defineRpcOperation: (definition: unknown) => definition,
  runRpcOperation: async (client: unknown) => {
    doubles.manifestReads += 1
    doubles.manifestClients.push(client)
    if (doubles.manifestRejection !== null) {
      throw doubles.manifestRejection
    }
    return { manifest: doubles.manifest }
  }
}))
vi.mock('../transport/mobile-web-bundle-fetch', () => ({
  fetchMobileWebBundle: (args: { signal: AbortSignal }) =>
    new Promise<MobileWebBundleFetchResult>((resolve) => {
      doubles.fetches.push({ signal: args.signal, settle: resolve })
    })
}))

import { BRIDGE_READY_RETRY_MAX_MS } from './bridge/bridge-client-init-handshake'
import { mountHookAsync } from '../test-support/mounted-react'
import { DOCUMENT_LOAD_DEADLINE_MS, PAGE_READY_DEADLINE_MS } from './mobile-web-shell-runtime'
import { inertGenerationStore } from './mobile-web-shell-session-test-fixtures'
import { SHELL_STALL_LOG_MS } from './shell-lifecycle-log'
import { connectionLogStore } from '../transport/persisted-connection-log-store'
import { useMobileWebShellSession } from './use-mobile-web-shell-session'

const HOST_ID = 'host-1'
const DIRECTORY = 'file:///cache/mobile-web/host/generations/b'

function activeGeneration(): ActiveGeneration {
  return { buildId: doubles.manifest.buildId, directory: DIRECTORY, manifest: doubles.manifest }
}

/** A store whose cache read is held open, so a test decides when the answer arrives. Staging can
 *  be held too, the only way to stand between it and the commit. */
function createFakeStore() {
  let settleCacheRead: Settle<ActiveGeneration | null> = () => {}
  let releaseStage: () => void = () => {}
  let heldStage = false
  let staged = 0
  let committed = 0
  let aborted = 0
  const store = inertGenerationStore({
    readActiveGeneration: () =>
      new Promise<ActiveGeneration | null>((resolve) => {
        settleCacheRead = resolve
      }),
    stageGeneration: async () => {
      staged += 1
      if (heldStage) {
        await new Promise<void>((resolve) => {
          releaseStage = resolve
        })
      }
      return { hostKey: 'host-key', ...activeGeneration() }
    },
    commitGeneration: async () => {
      committed += 1
      return activeGeneration()
    },
    abortStagedGeneration: async () => {
      aborted += 1
    }
  })
  return {
    store,
    settleCacheRead: (value: ActiveGeneration | null) => settleCacheRead(value),
    holdStage: () => {
      heldStage = true
    },
    settleStage: () => releaseStage(),
    staged: () => staged,
    committed: () => committed,
    aborted: () => aborted
  }
}

/** Armed timers, never real ones; each keeps its delay so a test can pin what was asked for. */
type ArmedTimer = { delayMs: number; run: () => void; cancelled: boolean }

function createTimerSeam() {
  const armed: ArmedTimer[] = []
  return {
    armed,
    setTimer: (run: () => void, delayMs: number): (() => void) => {
      const timer: ArmedTimer = { delayMs, run, cancelled: false }
      armed.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    /** Fires every timer still armed, in the order it was armed. */
    fire: (): void => {
      // A snapshot: firing one may arm another, and the new one is not part of this round.
      for (const timer of armed.slice()) {
        if (!timer.cancelled) {
          timer.run()
        }
      }
    }
  }
}

function live(timers: readonly ArmedTimer[], delayMs?: number): ArmedTimer[] {
  return timers.filter(
    (timer) => !timer.cancelled && (delayMs === undefined || timer.delayMs === delayMs)
  )
}

async function mount(store: GenerationStore) {
  const timers = createTimerSeam()
  const hook = await mountHookAsync<string, ReturnType<typeof useMobileWebShellSession>>(
    (routePathname) =>
      useMobileWebShellSession({
        hostId: HOST_ID,
        routePathname,
        runtime: {
          createStore: () => store,
          mintSessionId: () => 'session-id',
          now: () => 0,
          setTimer: timers.setTimer
        }
      }),
    '/h/host-1'
  )
  const session = () => hook.current
  return { hook, session, timers, state: () => hook.current.state }
}

async function flush(): Promise<void> {
  await act(async () => undefined)
}

/** Mounts with the cache read answered, which is as far as the first effect goes. */
async function mountRead(generation: ActiveGeneration | null, fake = createFakeStore()) {
  const mounted = await mount(fake.store)
  fake.settleCacheRead(generation)
  await flush()
  return { ...mounted, fake }
}

function firstDownload() {
  const inFlight = doubles.fetches[0]
  if (inFlight === undefined) {
    throw new Error('no download was started')
  }
  return inFlight
}

function fetched(): MobileWebBundleFetchResult {
  return { manifest: doubles.manifest, assets: new Map(), totalBytes: 2048, elapsedMs: 1 }
}

beforeEach(() => {
  doubles.manifestReads = 0
  doubles.manifestClients.length = 0
  doubles.manifestRejection = null
  doubles.fetches.length = 0
  doubles.connection = { client: {}, state: 'connected' }
  doubles.gates.hostCapabilities = [MOBILE_WEB_BUNDLE_CAPABILITY]
})

describe('the hybrid shell runner', () => {
  it('abandons the cache read of a session that has been unmounted', async () => {
    const fake = createFakeStore()
    const mounted = await mount(fake.store)
    mounted.hook.unmount()
    fake.settleCacheRead(null)
    await flush()
    expect(doubles.manifestReads).toBe(0)
  })

  it('aborts the download an unmount interrupts, and never writes what it was pulling', async () => {
    const { hook, fake } = await mountRead(null)
    expect(doubles.fetches).toHaveLength(1)
    const inFlight = firstDownload()
    hook.unmount()
    expect(inFlight.signal.aborted).toBe(true)
    inFlight.settle(fetched())
    await flush()
    expect(fake.staged()).toBe(0)
    expect(fake.committed()).toBe(0)
  })

  it('shows the cached workspace when the socket drops the manifest read it was waiting on', async () => {
    // The rejection reaches the reducer before the reachability change does.
    doubles.manifestRejection = markRpcDeliveryUnknown(new Error('Connection interrupted'))
    const { hook } = await mountRead(activeGeneration())

    expect(doubles.manifestReads).toBe(1)
    expect(doubles.fetches).toHaveLength(0)
    expect(hook.renders.map((render) => render.state.kind)).toContain('ready')
  })

  it('takes the staged tree back out when the unmount lands between staging and the commit', async () => {
    const held = createFakeStore()
    held.holdStage()
    const { hook, fake } = await mountRead(null, held)
    firstDownload().settle(fetched())
    await flush()
    expect(fake.staged()).toBe(1)

    hook.unmount()
    await act(async () => {
      fake.settleStage()
    })
    // The commit renames into the active slot, so the staging tree cannot undo it.
    expect(fake.committed()).toBe(0)
    expect(fake.aborted()).toBe(1)
    expect(hook.renders.map((render) => render.state.kind)).not.toContain('ready')
  })

  it('reads the manifest through the client the host has now, not the one it opened with', async () => {
    const { hook, session, fake } = await mountRead(null)
    expect(doubles.manifestClients).toHaveLength(1)
    // Same reachability, new client object: only the next flow shows which one the runner kept.
    const reconnected = {}
    doubles.connection = { client: reconnected, state: 'connected' }
    await hook.rerenderAsync('/h/host-1')
    await act(async () => {
      session().retry()
    })
    fake.settleCacheRead(null)
    await flush()
    expect(doubles.manifestClients.at(-1)).toBe(reconnected)
  })

  it('abandons the download still in flight when Try again starts a new one', async () => {
    const { session, fake } = await mountRead(null)
    const first = firstDownload()
    await act(async () => {
      session().retry()
    })
    expect(first.signal.aborted).toBe(true)
    first.settle(fetched())
    await flush()
    expect(fake.staged()).toBe(0)
  })
})

// A bundle whose entry throws still commits its document, so only a clock ends a blank page.
describe('the wait for the page to speak', () => {
  async function ready() {
    const mounted = await mountRead(activeGeneration())
    expect(mounted.state().kind).toBe('ready')
    return mounted
  }

  async function report(...signals: (() => void)[]) {
    await act(async () => {
      for (const signal of signals) {
        signal()
      }
    })
  }

  it(`waits out several of the page's own asks before it gives up on one`, () => {
    expect(PAGE_READY_DEADLINE_MS / BRIDGE_READY_RETRY_MAX_MS).toBe(5)
  })

  it('fails the generation a finished document never spoke for, and asks to fetch it again', async () => {
    const { session, state, timers } = await ready()
    await report(session().reportDocumentLoaded)
    // The others are the activation's load wait, spent by this load, and the log-only stall warning.
    expect(live(timers.armed).map((timer) => timer.delayMs)).toEqual([
      DOCUMENT_LOAD_DEADLINE_MS,
      SHELL_STALL_LOG_MS,
      PAGE_READY_DEADLINE_MS
    ])
    await report(timers.fire)
    // `checking`, not the failure screen: the cache is dropped and the flow runs once more.
    expect(state().kind).toBe('checking')
  })

  it('fails a generation whose document the view never finished, instead of spinning forever', async () => {
    const { session, state, timers } = await ready()
    await report(session().reportDocumentStarted)
    expect(live(timers.armed, DOCUMENT_LOAD_DEADLINE_MS)).toHaveLength(1)
    await report(timers.fire)
    expect(state().kind).toBe('checking')
  })

  it('stops the clock when the page speaks inside it, whichever of the two lands first', async () => {
    const { session, state, timers } = await ready()
    await report(session().reportDocumentLoaded, session().reportPageReady)
    await report(timers.fire)
    expect(state().kind).toBe('ready')
  })

  // A rebuilt bridge host takes "this session has handshaken" from the render.
  it('reports the handshake the page completed, for the host that is rebuilt over it', async () => {
    const { session } = await ready()
    expect(session().pageReady).toBe(false)
    await report(session().reportPageReady)
    expect(session().pageReady).toBe(true)
  })

  it('arms nothing when the page spoke before the document was reported finished', async () => {
    const { session, timers } = await ready()
    await report(session().reportPageReady, session().reportDocumentLoaded)
    expect(timers.armed.filter((timer) => timer.delayMs === PAGE_READY_DEADLINE_MS)).toEqual([])
  })

  it('re-arms a session the route rebuilt, with the host and its gates unchanged', async () => {
    const fake = createFakeStore()
    const { hook, state } = await mount(fake.store)
    await act(async () => {
      fake.settleCacheRead(null)
    })
    await hook.rerenderAsync('/h/host-1/tasks')
    // A session nobody told the gates about never asks for this read and stays in `checking`.
    await act(async () => {
      fake.settleCacheRead(null)
    })
    await flush()
    // Pinned to the wall for an unlisted route: a failure would also leave `checking`.
    expect(state()).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'page-route-unlisted' }
    })
  })

  it('logs one stall warning for a page that never draws, without moving the session', async () => {
    const before = connectionLogStore.get(HOST_ID).length
    const { session, state, timers } = await ready()
    await report(session().reportDocumentLoaded, session().reportPageReady)
    const stallTimers = live(timers.armed, SHELL_STALL_LOG_MS)
    // A page signal that leaves the cover up re-arms nothing.
    expect(stallTimers).toHaveLength(1)
    await report(() => stallTimers[0]?.run())
    expect(state().kind).toBe('ready')
    expect(connectionLogStore.get(HOST_ID).slice(before)).toEqual([
      expect.objectContaining({
        message: 'Web shell: page has not drawn after 15s',
        detail: expect.stringContaining('page ready=yes readyAsks=1 documentLoaded=yes')
      })
    ])
  })

  it('writes one line for a healthy open, on paint', async () => {
    const before = connectionLogStore.get(HOST_ID).length
    const { session, timers } = await ready()
    await report(
      session().reportDocumentLoaded,
      session().reportPageReady,
      session().reportPagePainted
    )
    expect(
      connectionLogStore
        .get(HOST_ID)
        .slice(before)
        .map((entry) => `${entry.message} | ${entry.detail}`)
    ).toEqual([expect.stringMatching(/^Web shell: page painted \| source=cache build=\S{1,8} /)])
    expect(live(timers.armed, SHELL_STALL_LOG_MS)).toEqual([])
  })

  it("logs a stall for the first open's checking state, which no transition line covers", async () => {
    const before = connectionLogStore.get(HOST_ID).length
    const { state, timers } = await mount(createFakeStore().store)
    expect(state().kind).toBe('checking')
    const stallTimers = live(timers.armed, SHELL_STALL_LOG_MS)
    expect(stallTimers).toHaveLength(1)
    await report(() => stallTimers[0]?.run())
    expect(connectionLogStore.get(HOST_ID).slice(before)).toEqual([
      expect.objectContaining({
        message: 'Web shell: still checking host after 15s',
        detail: 'gates=open cache=unread'
      })
    ])
  })

  it('cancels the armed deadline when the session it belongs to is torn down', async () => {
    const { hook, session, timers } = await ready()
    await report(session().reportDocumentLoaded)
    hook.unmount()
    expect(timers.armed.every((timer) => timer.cancelled)).toBe(true)
  })
})
