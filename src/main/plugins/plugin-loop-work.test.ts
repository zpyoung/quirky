import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { invokePluginCommand } from './plugin-command-invocation'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { LoopWorkPort } from './plugin-loop-work'
import type { RequestScope } from './plugin-requests'
import { PluginWorkstreamReads } from './plugin-workstream-reads'

const processMocks = vi.hoisted(() => ({ fork: vi.fn() }))
vi.mock('node:child_process', () => ({ fork: processMocks.fork }))

import { startPluginWorker, type PluginWorkerHandle } from './plugin-host-process'
import type { LoopWorkCause } from '../fork-loops/loop-nested-start'

const PROJECT = 'project:a'
const CAUSE: LoopWorkCause = {
  payer: { loopId: 'loop-secret', n: 3, attempt: 0, raceId: null },
  isPerson: false,
  problem: null
}
const ACQUIRE = {
  pluginKey: 'quirky.workstreams',
  name: 'scope.acquire',
  version: 1,
  projectKey: PROJECT,
  input: { operationId: 'scope-op' }
}

class FakeChild extends EventEmitter {
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  send = vi.fn()
  kill = vi.fn()
}

const children: FakeChild[] = []
afterEach(() => {
  children.splice(0).forEach((child) => child.emit('exit', 0))
  processMocks.fork.mockReset()
})

function plugin(id: string, publisher: string, contributes: object): ValidDiscoveredPlugin {
  return {
    pluginKey: `${publisher}.${id}`,
    rootDir: `/${id}`,
    isDev: false,
    contentHash: null,
    projectScopes: [PROJECT],
    generation: 'one',
    consentFingerprint: id,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher,
      id,
      name: id,
      version: '1.0.0',
      main: 'worker.mjs',
      engines: { quirky: '>=2.0.0' },
      requires: { commands: 1, projects: 1, invocation: 1, requests: 1 },
      capabilities: [{ kind: 'projects:read' }, { kind: 'requests:send' }],
      contributes
    })
  }
}

const pipelines = plugin('pipelines', 'quirky', {
  commands: [{ id: 'run', title: 'Run' }],
  requests: [{ pluginKey: ACQUIRE.pluginKey, name: ACQUIRE.name, version: 1 }]
})
const workstreams = plugin('workstreams', 'quirky', {
  provides: [
    { name: ACQUIRE.name, version: 1, handler: 'acquire', consumers: [pipelines.pluginKey] }
  ]
})

function granted(leaseId: string) {
  const versions = { lifecycleEpoch: 1, membershipRevision: 1 }
  return {
    status: 'acquired',
    lease: {
      scopeId: 'scope-1',
      leaseId,
      token: 'token',
      ...versions,
      restricted: false,
      expiresAt: 1
    },
    snapshot: { scopeId: 'scope-1', projectKey: PROJECT, active: true, ...versions, members: [] }
  }
}

function reads(answer: () => Promise<unknown>) {
  const asked: string[] = []
  const loops: NonNullable<ReturnType<LoopWorkPort>> = {
    begin: async () => ({ status: 'free' }),
    scopeRequested: (project, operationId, cause) => {
      if (cause.problem) {
        throw new Error(cause.problem)
      }
      asked.push(`requested ${project} ${operationId} for ${cause.payer?.loopId ?? 'nobody'}`)
    },
    scopeGranted: (project, operationId, leaseId) =>
      asked.push(`granted ${project} ${operationId} ${leaseId}`),
    scopeRefused: (project, operationId) => asked.push(`refused ${project} ${operationId}`)
  }
  const invokeCommand = vi.fn<PluginWorkerHandle['invokeCommand']>(async () => {
    asked.push('acquire')
    return answer()
  })
  const both = new Map([pipelines, workstreams].map((each) => [each.pluginKey, each]))
  const host = new PluginWorkstreamReads(new PluginExecutionLeaseRegistry(), {
    find: (key) => both.get(key),
    approved: () => true,
    ensure: async () => ({
      commands: ['acquire'],
      invokeCommand,
      deliverEvent: () => {},
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: () => {},
      onExit: () => {}
    }),
    loopWork: () => loops
  })
  return { asked, invokeCommand, host }
}

