import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamLifecycle } from '../../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { sessionLaunchResult } from '../../shared/plugins/session-operations'
import type { PluginWorkerParentMessage } from '../../shared/plugins/plugin-host-protocol'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  dispatchScopedExecutionSnapshot,
  type ExecutionSnapshotsPort
} from './plugin-execution-snapshots'
import { inspectScopedRepository } from './plugin-repository-reviews'
import { dispatchScopedSessionOperation, type SessionsPort } from './plugin-sessions'

const processMocks = vi.hoisted(() => ({ fork: vi.fn() }))
vi.mock('node:child_process', () => ({ fork: processMocks.fork }))

import {
  startPluginWorker,
  type PluginWorkerHostCallExecutor,
  type StartPluginWorkerOptions
} from './plugin-host-process'

class FakeChild extends EventEmitter {
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  send = vi.fn()
  kill = vi.fn()
}

function start(
  child: FakeChild,
  options: Pick<StartPluginWorkerOptions, 'prepare' | 'executeHostCall'>
) {
  processMocks.fork.mockReturnValue(child)
  return startPluginWorker({
    pluginId: 'quirky.workstreams',
    rootDir: '/plugin',
    mainEntry: 'worker.js',
    entryPath: '/host.js',
    grantedCapabilities: [],
    log: vi.fn(),
    ...options
  })
}

beforeEach(() => {
  processMocks.fork.mockReset()
})

const acceptHostCalls = () =>
  vi.fn<PluginWorkerHostCallExecutor>(async () => ({ ok: true, value: null }))

