import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { readFileSync } from 'node:fs'
import { WorkstreamLifecycle } from '../../../plugins/workstreams/src/domain/workstream-lifecycle'
import { readWorkstreamProgress } from '../../../plugins/workstreams/src/domain/workstream-progress'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { scopedPanelCaller, scopedToolCaller } from './plugin-command-invocation'
import { workspaceInspectResult } from '../../shared/plugins/workspace-operations'
import { sessionListResult } from '../../shared/plugins/session-operations'
import { repositoryResult } from '../../shared/plugins/repository-reviews'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import type { PluginWorkerParentMessage } from '../../shared/plugins/plugin-host-protocol'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { readScopedExecutionState, type ExecutionSnapshotsPort } from './plugin-execution-snapshots'
import {
  dispatchScopedExecutionLease,
  PluginExecutionLeaseRegistry
} from './plugin-execution-leases'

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
  options: Partial<
    Pick<StartPluginWorkerOptions, 'eventTimeoutMs' | 'prepare' | 'executeHostCall'>
  > = {}
) {
  processMocks.fork.mockReturnValue(child)
  return startPluginWorker({
    pluginId: 'quirky-samples.demo',
    rootDir: '/plugin',
    mainEntry: 'worker.js',
    entryPath: '/host.js',
    grantedCapabilities: [],
    executeHostCall: async () => ({ ok: true, value: null }),
    log: vi.fn(),
    ...options
  })
}

