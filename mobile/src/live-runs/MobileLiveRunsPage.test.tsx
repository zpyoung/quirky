import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({
  state: 'active',
  listeners: new Set<(state: string) => void>(),
  said: [] as string[]
}))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    AccessibilityInfo: {
      announceForAccessibility: (message: string) => phone.said.push(message)
    },
    AppState: {
      get currentState() {
        return phone.state
      },
      addEventListener: (_event: string, listener: (state: string) => void) => {
        phone.listeners.add(listener)
        return { remove: () => phone.listeners.delete(listener) }
      }
    }
  })
)

import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import type { PluginLiveResourceSubscribeRequest } from '../../../src/shared/rpc-contract/plugins-params'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { MobileLiveRunsPage } from './MobileLiveRunsPage'

const NOW = 1_000_000
const PROJECT = 'folder:alpha'
const RECENT = {
  runId: 'run-1',
  pipelineName: 'Nightly',
  status: 'running',
  stageName: 'Build',
  progress: { done: 1, total: 3 }
}
const DELIVERY = {
  runId: 'run-1',
  delivery: 'running',
  currentStageId: 'build',
  progress: { done: 1, total: 3 },
  verification: { state: 'unverified', verified: 0, required: 1 },
  sources: [{ id: 'run', state: 'current', revision: 7 }]
}
const BUILD_STAGE = { stageId: 'build', name: 'Build' }

/** One paired host. Tests play its streams by hand. */
function pairedHost(capabilities = [PLUGIN_LIVE_RESOURCES_CAPABILITY]) {
  const requested: string[] = []
  /** The newest stream of each resource type. */
  const streams = new Map<
    unknown,
    {
      request: PluginLiveResourceSubscribeRequest
      emit: (result: unknown) => void
      sequence: number
    }
  >()
  const client = rpcTestClient((method) => {
    requested.push(method)
    switch (method) {
      case 'status.get':
        return rpcOk({ capabilities })
      case 'plugins.liveResources.acknowledge':
        return rpcOk({ held: true })
      case 'plugins.liveResources.release':
        return rpcOk({ released: true })
      default:
        throw new Error(`A read-only view asked for ${method}`)
    }
  })
  client.subscribe.mockImplementation((method, params, emit) => {
    requested.push(method)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page's port sends only this request, and the assertions below read it.
    const request = params as PluginLiveResourceSubscribeRequest
    streams.set(request.resource.type, { request, emit, sequence: 0 })
    return () => {}
  })
  const streamOf = (type: string) => {
    const stream = streams.get(type)
    if (!stream) {
      throw new Error(`Nobody follows ${type}`)
    }
    return stream
  }
  return {
    client,
    requested,
    requestOf: (type: string) => streamOf(type).request,
    refuse: (type: string) =>
      act(async () => streamOf(type).emit({ type: 'error', message: 'scope_denied' })),
    /** Sends the whole view, after `ready` on a new stream. */
    show: (type: string, revision: number, records: Record<string, object>) =>
      act(async () => {
        const stream = streamOf(type)
        if (stream.sequence === 0) {
          stream.emit({
            type: 'ready',
            stream: '7b1a4c1e-7d2f-4d8e-9c55-0f6f4c1f7a10',
            projectKey: PROJECT,
            resumed: false,
            leaseMs: 45_000
          })
        }
        stream.sequence += 1
        stream.emit({
          type: 'frame',
          sequence: stream.sequence,
          grant: 'g1',
          sentAt: Date.now(),
          frame: {
            contract: 1,
            kind: 'snapshot',
            reset: null,
            address: {
              version: 1,
              hostId: 'local',
              projectKey: PROJECT,
              ...stream.request.resource,
              keyspace: 1,
              schema: 1
            },
            cursor: { schema: 1, epoch: 'e1', revision },
            expiresAt: Date.now() + 300_000,
            freshness: { observedAt: Date.now(), staleAt: null },
            coverage: { state: 'complete', missing: [] },
            health: { state: 'healthy', reason: null },
            records: Object.entries(records).map(([id, value]) => ({ id, value }))
          }
        })
      })
  }
}
type PairedHost = ReturnType<typeof pairedHost>