describe('admitted plugin host calls', () => {
  it('refuses a job wait or signal for a project outside the caller', async () => {
    const child = new FakeChild()
    const executeHostCall = acceptHostCalls()
    const pending = start(child, { executeHostCall })
    child.emit('message', { type: 'ready', commands: ['run'] })
    const worker = await pending
    const caller = { kind: 'plugin' as const, subject: 'lab.a', projectKeys: ['project:a'] }
    void worker.invokeCommand('run', {}, caller).catch(() => {})
    const key = { operationId: 'op', occurrence: 'done', attempt: 1 }
    const call = (method: string, projectKey: string) => {
      const signal = { name: 'result', version: 1 }
      const params =
        method === 'jobs.signal'
          ? { ...key, projectKey, signal, payload: {} }
          : {
              lease: { jobId: crypto.randomUUID(), token: crypto.randomUUID() },
              checkpoint: null,
              wait: { ...key, projectKey, signal }
            }
      child.emit('message', { type: 'hostCall', callId: 1, invocationId: 0, method, params })
    }
    for (const method of ['jobs.wait', 'jobs.signal']) {
      call(method, 'project:b')
      expect(child.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ ok: false, error: 'scope_denied' })
      )
    }
    expect(executeHostCall).not.toHaveBeenCalled()
    call('jobs.signal', 'project:a')
    expect(executeHostCall).toHaveBeenCalledOnce()
    child.emit('exit', 0)
  })

  it('lets a live event handler signal a job but not park one', async () => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const events = ['agent.session.completed' as const]
    const executeHostCall = acceptHostCalls()
    const pending = start(child, {
      prepare: { activationId, commands: [], events, contracts: {} },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands: [], events })
    const worker = await pending
    worker.deliverEvent('agent.session.completed', {})
    for (const method of ['jobs.wait', 'jobs.signal']) {
      child.emit('message', { type: 'hostCall', callId: 1, eventId: 0, method, params: {} })
    }
    expect(child.send).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, error: 'no active command' })
    )
    expect(executeHostCall).toHaveBeenCalledOnce()
    expect(executeHostCall.mock.calls[0]?.[0]).toBe('jobs.signal')
    child.emit('exit', 0)
  })

  it.each(['catalog pending', 'launch pending', 'disposed', 'exited', 'grant removed'] as const)(
    'settles a Workstream launch after create returns (%s)',
    async (boundary) => {
      const child = new FakeChild()
      const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
      const commands = ['panel.create']
      const projectKey = 'project:service'
      const workspaceId = 'quirky.workstreams:folder:home'
      const plugin: ValidDiscoveredPlugin = {
        pluginKey: 'quirky.workstreams',
        rootDir: '/plugin',
        isDev: false,
        contentHash: null,
        consentFingerprint: '',
        generation: activationId,
        projectScopes: [projectKey],
        manifest: pluginManifestSchema.parse({
          manifestVersion: 1,
          pluginApi: 2,
          publisher: 'quirky',
          id: 'workstreams',
          name: 'Workstreams',
          version: '1.0.0',
          engines: { quirky: '>=2.0.0' },
          main: 'worker.mjs',
          requires: { commands: 1, invocation: 1, projects: 1, sessions: 1 },
          capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
          contributes: { commands: [{ id: 'panel.create', title: 'Create' }] }
        })
      }
      const gate = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      const launch = vi.fn<SessionsPort['launch']>(async () => {
        if (boundary !== 'catalog pending') {
          reached.resolve()
          await gate.promise
        }
        return {
          status: 'started',
          sessionId: 'orchestrator',
          surface: 'chat',
          agent: 'claude',
          model: null,
          startedAt: new Date().toISOString()
        }
      })
      const stop = vi.fn<SessionsPort['stop']>(async () => ({ status: 'stopped' }))
      const response = Promise.withResolvers<unknown>()
      child.send.mockImplementation((message: PluginWorkerParentMessage) => {
        if (message.type === 'hostResult' && message.callId === 10) {
          if (message.ok) {
            response.resolve(message.value)
          } else {
            response.reject(new Error(message.error))
          }
        }
      })
      const ready = start(child, {
        prepare: { activationId, commands, events: [], contracts: { sessions: 1 } },
        executeHostCall: async (method, params, scope) => {
          if (method !== 'sessions.launch') {
            throw new Error(`Unexpected method: ${method}`)
          }
          try {
            const value = await dispatchScopedSessionOperation(
              plugin,
              method,
              params,
              async () => {
                if (boundary === 'catalog pending') {
                  reached.resolve()
                  await gate.promise
                }
                return { projects: [], repos: [], worktrees: [], folders: [], groups: [] }
              },
              {
                launch,
                stop,
                inspect: vi.fn(),
                setTitle: vi.fn(),
                startChat: vi.fn(),
                readChat: vi.fn(),
                readReply: vi.fn(),
                continueChat: vi.fn(),
                accessSupport: vi.fn(),
                agents: vi.fn(),
                list: vi.fn(),
                send: vi.fn()
              },
              new PluginExecutionLeaseRegistry(),
              () => scope?.check(),
              scope?.authorizeSessionLaunch
            )
            return { ok: true, value }
          } catch (error) {
            return { ok: false, code: 'capability_denied', error: String(error) }
          }
        }
      })
      child.emit('message', { type: 'ready', activationId, commands })
      const worker = await ready
      const db = new WorkstreamsDb(':memory:')
      const lifecycle = new WorkstreamLifecycle(db, {
        workspaces: {
          createFolder: async () => ({
            status: 'created',
            workspaceId,
            hostId: 'local',
            path: '/home',
            createdFiles: []
          }),
          createWorktree: vi.fn(),
          removeWorktree: vi.fn(),
          deleteFolder: vi.fn(),
          inspect: vi.fn(),
          readFile: vi.fn(),
          writeFile: vi.fn(),
          copyFile: vi.fn(),
          createBareWorktree: vi.fn(),
          discardPreview: vi.fn(),
          discardWorktree: vi.fn()
        },
        sessions: {
          launch: (params) => {
            child.emit('message', {
              type: 'hostCall',
              callId: 10,
              invocationId: 0,
              method: 'sessions.launch',
              params
            })
            return response.promise.then((value) => sessionLaunchResult.parse(value))
          },
          receipt: vi.fn(),
          draftLoop: vi.fn(),
          loopStart: vi.fn(),
          stop: vi.fn(),
          inspect: vi.fn(),
          setTitle: vi.fn(),
          startChat: vi.fn(),
          readChat: vi.fn(),
          readReply: vi.fn(),
          continueChat: vi.fn(),
          accessSupport: vi.fn(),
          agents: vi.fn(),
          list: vi.fn(),
          send: vi.fn()
        }
      })
      try {
        const command = worker.invokeCommand(
          'panel.create',
          {},
          { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] }
        )
        const created = await lifecycle.create({
          operationId: 'create',
          projectKey,
          name: 'Carry on',
          goal: 'Finish the job'
        })
        if (created.status !== 'created') {
          throw new Error(created.reason)
        }
        await reached.promise
        child.emit('message', { type: 'commandResult', callId: 0, ok: true, value: created })
        await command
        expect(created.workstream.orchestratorSessionId).toBeNull()
        expect(worker.inFlightCount()).toBe(0)
        let disposal: Promise<void> | undefined
        if (boundary === 'disposed') {
          disposal = worker.dispose()
        }
        if (boundary === 'exited') {
          child.emit('exit', 1)
        }
        if (boundary === 'grant removed') {
          plugin.projectScopes = []
        }
        gate.resolve()
        await lifecycle.whenIdle()
        const saved = db.getWorkstream(projectKey, created.workstream.id)
        if (boundary === 'catalog pending' || boundary === 'launch pending') {
          expect(saved).toMatchObject({ orchestratorSessionId: 'orchestrator', stopReason: null })
          expect(stop).not.toHaveBeenCalled()
        } else {
          expect(saved?.orchestratorSessionId).toBeNull()
          expect(saved?.stopReason).toContain(
            boundary === 'grant removed' ? 'scope_denied' : 'stale_generation'
          )
          expect(stop).toHaveBeenCalledExactlyOnceWith(plugin.pluginKey, {
            projectKey,
            sessionId: 'orchestrator',
            operationId: 'create:orchestrator'
          })
        }
        if (disposal) {
          child.emit('exit', 0)
          await disposal
        }
      } finally {
        gate.resolve()
        await lifecycle.whenIdle()
        db.close()
        worker.kill()
      }
    }
  )

  it.each([
    'executionSnapshots.readState',
    'executionSnapshots.run',
    'repositoryReviews.inspect'
  ] as const)('finishes %s after its command returns', async (method) => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['read']
    const projectKey = 'project:service'
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'quirky.pipelines',
      rootDir: '/plugin',
      isDev: false,
      contentHash: null,
      consentFingerprint: '',
      generation: activationId,
      projectScopes: [projectKey],
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'quirky',
        id: 'pipelines',
        name: 'Pipelines',
        version: '1.0.0',
        engines: { quirky: '>=2.0.0' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          executionSnapshots: 1,
          repositoryReviews: 1,
          pullRequests: 1
        },
        capabilities: [
          { kind: 'projects:read' },
          { kind: 'executionSnapshots:run' },
          { kind: 'pullRequests:read' }
        ],
        contributes: { commands: [{ id: 'read', title: 'Read' }] }
      })
    }
    const catalog = async () => ({
      projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['service'] }],
      repos: [{ id: 'service', projectGroupId: null }],
      worktrees: [{ id: 'tree', repoId: 'service', projectId: 'service' }],
      groups: [],
      folders: []
    })
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    const response = Promise.withResolvers<PluginWorkerParentMessage>()
    const wait = async () => {
      reached.resolve()
      await gate.promise
    }
    const snapshots: ExecutionSnapshotsPort = {
      readState: async () => {
        await wait()
        return {
          state: 'git',
          headOid: 'a'.repeat(40),
          branch: 'main',
          dirty: false,
          dirtyPaths: [],
          activeSessions: 0
        }
      },
      run: async () => {
        await wait()
        return {
          status: 'completed',
          exitCode: 0,
          timedOut: false,
          stdout: 'passed',
          stderr: '',
          headBefore: 'a'.repeat(40),
          headAfter: 'a'.repeat(40),
          sourceChanged: false,
          durationMs: 1
        }
      }
    }
    child.send.mockImplementation((message: PluginWorkerParentMessage) => {
      if (message.type === 'hostResult' && message.callId === 10) {
        response.resolve(message)
      }
    })
    const ready = start(child, {
      prepare: {
        activationId,
        commands,
        events: [],
        contracts: { executionSnapshots: 1, repositoryReviews: 1, pullRequests: 1 }
      },
      executeHostCall: async (_method, params, scope) => {
        try {
          const check = () => scope?.check()
          const value =
            method === 'repositoryReviews.inspect'
              ? await inspectScopedRepository(
                  plugin,
                  params,
                  catalog,
                  async () => {
                    await wait()
                    return { state: 'none' }
                  },
                  check
                )
              : await dispatchScopedExecutionSnapshot(
                  plugin,
                  method,
                  params,
                  catalog,
                  snapshots,
                  check,
                  new AbortController().signal
                )
          return { ok: true, value }
        } catch (error) {
          return { ok: false, code: 'capability_denied', error: String(error) }
        }
      }
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await ready
    const command = worker.invokeCommand(
      'read',
      {},
      { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] }
    )
    child.emit('message', {
      type: 'hostCall',
      callId: 10,
      invocationId: 0,
      method,
      params:
        method === 'repositoryReviews.inspect'
          ? { projectKey, repoId: 'service', kind: 'head', branch: 'main' }
          : method === 'executionSnapshots.run'
            ? {
                projectKey,
                workspaceId: 'worktree:tree',
                operationId: 'gate',
                command: 'pnpm test'
              }
            : { projectKey, workspaceId: 'worktree:tree' }
    })
    await reached.promise
    child.emit('message', { type: 'commandResult', callId: 0, ok: true })
    await command
    gate.resolve()
    expect(await response.promise).toMatchObject({ type: 'hostResult', callId: 10, ok: true })
    worker.kill()
  })

  it.each([
    ['paired-device', 'sourceSnapshots.read'],
    ['plugin', 'sourceSnapshots.read'],
    ['paired-device', 'liveResources.open'],
    ['paired-device', 'liveResources.next'],
    ['paired-device', 'fileReferences.inspect'],
    ['paired-device', 'fileReferences.cite'],
    ['paired-device', 'languageNavigation.query'],
    ['plugin', 'languageNavigation.query'],
    ['paired-device', 'reviewNotes.add'],
    ['plugin', 'reviewNotes.status'],
    ['paired-device', 'approvedRequirements.read'],
    ['plugin', 'approvedRequirements.list'],
    ['paired-device', 'approvedRequirements.verdicts'],
    ['paired-device', 'workEvidence.read'],
    ['paired-device', 'workspaceTabs.find']
  ] as const)('lets a %s caller use %s only while its command runs', async (kind, method) => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['read']
    const projectKey = 'project:service'
    const response = Promise.withResolvers<PluginWorkerParentMessage>()
    const reached = Promise.withResolvers<unknown>()
    const gate = Promise.withResolvers<void>()
    const caller = { kind, subject: 'reader', projectKeys: [projectKey] }
    child.send.mockImplementation((message: PluginWorkerParentMessage) => {
      if (message.type === 'hostResult') {
        response.resolve(message)
      }
    })
    const ready = start(child, {
      prepare: {
        activationId,
        commands,
        events: [],
        contracts: {
          sourceSnapshots: 1,
          liveResources: 1,
          fileReferences: 1,
          languageNavigation: 1,
          reviewNotes: 1,
          approvedRequirements: 1,
          workEvidence: 1,
          workspaceTabs: 1
        }
      },
      executeHostCall: async (_method, _params, scope) => {
        scope?.check()
        reached.resolve(scope?.caller)
        await gate.promise
        try {
          scope?.check()
          return { ok: true, value: 'source text' }
        } catch (error) {
          return { ok: false, code: 'capability_denied', error: String(error) }
        }
      }
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await ready
    const command = worker.invokeCommand('read', {}, caller)
    child.emit('message', {
      type: 'hostCall',
      callId: 10,
      invocationId: 0,
      method,
      params: { projectKey }
    })
    expect(await reached.promise).toEqual(caller)
    child.emit('message', { type: 'commandResult', callId: 0, ok: true })
    await command
    gate.resolve()
    expect(await response.promise).toMatchObject({
      callId: 10,
      ok: false,
      error: 'Error: stale_generation'
    })
    worker.kill()
  })

  it.each([
    ['desktop', 'set', ['find', 'open', 'startTerminal']],
    ['desktop', 'look', ['find']],
    ['paired-device', 'set', ['find']],
    ['local-cli', 'set', []],
    ['plugin', 'set', []]
  ] as const)('lets a %s caller of "%s" use the tabs of a workspace for %s', async (...given) => {
    const [kind, command, allowed] = given
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['set', 'look']
    const executeHostCall = vi.fn(async (_method: string) => ({ ok: true as const, value: null }))
    const ready = start(child, {
      prepare: {
        activationId,
        commands,
        events: [],
        contracts: { workspaceTabs: 1 },
        readOnly: ['look']
      },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await ready
    const projectKey = 'project:service'
    const running = worker.invokeCommand(
      command,
      {},
      { kind, subject: 'owner', projectKeys: [projectKey] }
    )
    for (const method of ['find', 'open', 'startTerminal']) {
      child.emit('message', {
        type: 'hostCall',
        callId: 10,
        invocationId: 0,
        method: `workspaceTabs.${method}`,
        params: { projectKey }
      })
    }
    expect(executeHostCall.mock.calls.map(([method]) => method)).toEqual(
      allowed.map((method) => `workspaceTabs.${method}`)
    )
    child.emit('message', { type: 'commandResult', callId: 0, ok: true })
    await running
    worker.kill()
  })

  it('takes a change signal from any running work, whoever started it', async () => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['job', 'provide']
    const events = ['agent.session.completed' as const]
    const executeHostCall = vi.fn(async () => ({ ok: true as const, value: null }))
    const ready = start(child, {
      prepare: { activationId, commands, events, contracts: { liveResources: 1 } },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands, events })
    const worker = await ready
    const running = [
      worker.invokeCommand('job'),
      worker.invokeCommand(
        'provide',
        {},
        { kind: 'plugin', subject: 'lab.board', projectKeys: ['project:service'] }
      )
    ]
    worker.deliverEvent('agent.session.completed', {})
    const params = { projectKey: 'project:other', type: 'build', key: 'bld_1' }
    for (const source of [{ invocationId: 0 }, { invocationId: 1 }, { eventId: 0 }]) {
      const call = { type: 'hostCall', callId: 10, method: 'liveResources.changed', params }
      child.emit('message', { ...call, ...source })
    }
    expect(executeHostCall).toHaveBeenCalledTimes(3)
    for (const callId of [0, 1]) {
      child.emit('message', { type: 'commandResult', callId, ok: true })
    }
    child.emit('message', { type: 'eventAck', eventId: 0 })
    await Promise.all(running)
    worker.kill()
  })
})