beforeEach(() => {
  processMocks.fork.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('startPluginWorker', () => {
  it('does not inherit Quirky execArgv', async () => {
    const child = new FakeChild()
    const pending = start(child)
    child.emit('message', { type: 'ready', commands: [] })
    await pending

    expect(processMocks.fork).toHaveBeenCalledWith(
      '/host.js',
      [],
      expect.objectContaining({ execArgv: [] })
    )
  })

  it('replays an exit that happened before handle registration', async () => {
    const child = new FakeChild()
    const pending = start(child)
    child.emit('message', { type: 'ready', commands: ['run'] })
    const handle = await pending
    child.emit('exit', 23)
    const onExit = vi.fn()

    handle.onExit(onExit)

    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith(23)
  })

  it('reads a cross-project workstream through the worker transport without authorizing cross-project mutations', async () => {
    const manifest = pluginManifestSchema.parse(
      JSON.parse(
        readFileSync(
          new URL('../../../plugins/workstreams/quirky-plugin.json', import.meta.url),
          'utf8'
        ).replace('__FIRST_V2_HOST__', '2.0.0')
      )
    )
    const projectKey = 'project:service'
    const webProject = 'project:web'
    const worktreeId = 'web::/worktrees/own-name'
    const catalog = {
      approved: [projectKey, webProject],
      projects: [
        { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
        { id: 'web', displayName: 'Web', sourceRepoIds: ['web'] }
      ],
      repos: [{ id: 'web', projectGroupId: null }],
      worktrees: [{ id: worktreeId, repoId: 'web', projectId: 'web' }],
      folders: [],
      groups: [],
      detached: []
    }
    const db = new WorkstreamsDb(':memory:')
    const created = await new WorkstreamLifecycle(db, {}).create({
      operationId: 'create',
      projectKey,
      name: 'Own name',
      launchOrchestrator: false,
      attachedWorkspaces: [
        {
          workspaceId: 'quirky.workstreams:folder:home',
          hostId: 'local',
          label: 'Home',
          isFolder: true
        },
        { workspaceId: worktreeId, repoId: 'web', hostId: 'local', label: 'Web', isFolder: false }
      ]
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const source = {
      manifest,
      pluginKey: 'quirky.workstreams',
      rootDir: '/plugin',
      isDev: false,
      contentHash: null,
      consentFingerprint: '',
      projectScopes: catalog.approved
    }
    const owner = { kind: 'desktop', subject: 'owner' } as const
    const child = new FakeChild()
    const responses = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>()
    let nextCallId = 10
    child.send.mockImplementation((message: PluginWorkerParentMessage) => {
      if (message.type === 'hostResult') {
        const response = responses.get(message.callId)
        responses.delete(message.callId)
        if (message.ok) {
          response?.resolve(message.value)
        } else {
          response?.reject(new Error(message.error))
        }
      }
    })
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async (method, params) => {
      const key =
        params && typeof params === 'object' && 'projectKey' in params ? params.projectKey : null
      if (method === 'workspaces.inspect') {
        return {
          ok: true,
          value: {
            exists: true,
            reachable: true,
            kind: key === webProject ? 'git' : 'folder',
            branch: key === webProject ? 'ws/own-name' : null,
            headOid: key === webProject ? 'a'.repeat(40) : null,
            dirty: false,
            dirtyPaths: [],
            unpushedCommits: 0,
            merged: false,
            activeSessions: 0
          }
        }
      }
      if (method === 'sessions.list') {
        return {
          ok: true,
          value: {
            sessions:
              key === webProject
                ? [
                    {
                      sessionId: 'web-worker',
                      workspaceId: worktreeId,
                      workspaceName: 'Web',
                      agent: 'claude',
                      title: 'Own name web',
                      state: 'active',
                      unavailable: null
                    }
                  ]
                : []
          }
        }
      }
      return {
        ok: true,
        value: {
          state: 'open',
          identity: { provider: 'github', repo: 'owner/web', number: 19 },
          headSha: 'a'.repeat(40)
        }
      }
    })
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['panel.read', 'tools.dispatch']
    const ready = start(child, {
      prepare: {
        activationId,
        commands,
        events: [],
        contracts: Object.fromEntries(Object.entries(manifest.requires ?? {}))
      },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await ready
    const request = (invocationId: number, method: string, params: unknown) => {
      const response = Promise.withResolvers<unknown>()
      const callId = nextCallId++
      responses.set(callId, response)
      child.emit('message', { type: 'hostCall', invocationId, callId, method, params })
      return response.promise
    }
    try {
      const reading = worker.invokeCommand(
        'panel.read',
        { projectKey },
        scopedPanelCaller(source, 'panel.read', { projectKey }, owner)
      )
      const progress = await readWorkstreamProgress(
        {
          projects: { catalog: async () => catalog },
          workspaces: {
            inspect: async (params) =>
              workspaceInspectResult.parse(await request(0, 'workspaces.inspect', params))
          },
          sessions: {
            inspect: async () => {
              throw new Error('No recorded sessions')
            },
            list: async (params) =>
              sessionListResult.parse(await request(0, 'sessions.list', params))
          },
          repositoryReviews: {
            inspect: async (params) =>
              repositoryResult.parse(await request(0, 'repositoryReviews.inspect', params))
          }
        },
        created.workstream
      )
      expect(progress.members).toMatchObject([
        { workspace: 'folder', review: { state: 'not-applicable' } },
        {
          workspace: 'git',
          branch: 'ws/own-name',
          review: { state: 'open', identity: { repo: 'owner/web', number: 19 } }
        }
      ])
      expect(progress.sessions).toContainEqual(
        expect.objectContaining({ sessionId: 'web-worker', state: 'active' })
      )
      child.emit('message', { type: 'commandResult', callId: 0, ok: true, value: progress })
      await reading
      const toolArgs = {
        method: 'call',
        projectKey,
        name: 'workstreams_show',
        input: { id: created.workstream.id }
      }
      const tool = worker.invokeCommand(
        'tools.dispatch',
        toolArgs,
        scopedToolCaller(source, 'tools.dispatch', toolArgs, { kind: 'avatar', subject: 'avatar' })
      )
      await expect(request(1, 'sessions.list', { projectKey: webProject })).resolves.toMatchObject({
        sessions: [{ sessionId: 'web-worker' }]
      })
      const reads = executeHostCall.mock.calls.length
      for (const method of [
        'sessions.launch',
        'sessions.send',
        'sessions.stop',
        'workspaces.writeFile',
        'workspaces.createWorktree',
        'requests.send'
      ]) {
        await expect(request(1, method, { projectKey: webProject })).rejects.toThrow(
          'no active command'
        )
      }
      await expect(
        request(1, 'sessions.list', { projectKey: 'project:ungranted' })
      ).rejects.toThrow('no active command')
      expect(executeHostCall).toHaveBeenCalledTimes(reads)
      child.emit('message', { type: 'commandResult', callId: 1, ok: true, value: {} })
      await tool
    } finally {
      db.close()
      worker.kill()
    }
  })

  it('keeps a dependency grant private to one live provider invocation', async () => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['record', 'inspect']
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
    const pending = start(child, {
      prepare: {
        activationId,
        commands,
        events: [],
        contracts: { requests: 1 },
        readOnly: ['inspect']
      },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await pending
    const projectKey = 'folder:notes'
    const caller = { kind: 'plugin' as const, subject: 'lab.notes', projectKeys: [projectKey] }
    const guard = vi.fn()
    const granted = worker.invokeCommand('record', {}, caller, guard)
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'invokeCommand',
      callId: 0,
      commandId: 'record',
      args: {},
      invocation: caller
    })
    const plain = worker.invokeCommand('record', {}, caller)
    const readOnly = worker.invokeCommand('inspect', {}, caller, guard)
    const send = (invocationId: number, method = 'requests.send', project = projectKey) =>
      child.emit('message', {
        type: 'hostCall',
        callId: 10,
        invocationId,
        method,
        params: { projectKey: project, dependency: true }
      })
    send(0, 'requests.send', 'folder:other')
    send(0, 'repositoryReviews.inspect')
    send(1)
    send(2)
    expect(executeHostCall).not.toHaveBeenCalled()
    send(0)
    expect(executeHostCall).toHaveBeenCalledOnce()
    const scope = executeHostCall.mock.calls[0]![2]!
    expect(scope.dependency).toBe(guard)
    expect(scope.check).not.toThrow()
    for (const callId of [0, 1, 2]) {
      child.emit('message', { type: 'commandResult', callId, ok: true, value: {} })
    }
    await Promise.all([granted, plain, readOnly])
    expect(scope.check).toThrow('stale_generation')
    send(0)
    expect(executeHostCall).toHaveBeenCalledOnce()
  })

  it('keeps admitted launch authorization while refusing new calls after its invocation returns', async () => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['scope.startWorker']
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
    const pending = start(child, {
      prepare: { activationId, commands, events: [], contracts: { sessions: 1 } },
      executeHostCall
    })
    child.emit('message', { type: 'ready', activationId, commands })
    const worker = await pending
    const caller = {
      kind: 'plugin' as const,
      subject: 'quirky.pipelines',
      projectKeys: ['project:service']
    }
    const authorizeSessionLaunch = vi.fn(async (params: SessionLaunchParams) => params)
    const check = vi.fn()
    const command = worker.invokeCommand('scope.startWorker', {}, caller, undefined, {
      check,
      authorizeSessionLaunch
    })
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'invokeCommand',
      callId: 0,
      commandId: 'scope.startWorker',
      args: {},
      invocation: caller
    })
    child.emit('message', {
      type: 'hostCall',
      callId: 10,
      invocationId: 0,
      method: 'sessions.launch',
      params: { projectKey: 'project:service', workspaceId: 'worktree:web' }
    })
    expect(executeHostCall).toHaveBeenCalledOnce()
    const scope = executeHostCall.mock.calls[0]![2]!
    expect(scope.authorizeSessionLaunch).toBe(authorizeSessionLaunch)
    scope.check()
    expect(check).toHaveBeenCalledOnce()
    child.emit('message', { type: 'commandResult', callId: 0, ok: true, value: {} })
    await command
    expect(scope.check).not.toThrow()
    child.emit('message', {
      type: 'hostCall',
      callId: 11,
      invocationId: 0,
      method: 'sessions.launch',
      params: { projectKey: 'project:service', workspaceId: 'worktree:web' }
    })
    expect(executeHostCall).toHaveBeenCalledOnce()
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'hostResult',
      callId: 11,
      ok: false,
      errorCode: 'stale_generation',
      error: 'no active command'
    })
    check.mockImplementation(() => {
      throw new Error('scope_denied')
    })
    expect(scope.check).toThrow('scope_denied')
  })

  it.each([
    'approved',
    'no capability',
    'other workspace',
    'other project',
    'cross-project member with owner key',
    'cross-project member with member key',
    'cross-project member with run scope'
  ] as const)(
    'reads initial Pipeline state through a provider invocation with %s access',
    async (access) => {
      const child = new FakeChild()
      const response = Promise.withResolvers<PluginWorkerParentMessage>()
      child.send.mockImplementation((message: PluginWorkerParentMessage) => {
        if (message.type === 'hostResult' && message.callId === 10) {
          response.resolve(message)
        }
      })
      const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
      const commands = ['provide.runs.start']
      const projectKey = 'project:digest'
      const worktreeId = 'repo-id::/Users/owner/Quirky/workspaces/digest/main'
      const workspaceId = `worktree:${worktreeId}`
      const provider: ValidDiscoveredPlugin = {
        pluginKey: 'quirky.pipelines',
        rootDir: '/plugin',
        isDev: false,
        contentHash: null,
        consentFingerprint: 'pipelines',
        generation: activationId,
        projectScopes: [projectKey, 'project:web'],
        manifest: pluginManifestSchema.parse({
          manifestVersion: 1,
          pluginApi: 2,
          publisher: 'quirky',
          id: 'pipelines',
          name: 'Pipelines',
          version: '1.0.0',
          engines: { quirky: '>=1.0.0' },
          main: 'worker.mjs',
          requires: {
            commands: 1,
            invocation: 1,
            projects: 1,
            requests: 1,
            ...(access === 'no capability' ? {} : { executionSnapshots: 1 })
          },
          capabilities: [
            { kind: 'projects:read' },
            { kind: 'requests:verify' },
            ...(access === 'no capability' ? [] : [{ kind: 'executionSnapshots:run' }])
          ],
          contributes: {
            provides: [
              { name: 'runs.start', version: 1, handler: commands[0], consumers: ['quirky.issues'] }
            ]
          }
        })
      }
      const readState = vi.fn<ExecutionSnapshotsPort['readState']>(async () => ({
        state: 'git',
        headOid: 'a'.repeat(40),
        dirty: false,
        dirtyPaths: [],
        branch: 'main',
        activeSessions: 0
      }))
      const authorizeWorkstreamRead = vi.fn(async () => ({
        projectKey: 'project:web',
        workspaceId: 'worktree:web-tree',
        hostId: 'peer-web'
      }))
      const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async (method, params, scope) => {
        if (method !== 'executionSnapshots.readState') {
          throw new Error(`Unexpected method: ${method}`)
        }
        try {
          const value = await readScopedExecutionState(
            provider,
            params,
            async () => ({
              projects: [
                { id: 'digest', displayName: 'Digest', sourceRepoIds: ['repo-id'] },
                { id: 'web', displayName: 'Web', sourceRepoIds: ['web-repo'] }
              ],
              repos: [
                { id: 'repo-id', projectGroupId: null },
                { id: 'web-repo', projectGroupId: null }
              ],
              groups: [],
              folders: [],
              worktrees: [
                { id: worktreeId, repoId: 'repo-id', projectId: 'digest' },
                { id: 'web-tree', repoId: 'web-repo', projectId: 'web' }
              ]
            }),
            { readState, run: vi.fn() },
            () => scope?.check(),
            authorizeWorkstreamRead
          )
          return { ok: true, value }
        } catch (error) {
          return { ok: false, code: 'capability_denied', error: String(error) }
        }
      })
      const pending = start(child, {
        prepare: { activationId, commands, events: [], contracts: { executionSnapshots: 1 } },
        executeHostCall
      })
      child.emit('message', { type: 'ready', activationId, commands })
      const worker = await pending
      const invocation = worker.invokeCommand(
        'provide.runs.start',
        {},
        {
          kind: 'plugin',
          subject: 'quirky.issues',
          authority: 'a'.repeat(64),
          projectKeys: [projectKey]
        }
      )
      const query = {
        projectKey:
          access === 'other project'
            ? 'project:other'
            : access === 'cross-project member with member key'
              ? 'project:web'
              : projectKey,
        workspaceId: access.startsWith('cross-project')
          ? 'worktree:web-tree'
          : access === 'other workspace'
            ? 'worktree:unapproved'
            : workspaceId,
        ...(access === 'cross-project member with run scope'
          ? {
              scope: {
                scopeId: 'ws-digest',
                leaseId: 'lease-digest',
                token: 'token-digest',
                runId: 'run-digest'
              }
            }
          : {})
      }
      child.emit('message', {
        type: 'hostCall',
        callId: 10,
        invocationId: 0,
        method: 'executionSnapshots.readState',
        params: query
      })
      expect(await response.promise).toMatchObject({
        type: 'hostResult',
        callId: 10,
        ok: access === 'approved' || access === 'cross-project member with run scope'
      })
      if (access === 'cross-project member with run scope') {
        expect(authorizeWorkstreamRead).toHaveBeenCalledWith(query)
        expect(readState).toHaveBeenCalledWith({
          projectKey: 'project:web',
          workspaceId: 'worktree:web-tree',
          hostId: 'peer-web'
        })
        expect(executeHostCall.mock.calls[0]![2]!.check).not.toThrow()
      } else if (access === 'approved') {
        expect(readState).toHaveBeenCalledWith(query)
        expect(child.send).toHaveBeenLastCalledWith({
          type: 'hostResult',
          callId: 10,
          ok: true,
          value: expect.objectContaining({ state: 'git', branch: 'main' })
        })
      } else {
        expect(readState).not.toHaveBeenCalled()
      }
      if (access === 'cross-project member with owner key') {
        expect(executeHostCall).toHaveBeenCalledOnce()
        expect(await response.promise).toMatchObject({
          error: expect.stringContaining('scope_denied')
        })
      }
      if (access === 'cross-project member with member key') {
        expect(executeHostCall).not.toHaveBeenCalled()
        expect(await response.promise).toMatchObject({ error: 'no active command' })
      }
      child.emit('message', { type: 'commandResult', callId: 0, ok: true })
      await invocation
      if (access === 'cross-project member with run scope') {
        expect(executeHostCall.mock.calls[0]![2]!.check).not.toThrow()
      }
      child.emit('message', {
        type: 'hostCall',
        callId: 11,
        invocationId: 0,
        method: 'executionSnapshots.readState',
        params: { projectKey, workspaceId }
      })
      expect(child.send).toHaveBeenLastCalledWith({
        type: 'hostResult',
        callId: 11,
        ok: false,
        errorCode: 'stale_generation',
        error: 'no active command'
      })
    }
  )

  it.each([
    { projectKey: 'project:notes', grant: 'approved' },
    { projectKey: 'folder:notes', grant: 'approved' },
    { projectKey: 'project:notes', grant: 'no capability' },
    { projectKey: 'project:notes', grant: 'no project' }
  ])(
    'acquires a provider lease for $projectKey with $grant grants',
    async ({ projectKey, grant }) => {
      const child = new FakeChild()
      const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
      const commands = ['provide.scope.acquire']
      const leases = new PluginExecutionLeaseRegistry()
      const provider: ValidDiscoveredPlugin = {
        pluginKey: 'quirky.workstreams',
        rootDir: '/plugin',
        isDev: false,
        contentHash: null,
        consentFingerprint: 'workstreams',
        generation: activationId,
        projectScopes: grant === 'no project' ? [] : [projectKey],
        manifest: pluginManifestSchema.parse({
          manifestVersion: 1,
          pluginApi: 2,
          publisher: 'quirky',
          id: 'workstreams',
          name: 'Workstreams',
          version: '1.0.0',
          engines: { quirky: '>=1.0.0' },
          main: 'worker.mjs',
          requires: {
            commands: 1,
            invocation: 1,
            projects: 1,
            requests: 1,
            ...(grant === 'no capability' ? {} : { executionLeases: 1 })
          },
          capabilities: [
            { kind: 'projects:read' },
            ...(grant === 'no capability' ? [] : [{ kind: 'executionLeases:own' }])
          ],
          contributes: {
            provides: [
              {
                name: 'scope.acquire',
                version: 1,
                handler: commands[0],
                consumers: ['quirky.pipelines']
              }
            ]
          }
        })
      }
      const pending = start(child, {
        prepare: { activationId, commands, events: [], contracts: { executionLeases: 1 } },
        executeHostCall: async (method, params) => {
          if (method !== 'executionLeases.acquire') {
            throw new Error(`unexpected method: ${method}`)
          }
          try {
            return {
              ok: true,
              value: dispatchScopedExecutionLease(provider, method, params, leases)
            }
          } catch (error) {
            return { ok: false, code: 'capability_denied', error: String(error) }
          }
        }
      })
      child.emit('message', { type: 'ready', activationId, commands })
      const worker = await pending
      const invocation = worker.invokeCommand(
        'provide.scope.acquire',
        {},
        {
          kind: 'plugin',
          subject: 'quirky.pipelines',
          authority: 'a'.repeat(64),
          projectKeys: [projectKey]
        }
      )
      child.emit('message', {
        type: 'hostCall',
        callId: 10,
        invocationId: 0,
        method: 'executionLeases.acquire',
        params: {
          projectKey,
          operationId: 'host-lease:apply-feature',
          leaseId: 'pipeline-lease',
          allowedWorkspaceIds: ['workspace-1'],
          maxConcurrentWorkers: 2,
          ttlMs: 60_000,
          allowExpansion: true
        }
      })
      await Promise.resolve()
      if (grant === 'approved') {
        expect(child.send).toHaveBeenLastCalledWith({
          type: 'hostResult',
          callId: 10,
          ok: true,
          value: expect.objectContaining({ status: 'acquired' })
        })
        expect(
          leases.authorizeWorkerStart(
            provider.pluginKey,
            activationId,
            projectKey,
            'pipeline-lease',
            'workspace-1'
          )
        ).toEqual({ ok: true })
      } else {
        expect(child.send).toHaveBeenLastCalledWith({
          type: 'hostResult',
          callId: 10,
          ok: false,
          errorCode: 'capability_denied',
          error: 'Error: scope_denied'
        })
        expect(
          leases.status(provider.pluginKey, { projectKey, leaseId: 'pipeline-lease' })
        ).toEqual({ lease: null })
      }
      child.emit('message', { type: 'commandResult', callId: 0, ok: true })
      await invocation
    }
  )

  it('refuses a job wait or signal for a project outside the caller', async () => {
    const child = new FakeChild()
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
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
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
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

  it('rejects provider host calls outside a live, writable, same-project command', async () => {
    const child = new FakeChild()
    const activationId = '8af5c05e-8750-4314-bfc0-9269cd1e4542'
    const commands = ['provide.scope.acquire', 'inspect', 'workflow']
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
    const pending = start(child, {
      prepare: {
        activationId,
        commands,
        events: ['agent.session.completed'],
        contracts: { executionLeases: 1 },
        readOnly: ['inspect'],
        workflows: ['workflow']
      },
      executeHostCall
    })
    child.emit('message', {
      type: 'ready',
      activationId,
      commands,
      events: ['agent.session.completed']
    })
    const worker = await pending
    const caller = {
      kind: 'plugin' as const,
      subject: 'quirky.pipelines',
      projectKeys: ['project:notes']
    }
    const invocations = [
      worker.invokeCommand('provide.scope.acquire', {}, caller),
      worker.invokeCommand('inspect', {}, caller),
      worker.invokeCommand('workflow', {}, caller),
      worker.invokeCommand('provide.scope.acquire')
    ]
    worker.deliverEvent('agent.session.completed', {})
    const attempts = [
      { invocationId: 0, params: { projectKey: 'folder:other' } },
      { invocationId: 0, params: {} },
      { invocationId: 1 },
      { invocationId: 2 },
      { invocationId: 3 },
      { invocationId: 4 },
      { eventId: 0 },
      {},
      { invocationId: 0, method: 'requests.send' },
      { invocationId: 0, method: 'executionLeases.unknown' },
      { invocationId: 0, method: 'executionSnapshots.run' },
      { invocationId: 2, method: 'executionSnapshots.readState' },
      { eventId: 0, method: 'executionSnapshots.readState' },
      {
        invocationId: 0,
        method: 'executionSnapshots.readState',
        params: { projectKey: 'folder:other' }
      }
    ]
    for (const attempt of attempts) {
      child.emit('message', {
        type: 'hostCall',
        callId: 10,
        method: 'executionLeases.acquire',
        params: { projectKey: 'project:notes' },
        ...attempt
      })
      expect(child.send).toHaveBeenLastCalledWith({
        type: 'hostResult',
        callId: 10,
        ok: false,
        errorCode: 'stale_generation',
        error: 'no active command'
      })
    }
    for (const callId of [0, 1, 2, 3]) {
      child.emit('message', { type: 'commandResult', callId, ok: true })
    }
    await Promise.all(invocations)
    child.emit('message', { type: 'eventAck', eventId: 0 })
    child.emit('message', {
      type: 'hostCall',
      callId: 10,
      invocationId: 0,
      method: 'executionLeases.acquire',
      params: { projectKey: 'project:notes' }
    })
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'hostResult',
      callId: 10,
      ok: false,
      errorCode: 'stale_generation',
      error: 'no active command'
    })
    expect(executeHostCall).not.toHaveBeenCalled()
  })

  it('kills a live worker and revokes admitted calls when its IPC channel disconnects', async () => {
    const child = new FakeChild()
    const executeHostCall = vi.fn<PluginWorkerHostCallExecutor>(async () => ({
      ok: true,
      value: null
    }))
    const pending = start(child, { executeHostCall })
    child.emit('message', { type: 'ready', commands: ['run'] })
    const handle = await pending
    const command = handle.invokeCommand('run')
    child.emit('message', {
      type: 'hostCall',
      callId: 10,
      invocationId: 0,
      method: 'sessions.launch',
      params: {}
    })
    const scope = executeHostCall.mock.calls[0]![2]!
    expect(scope.check).not.toThrow()
    child.connected = false

    child.emit('disconnect')

    await expect(command).rejects.toThrow('disconnected')
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(scope.check).toThrow('stale_generation')
  })

  it('counts delivered events as in flight until their acknowledgement', async () => {
    const child = new FakeChild()
    const pending = start(child)
    child.emit('message', { type: 'ready', commands: [] })
    const handle = await pending

    const ack = vi.fn()
    handle.deliverEvent(
      'worktree.created',
      {
        worktreeId: 'worktree-1',
        path: '/repo',
        branch: 'feature'
      },
      ack
    )

    expect(handle.inFlightCount()).toBe(1)
    child.emit('message', { type: 'eventAck', eventId: 0 })
    expect(ack).toHaveBeenCalledWith(true)
    handle.deliverEvent('worktree.created', {}, ack)
    child.emit('message', { type: 'eventAck', eventId: 1, failed: true })
    expect(ack).toHaveBeenLastCalledWith(false)
    expect(handle.inFlightCount()).toBe(0)
  })

  it('kills a worker whose event handler never acknowledges completion', async () => {
    vi.useFakeTimers()
    const child = new FakeChild()
    const pending = start(child, { eventTimeoutMs: 25 })
    child.emit('message', { type: 'ready', commands: [] })
    const handle = await pending

    const ack = vi.fn()
    handle.deliverEvent(
      'worktree.created',
      {
        worktreeId: 'worktree-1',
        path: '/repo',
        branch: 'feature'
      },
      ack
    )
    await vi.advanceTimersByTimeAsync(25)
    expect(ack).toHaveBeenCalledWith(false)

    expect(handle.inFlightCount()).toBe(0)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('kills a worker that exceeds the pending event cap', async () => {
    const child = new FakeChild()
    const pending = start(child)
    child.emit('message', { type: 'ready', commands: [] })
    const handle = await pending

    for (let index = 0; index < 65; index += 1) {
      handle.deliverEvent('agent.status.changed', {
        worktreeId: null,
        paneKey: `pane-${index}`,
        state: 'working',
        receivedAt: Date.now()
      })
    }

    expect(handle.inFlightCount()).toBe(64)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

describe('plugin command time limit', () => {
  async function invoke(method: string, calls: number) {
    vi.useFakeTimers()
    const child = new FakeChild()
    const hostCalls: (() => void)[] = []
    const pending = start(child, {
      executeHostCall: () =>
        new Promise((resolve) => hostCalls.push(() => resolve({ ok: true, value: null })))
    })
    child.emit('message', { type: 'ready', commands: ['gate'] })
    const handle = await pending
    const failure = vi.fn()
    const value = vi.fn()
    void handle.invokeCommand('gate').then(value, failure)
    await vi.advanceTimersByTimeAsync(20_000)
    for (let callId = 0; callId < calls; callId++) {
      child.emit('message', { type: 'hostCall', callId, method, params: {}, invocationId: 0 })
    }
    return { child, hostCalls, failure, value }
  }

  it('stands still until every overlapping snapshot call returns, then still stops a hung plugin', async () => {
    const { hostCalls, failure } = await invoke('executionSnapshots.run', 2)

    await vi.advanceTimersByTimeAsync(600_000)
    hostCalls[0]!()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(failure).not.toHaveBeenCalled()

    hostCalls[1]!()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('timed out after 30000ms') })
    )
  })

  it('keeps running during any other host call', async () => {
    const { failure } = await invoke('storage.get', 1)

    await vi.advanceTimersByTimeAsync(10_000)

    expect(failure).toHaveBeenCalled()
  })

  it('stays stopped when the command ends before its snapshot call does', async () => {
    const { child, hostCalls, value } = await invoke('executionSnapshots.readState', 1)

    child.emit('message', { type: 'commandResult', callId: 0, ok: true, value: 'done' })
    hostCalls[0]!()
    await vi.advanceTimersByTimeAsync(0)

    expect(value).toHaveBeenCalledWith('done')
    expect(vi.getTimerCount()).toBe(0)
  })
})