const scope: RequestScope = { check: () => {}, loopWork: CAUSE }

it('ties a pipeline scope to its loop before asking for it, whatever becomes of the answer', async () => {
  const { asked, host } = reads(async () => granted('lease-1'))
  await host.send(pipelines, ACQUIRE, scope)
  expect(asked).toEqual([
    `requested ${PROJECT} scope-op for loop-secret`,
    'acquire',
    `granted ${PROJECT} scope-op lease-1`
  ])

  const refused = reads(async () => ({ status: 'refused', code: 'busy' }))
  await refused.host.send(pipelines, ACQUIRE, scope)
  expect(refused.asked.at(-1)).toBe(`refused ${PROJECT} scope-op`)

  const lost = reads(async () => {
    throw new Error('worker exited')
  })
  await expect(lost.host.send(pipelines, ACQUIRE, scope)).rejects.toThrow('worker exited')
  expect(lost.asked.at(-1)).toBe('acquire')

  // asked again by the plugin itself, the answer still finds what was stored
  const later = reads(async () => granted('lease-1'))
  await later.host.send(pipelines, ACQUIRE)
  expect(later.asked.at(-1)).toBe(`granted ${PROJECT} scope-op lease-1`)

  const unread = reads(async () => granted('lease-1'))
  const problem = { ...scope, loopWork: { ...CAUSE, problem: "Loops can't be read" } }
  await expect(unread.host.send(pipelines, ACQUIRE, problem)).rejects.toThrow("can't be read")
  expect(unread.invokeCommand).not.toHaveBeenCalled()
})

it('hands the loop on from host to host and never shows it to a plugin', async () => {
  const start = async (
    executeHostCall: Parameters<typeof startPluginWorker>[0]['executeHostCall']
  ) => {
    const child = new FakeChild()
    children.push(child)
    processMocks.fork.mockReturnValue(child)
    const pending = startPluginWorker({
      pluginId: 'quirky.pipelines',
      rootDir: '/plugin',
      mainEntry: 'worker.js',
      entryPath: '/host.js',
      grantedCapabilities: [],
      log: vi.fn(),
      executeHostCall
    })
    child.emit('message', { type: 'ready', commands: ['run', 'acquire'] })
    return { child, worker: await pending }
  }
  const scopes: (RequestScope | undefined)[] = []
  const consumer = await start(async (_method, _params, callScope) => {
    scopes.push(callScope)
    return { ok: true, value: null }
  })
  void invokePluginCommand(
    { ensure: async () => consumer.worker },
    () => pipelines,
    pipelines.pluginKey,
    'run',
    { projectKey: PROJECT },
    { kind: 'local-cli', subject: 'cli' },
    undefined,
    undefined,
    undefined,
    CAUSE
  ).catch(() => {})
  await vi.waitFor(() =>
    expect(consumer.child.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'invokeCommand' })
    )
  )
  consumer.child.emit('message', {
    type: 'hostCall',
    callId: 1,
    invocationId: 0,
    method: 'requests.send',
    params: ACQUIRE
  })
  await vi.waitFor(() => expect(scopes).toHaveLength(1))
  expect(scopes[0]?.loopWork).toEqual(CAUSE)

  const provider = reads(async () => granted('lease-1'))
  await provider.host.send(pipelines, ACQUIRE, scopes[0])
  const [handler, input, invocation, dependency, hostScope] =
    provider.invokeCommand.mock.calls[0] ?? []
  expect(hostScope?.loopWork).toEqual(CAUSE)
  const { child, worker } = await start(vi.fn())
  void worker.invokeCommand(handler ?? '', input, invocation, dependency, hostScope).catch(() => {})

  const sent = JSON.stringify([consumer.child.send.mock.calls, child.send.mock.calls])
  expect(sent).toContain('scope-op')
  expect(sent).not.toMatch(/loop/i)
})