const onOpenNeedsYou = vi.fn()
const pageFor = ({ client }: PairedHost) => (
  <MobileLiveRunsPage
    client={client}
    connState="connected"
    workspace="folder:alpha"
    onClose={() => {}}
    onOpenNeedsYou={onOpenNeedsYou}
  />
)
const texts = (page: ReactTestRenderer) =>
  page.root
    .findAll((node) => String(node.type) === 'Text')
    .map(({ props }) => [props.children].flat().join(''))
const press = (page: ReactTestRenderer, text: string) =>
  act(async () =>
    page.root
      .findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.findAll(({ type, props }) => String(type) === 'Text' && props.children === text)
            .length > 0
      )[0]
      ?.props.onPress()
  )
const setAppState = (state: string) =>
  act(async () => {
    phone.state = state
    phone.listeners.forEach((listener) => listener(state))
  })

async function openRun(host: PairedHost) {
  const page = await mountTreeAsync(pageFor(host))
  await host.show('recent-runs', 1, { 'recent.0': RECENT })
  await press(page, 'Nightly')
  await host.show('run-delivery', 1, { summary: DELIVERY, 'stage.0': BUILD_STAGE })
  return page
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  phone.state = 'active'
  phone.said.length = 0
  onOpenNeedsYou.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

it('follows a run, says only what matters, and leaves decisions to Needs you', async () => {
  const host = pairedHost()
  const page = await openRun(host)
  expect(texts(page)).toEqual(expect.arrayContaining(['Nightly', 'Build', '1 of 3 stages done']))
  expect(texts(page).find((text) => text.startsWith('Update 7,'))).toBeDefined()

  const saidBefore = phone.said.length
  await host.show('run-delivery', 2, {
    summary: { ...DELIVERY, progress: { done: 2, total: 3 } },
    'stage.0': BUILD_STAGE
  })
  expect(texts(page)).toContain('2 of 3 stages done')
  expect(phone.said).toHaveLength(saidBefore)
  expect(texts(page)).not.toContain('Open Needs you')

  await host.show('run-delivery', 3, {
    summary: DELIVERY,
    'stage.0': { ...BUILD_STAGE, pendingDecision: 'stage-approval' }
  })
  expect(phone.said.at(-1)).toBe('In progress. Build. Approve this stage’s work')
  await press(page, 'Open Needs you')
  expect(onOpenNeedsYou).toHaveBeenCalledOnce()
})

it('lets go in the background, then asks again and drops what it may no longer read', async () => {
  const host = pairedHost()
  const page = await openRun(host)
  await setAppState('background')
  expect(host.requested.slice(-2)).toEqual([
    'plugins.liveResources.release',
    'plugins.liveResources.release'
  ])

  await setAppState('active')
  expect(host.requestOf('run-delivery').resume).toMatchObject({
    cursor: { revision: 1 },
    grant: 'g1'
  })
  expect(texts(page)).toContain('Reconnecting. This may be out of date.')
  await host.refuse('recent-runs')
  await host.refuse('run-delivery')
  expect(texts(page).some((text) => text.includes('isn’t sharing'))).toBe(true)
  expect(texts(page)).not.toContain('Nightly')
  expect(texts(page)).not.toContain('Build')
})

it('shows nothing of one computer under another', async () => {
  const page = await openRun(pairedHost())
  const other = pairedHost()
  await act(async () => page.update(pageFor(other)))
  expect(texts(page)).not.toContain('Nightly')
  expect(other.requestOf('recent-runs').resume).toBeUndefined()
})

it('asks an older computer for nothing and says what would help', async () => {
  const older = pairedHost([])
  const page = await mountTreeAsync(pageFor(older))
  expect(texts(page)).toContain('Update Quirky on the computer to follow its runs here.')
  expect(older.requested).toEqual(['status.get'])
})
