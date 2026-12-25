// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcClientModule from '@/runtime/runtime-rpc-client'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import type { PluginLiveResourceSubscribeRequest } from '../../../../shared/rpc-contract/plugins-params'

type HostStream = {
  request: PluginLiveResourceSubscribeRequest
  handlers: RuntimeRpcSubscriptionHandlers
  sequence: number
}
const host = vi.hoisted(() => ({
  isSupported: true,
  requested: [] as string[],
  streams: new Map<unknown, HostStream>()
}))
vi.mock('@/runtime/use-worktree-runtime-target', () => {
  const target = { kind: 'environment', environmentId: 'env-1' }
  return { useWorktreeRuntimeTarget: () => target }
})
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcClientModule>()),
  runtimeEnvironmentSupportsCapability: async () => host.isSupported,
  callRuntimeRpc: async (_target: unknown, method: string) => {
    host.requested.push(method)
    return method === 'plugins.liveResources.acknowledge' ? { held: true } : { released: true }
  }
}))
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    method: string,
    request: PluginLiveResourceSubscribeRequest,
    handlers: RuntimeRpcSubscriptionHandlers
  ) => {
    host.requested.push(method)
    host.streams.set(request.resource.type, { request, handlers, sequence: 0 })
    return { unsubscribe: () => {} }
  }
}))

import LiveRunsDialog from './LiveRunsDialog'

const PROJECT = 'folder:alpha'
const RECENT = {
  runId: 'run-1',
  pipelineName: 'Nightly',
  status: 'running',
  stageName: 'Build',
  progress: { done: 1, total: 3 }
}
const DELIVERY = {
  delivery: 'running',
  currentStageId: 'build',
  progress: { done: 1, total: 3 },
  verification: { state: 'unverified', verified: 0, required: 1 },
  sources: [{ id: 'run', state: 'current', revision: 7 }]
}
const BUILD_STAGE = { stageId: 'build', name: 'Build' }

let container: HTMLDivElement
let root: Root

function streamOf(type: string): HostStream {
  const stream = host.streams.get(type)
  if (!stream) {
    throw new Error(`Nobody follows ${type}`)
  }
  return stream
}

/** Sends the whole view, after `ready` on a new stream. */
const show = (type: string, revision: number, records: Record<string, object>) =>
  act(async () => {
    const stream = streamOf(type)
    if (stream.sequence === 0) {
      stream.handlers.onEvent({
        type: 'ready',
        stream: '7b1a4c1e-7d2f-4d8e-9c55-0f6f4c1f7a10',
        projectKey: PROJECT,
        resumed: false,
        leaseMs: 45_000
      })
    }
    stream.sequence += 1
    stream.handlers.onEvent({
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

const shown = () => document.body.textContent ?? ''
const status = () => document.body.querySelector('[role="status"]')
function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(text)
  )
  if (!found) {
    throw new Error(`No button says ${text}`)
  }
  return found
}
const press = (text: string) => act(async () => button(text).click())

async function openDialog(): Promise<void> {
  await act(async () => root.render(<LiveRunsDialog />))
}
async function openRun(): Promise<void> {
  await openDialog()
  await show('recent-runs', 1, { 'recent.0': RECENT })
  await press('Nightly')
}

beforeEach(() => {
  host.isSupported = true
  host.requested.length = 0
  host.streams.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ activeModal: 'live-runs', modalData: { worktreeId: PROJECT } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

it('follows a run without asking for anything but its stream, and returns focus to its row', async () => {
  await openRun()
  expect(document.activeElement).toBe(button('All runs'))
  await show('run-delivery', 1, { summary: DELIVERY, 'stage.0': BUILD_STAGE })
  expect(shown()).toContain('1 of 3 stages done')
  expect(shown()).toContain('Update 7, read at')
  expect(streamOf('run-delivery').request).toMatchObject({
    reader: 'lab.run-history',
    workspace: PROJECT,
    resource: { provider: 'quirky.pipelines', key: 'run-1' }
  })

  await press('All runs')
  expect(document.activeElement).toBe(button('Nightly'))
  expect(new Set(host.requested)).toEqual(
    new Set([
      'plugins.liveResources.subscribe',
      'plugins.liveResources.acknowledge',
      'plugins.liveResources.release'
    ])
  )
})

it('says a new state out loud, but not a row that only counts up', async () => {
  await openRun()
  await show('run-delivery', 1, { summary: DELIVERY, 'stage.0': BUILD_STAGE })
  expect(status()?.textContent).toBe('In progress. Build')
  await show('run-delivery', 2, {
    summary: { ...DELIVERY, cost: { currency: 'USD', micros: '4500000', quality: 'reported' } },
    'stage.0': BUILD_STAGE
  })
  expect(shown()).toContain('4.50')
  expect(status()?.textContent).toBe('In progress. Build')
  await show('run-delivery', 3, {
    summary: DELIVERY,
    'stage.0': { ...BUILD_STAGE, pendingDecision: 'stage-approval' }
  })
  expect(status()?.textContent).toBe('In progress. Build. Approve this stage’s work')
})

it('leaves a pending decision to Needs you', async () => {
  await openRun()
  await show('run-delivery', 1, { summary: DELIVERY, 'stage.0': BUILD_STAGE })
  expect(() => button('Open Needs you')).toThrow()
  await show('run-delivery', 2, {
    summary: DELIVERY,
    'stage.0': { ...BUILD_STAGE, pendingDecision: 'stage-approval' }
  })
  await press('Open Needs you')
  expect(useAppStore.getState()).toMatchObject({
    activeModal: 'none',
    rightSidebarTab: 'needs-you',
    rightSidebarOpen: true
  })
})

it('drops everything it showed once the host withdraws access', async () => {
  await openRun()
  await show('run-delivery', 1, { summary: DELIVERY, 'stage.0': BUILD_STAGE })
  await act(async () => {
    for (const type of ['recent-runs', 'run-delivery']) {
      streamOf(type).handlers.onError({ code: 'runtime_error', message: 'scope_denied' })
    }
  })
  expect(status()?.textContent).toContain('isn’t sharing this project’s runs')
  expect(shown()).not.toMatch(/Nightly|Build|stages done|Update 7/)
})

it('asks an older host for nothing and names the way out', async () => {
  host.isSupported = false
  await openDialog()
  expect(status()?.textContent).toBe('Update Quirky on the computer to follow its runs here.')
  expect(host.requested).toEqual([])
})
