import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import {
  createFakeScopePort,
  createRequestScopePort
} from '../../plugins/pipelines/src/engine/scope-port'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamsScopeProvider } from '../../plugins/workstreams/src/providers/scope-provider'
import { sessionLaunchResult } from '../../src/shared/plugins/session-operations'
import {
  executionLeaseAcquireResult,
  executionLeaseReleaseResult,
  executionLeaseStatusResult,
  executionLeaseUpdateResult
} from '../../src/shared/plugins/execution-leases'
import { responseSchema } from '../../src/shared/plugins/plugin-workflows'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import {
  executionSnapshotStateResult,
  executionSnapshotRunResult
} from '../../src/shared/plugins/execution-snapshots'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { PluginExecutionLeaseRegistry } from '../../src/main/plugins/plugin-execution-leases'
import type { PluginWorkerHandle } from '../../src/main/plugins/plugin-host-process'
import type { ProjectIdentities } from '../../src/main/plugins/plugin-project-scopes'
import { PluginWorkflows } from '../../src/main/plugins/plugin-workflows'

const owner = 'project:service'
const directories: string[] = []
const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  for (const dir of directories.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function plugin(id: string): ValidDiscoveredPlugin {
  const consumer = id === 'pipelines'
  const routes = [
    'scope.get',
    'scope.acquire',
    'scope.release',
    'scope.startWorker',
    'scope.report',
    'scope.requestDecision',
    'scope.changes'
  ]
  return {
    pluginKey: `quirky.${id}`,
    projectId: owner,
    projectScopes: [owner, 'project:web', 'folder:home'],
    rootDir: `/${id}`,
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'generation-1',
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'quirky',
      id,
      name: id,
      version: '1.0.0',
      main: 'worker.mjs',
      engines: { quirky: '>=2.0.0' },
      requires: {
        commands: 1,
        projects: 1,
        invocation: 1,
        requests: 1,
        ...(consumer
          ? { executionSnapshots: 1, repositoryReviews: 1, pullRequests: 1 }
          : { sessions: 1, executionLeases: 1 })
      },
      capabilities: [
        { kind: 'projects:read' },
        { kind: 'requests:send' },
        ...(consumer
          ? [{ kind: 'executionSnapshots:run' }, { kind: 'pullRequests:read' }]
          : [{ kind: 'sessions:manage' }, { kind: 'executionLeases:own' }])
      ],
      contributes: consumer
        ? {
            requests: routes.map((name) => ({ pluginKey: 'quirky.workstreams', name, version: 1 }))
          }
        : {
            provides: routes.map((name) => ({
              name,
              version: 1,
              handler: name,
              consumers: ['quirky.pipelines']
            }))
          }
    })
  }
}

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-workstream-reads-'))
  directories.push(directory)
  const consumer = plugin('pipelines')
  const provider = plugin('workstreams')
  const leases = new PluginExecutionLeaseRegistry()
  const catalog: ProjectIdentities = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['service-repo'] },
      { id: 'web', displayName: 'Web', sourceRepoIds: ['web-repo'] }
    ],
    repos: [
      { id: 'service-repo', projectGroupId: null },
      { id: 'web-repo', projectGroupId: null }
    ],
    groups: [],
    folders: [{ id: 'home', name: 'Home', projectGroupId: null }],
    worktrees: [
      { id: 'service-tree', repoId: 'service-repo', projectId: 'service' },
      { id: 'web-tree', repoId: 'web-repo', projectId: 'web' },
      { id: 'unrelated-tree', repoId: 'web-repo', projectId: 'web' }
    ]
  }
  const snapshot = {
    scopeId: 'ws-digest',
    projectKey: owner,
    active: true,
    lifecycleEpoch: 1,
    membershipRevision: 1,
    members: [
      { memberKey: 'home', workspaceId: 'folder:home', hostId: 'local', kind: 'folder' },
      { memberKey: 'service', workspaceId: 'worktree:service-tree', hostId: 'local', kind: 'git' },
      { memberKey: 'web', workspaceId: 'worktree:web-tree', hostId: 'peer-web', kind: 'git' }
    ]
  }
  let leaseNumber = 0
  let leaseId = 'unacquired-lease'
  const acquire = () => ({
    pluginKey: provider.pluginKey,
    projectKey: owner,
    name: 'scope.acquire',
    version: 1,
    input: { mode: 'attach', scopeId: snapshot.scopeId, operationId: `attempt-${leaseNumber + 1}` }
  })
  const release = () => ({
    pluginKey: provider.pluginKey,
    projectKey: owner,
    name: 'scope.release',
    version: 1,
    input: { leaseId, scopeId: snapshot.scopeId, token: `token-${leaseNumber}` }
  })
  const launch = vi.fn(async () => ({
    status: 'started' as const,
    sessionId: 'stage-worker',
    surface: 'chat' as const,
    agent: 'codex',
    model: null,
    startedAt: new Date().toISOString()
  }))
  const stop = vi.fn(async () => ({ status: 'stopped' as const }))
  const workerTarget = { workspaceId: 'worktree:web-tree' }
  const invokeCommand = vi.fn<PluginWorkerHandle['invokeCommand']>(
    async (name, input, caller, _dependency, hostScope) => {
      expect(caller?.projectKeys).toEqual([owner])
      if (name === 'scope.acquire') {
        leaseNumber++
        leaseId = `lease-${leaseNumber}`
        const acquired = leases.acquire(provider.pluginKey, provider.generation!, {
          projectKey: owner,
          operationId: `attempt-${leaseNumber}`,
          leaseId,
          allowedWorkspaceIds: snapshot.members.map((m) => m.workspaceId),
          maxConcurrentWorkers: 2,
          ttlMs: 60_000,
          allowExpansion: false
        })
        expect(acquired.status).toBe('acquired')
        return {
          status: 'acquired',
          lease: {
            leaseId,
            scopeId: snapshot.scopeId,
            token: `token-${leaseNumber}`,
            lifecycleEpoch: snapshot.lifecycleEpoch,
            membershipRevision: snapshot.membershipRevision,
            restricted: false,
            expiresAt: Date.now() + 60_000
          },
          snapshot: structuredClone(snapshot)
        }
      }
      if (name === 'scope.startWorker') {
        const req = z
          .object({ operationId: z.string(), leaseId: z.string(), hostId: z.string() })
          .parse(input)
        return workflows.bind(provider, hostScope)('sessions.launch', {
          projectKey: owner,
          workspaceId: workerTarget.workspaceId,
          operationId: `scope-worker:${req.operationId}`,
          leaseId: req.leaseId,
          hostId: req.hostId,
          agent: 'codex',
          prompt: 'Implement this stage'
        })
      }
      if (name === 'scope.release') {
        leases.release(provider.pluginKey, { projectKey: owner, leaseId })
        return { status: 'released' }
      }
      return { found: true, snapshot: structuredClone(snapshot) }
    }
  )
  const ensure = vi.fn(async (): Promise<PluginWorkerHandle> => ({
    commands: [],
    invokeCommand,
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  }))
  const readState = vi.fn(async () => ({
    state: 'git' as const,
    headOid: 'a'.repeat(40),
    dirty: false,
    dirtyPaths: [],
    branch: 'feature',
    activeSessions: 0
  }))
  const runSnapshot = vi.fn(async () => ({
    status: 'completed' as const,
    exitCode: 0,
    timedOut: false,
    stdout: 'passed',
    stderr: '',
    headBefore: 'a'.repeat(40),
    headAfter: 'a'.repeat(40),
    sourceChanged: false,
    durationMs: 10
  }))
  const inspectRepository = vi.fn(async () => ({
    state: 'draft' as const,
    identity: { provider: 'github' as const, repo: 'owner/web', number: 1 },
    headSha: 'a'.repeat(40)
  }))
  const workflows = new PluginWorkflows(
    directory,
    undefined,
    async () => null,
    () => true,
    async () => {},
    async () => catalog,
    ensure,
    undefined,
    inspectRepository,
    undefined,
    undefined,
    { readState, run: runSnapshot },
    undefined,
    {
      executionLeases: leases,
      sessions: {
        launch,
        stop,
        inspect: vi.fn(),
        setTitle: vi.fn(),
        agents: vi.fn(),
        list: vi.fn(),
        send: vi.fn()
      }
    }
  )
  workflows.reconcile([consumer, provider])
  cleanups.push(() => workflows.close())
  let liveInvocation = true
  const call = workflows.bind(consumer, {
    dependency: (target) => {
      if (
        target.pluginKey !== provider.pluginKey ||
        target.projectKey !== owner ||
        !['scope.acquire', 'scope.release', 'scope.startWorker'].includes(target.name)
      ) {
        throw new Error('scope_denied')
      }
    },
    check: () => {
      if (!liveInvocation) {
        throw new Error('stale_generation')
      }
    }
  })
  const query = () => ({
    projectKey: owner,
    workspaceId: 'worktree:web-tree',
    hostId: 'peer-web',
    scope: {
      scopeId: snapshot.scopeId,
      leaseId,
      token: `token-${leaseNumber}`,
      runId: 'run-digest'
    }
  })
  const read = (input: unknown = query()) => call('executionSnapshots.readState', input)
  const run = (input: unknown = { ...query(), operationId: 'gate-tests', command: 'pnpm test' }) =>
    call('executionSnapshots.run', input)
  const startWorker = () =>
    call('requests.send', {
      pluginKey: provider.pluginKey,
      projectKey: owner,
      version: 1,
      name: 'scope.startWorker',
      input: {
        operationId: 'stage-launch',
        scopeId: snapshot.scopeId,
        leaseId,
        token: `token-${leaseNumber}`,
        memberKey: 'web',
        hostId: 'peer-web',
        expectedEpoch: snapshot.lifecycleEpoch,
        expectedMembershipRevision: snapshot.membershipRevision
      }
    })
  return {
    run,
    runSnapshot,
    launch,
    stop,
    startWorker,
    workerTarget,
    inspectRepository,
    consumer,
    provider,
    leases,
    catalog,
    snapshot,
    readState,
    workflows,
    call,
    acquire,
    release,
    query,
    read,
    invokeCommand,
    expireInvocation: () => {
      liveInvocation = false
    }
  }
}

describe('host-confirmed workstream reads', () => {
  it('keeps ordinary reads fenced and resolves only the run member to its actual project and host', async () => {
    const f = await setup()
    await expect(f.read({ projectKey: owner, workspaceId: 'worktree:web-tree' })).rejects.toThrow(
      'scope_denied'
    )
    await expect(f.read()).rejects.toThrow('scope_denied')
    await f.call('requests.send', f.acquire())
    await expect(
      f.call('requests.send', {
        pluginKey: f.provider.pluginKey,
        projectKey: owner,
        name: 'scope.get',
        version: 1,
        input: { scopeId: f.snapshot.scopeId }
      })
    ).rejects.toThrow('scope_denied')
    await expect(f.read()).resolves.toMatchObject({ state: 'git' })
    expect(f.readState).toHaveBeenCalledExactlyOnceWith({
      projectKey: 'project:web',
      workspaceId: 'worktree:web-tree',
      hostId: 'peer-web'
    })
    expect(f.invokeCommand.mock.calls.filter(([name]) => name === 'scope.get')).toHaveLength(2)
    await f.read({ ...f.query(), workspaceId: 'folder:home', hostId: 'local' })
    expect(f.readState).toHaveBeenLastCalledWith({
      projectKey: 'folder:home',
      workspaceId: 'folder:home',
      hostId: 'local'
    })
    await f.read({ ...f.query(), workspaceId: 'worktree:service-tree', hostId: 'local' })
    expect(f.readState).toHaveBeenLastCalledWith({
      projectKey: owner,
      workspaceId: 'worktree:service-tree',
      hostId: 'local'
    })
  })

  it.each([
    'workspace',
    'host',
    'scope',
    'lease',
    'token',
    'run',
    'grant',
    'consumer',
    'provider',
    'membership',
    'epoch',
    'inactive',
    'host-lease'
  ])('refuses a forged or stale %s before reading', async (change) => {
    const f = await setup()
    await f.call('requests.send', f.acquire())
    await f.read()
    f.readState.mockClear()
    const query = f.query()
    if (change === 'workspace') {
      query.workspaceId = 'worktree:unrelated-tree'
    }
    if (change === 'host') {
      query.hostId = 'other-host'
    }
    if (change === 'scope') {
      query.scope.scopeId = 'other-scope'
    }
    if (change === 'lease') {
      query.scope.leaseId = 'other-lease'
    }
    if (change === 'token') {
      query.scope.token = 'wrong-token'
    }
    if (change === 'run') {
      query.scope.runId = 'other-run'
    }
    if (change === 'grant') {
      f.consumer.projectScopes = [owner]
    }
    if (change === 'consumer') {
      f.consumer.generation = 'generation-2'
    }
    if (change === 'provider') {
      f.provider.generation = 'generation-2'
    }
    if (change === 'membership') {
      f.snapshot.members.pop()
    }
    if (change === 'epoch') {
      f.snapshot.lifecycleEpoch++
    }
    if (change === 'inactive') {
      f.snapshot.active = false
    }
    if (change === 'host-lease') {
      f.leases.release(f.provider.pluginKey, { projectKey: owner, leaseId: query.scope.leaseId })
    }
    if (change === 'consumer' || change === 'provider') {
      f.workflows.reconcile([f.consumer, f.provider])
    }
    await expect(f.read(query)).rejects.toThrow()
    expect(f.readState).not.toHaveBeenCalled()
  })

  it.each(['membership', 'grant', 'release', 'invocation'])(
    'discards an in-flight read after %s changes',
    async (change) => {
      const f = await setup()
      await f.call('requests.send', f.acquire())
      f.readState.mockImplementationOnce(async () => {
        if (change === 'membership') {
          f.snapshot.membershipRevision++
        }
        if (change === 'grant') {
          f.consumer.projectScopes = [owner]
        }
        if (change === 'release') {
          await f.call('requests.send', f.release())
        }
        if (change === 'invocation') {
          f.expireInvocation()
        }
        return {
          state: 'git',
          headOid: 'a'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          branch: 'feature',
          activeSessions: 0
        }
      })
      await expect(f.read()).rejects.toThrow()
      expect(f.readState).toHaveBeenCalledOnce()
    }
  )

  it('revokes reads on release and permits a fresh acquisition after a failed start', async () => {
    const f = await setup()
    await f.call('requests.send', f.acquire())
    const oldQuery = f.query()
    await f.read()
    await f.call('requests.send', f.release())
    await expect(f.read(oldQuery)).rejects.toThrow('scope_denied')
    await f.call('requests.send', f.acquire())
    await expect(f.read()).resolves.toMatchObject({ state: 'git' })
    await expect(f.read(oldQuery)).rejects.toThrow('scope_denied')
  })

  it('runs a gate command only in its leased member, using the actual granted project', async () => {
    const f = await setup()
    await expect(f.run()).rejects.toThrow('scope_denied')
    await f.call('requests.send', f.acquire())
    await expect(f.run()).resolves.toMatchObject({ status: 'completed', exitCode: 0 })
    expect(f.runSnapshot).toHaveBeenCalledWith(
      f.consumer.pluginKey,
      {
        projectKey: 'project:web',
        workspaceId: 'worktree:web-tree',
        hostId: 'peer-web',
        operationId: 'gate-tests',
        command: 'pnpm test',
        timeoutSeconds: 120
      },
      expect.any(AbortSignal)
    )
  })

  it.each(['allowed', 'release', 'non-member', 'grant', 'other-repo'] as const)(
    'bounds the final draft PR inspection to the member repository (%s)',
    async (access) => {
      const f = await setup()
      await f.call('requests.send', f.acquire())
      await f.read()
      const { projectKey: _projectKey, ...scope } = f.query()
      if (access === 'release') {
        await f.call('requests.send', f.release())
      }
      if (access === 'non-member') {
        scope.workspaceId = 'worktree:unrelated-tree'
      }
      if (access === 'grant') {
        f.consumer.projectScopes = [owner]
      }
      if (access === 'other-repo') {
        f.catalog.projects[1]!.sourceRepoIds.push('other-web-repo')
        f.catalog.repos.push({ id: 'other-web-repo', projectGroupId: null })
      }
      const request = {
        projectKey: owner,
        repoId: access === 'other-repo' ? 'other-web-repo' : 'web-repo',
        kind: 'review',
        branch: 'feature',
        headCommit: 'a'.repeat(40),
        scope
      }
      if (access === 'allowed') {
        await expect(f.call('repositoryReviews.inspect', request)).resolves.toMatchObject({
          state: 'draft'
        })
        expect(f.inspectRepository).toHaveBeenCalledExactlyOnceWith({
          projectKey: 'project:web',
          repoId: 'web-repo',
          kind: 'review',
          branch: 'feature',
          headCommit: 'a'.repeat(40)
        })
      } else {
        await expect(f.call('repositoryReviews.inspect', request)).rejects.toThrow('scope_denied')
        expect(f.inspectRepository).not.toHaveBeenCalled()
      }
    }
  )

  it('starts a stage worker in another granted project through the witnessed request only', async () => {
    const f = await setup()
    await f.call('requests.send', f.acquire())
    await f.read()
    await expect(f.startWorker()).resolves.toMatchObject({
      available: true,
      result: { status: 'started' }
    })
    expect(f.launch).toHaveBeenCalledWith(
      f.provider.pluginKey,
      expect.objectContaining({
        projectKey: 'project:web',
        workspaceId: 'worktree:web-tree',
        hostId: 'peer-web',
        leaseId: f.query().scope.leaseId
      }),
      owner
    )
    await expect(
      f.workflows.bind(f.provider)('sessions.launch', {
        projectKey: owner,
        workspaceId: 'worktree:web-tree',
        agent: 'codex',
        operationId: 'forged',
        leaseId: f.query().scope.leaseId
      })
    ).rejects.toThrow('scope_denied')
  })

  it.each([
    { projectKey: owner, workspaceId: 'worktree:service-tree' },
    { projectKey: 'folder:home', workspaceId: 'folder:home' }
  ])(
    'does not require a read lease to launch in an ordinary owner workspace ($workspaceId)',
    async ({ projectKey, workspaceId }) => {
      const f = await setup()
      const authorizeSessionLaunch = vi.fn(async () => {
        throw new Error('scope_denied')
      })
      const call = f.workflows.bind(f.provider, { check() {}, authorizeSessionLaunch })
      await expect(
        call('sessions.launch', {
          projectKey,
          workspaceId,
          operationId: 'ordinary-start',
          agent: 'codex'
        })
      ).resolves.toMatchObject({ status: 'started' })
      expect(authorizeSessionLaunch).not.toHaveBeenCalled()
    }
  )

  it.each([
    'release',
    'non-member',
    'consumer-grant',
    'provider-grant',
    'membership',
    'host',
    'expired'
  ] as const)('refuses scoped gate commands and stage launches after %s', async (change) => {
    const f = await setup()
    await f.call('requests.send', f.acquire())
    await f.read()
    if (change === 'release') {
      await f.call('requests.send', f.release())
    }
    if (change === 'non-member') {
      f.workerTarget.workspaceId = 'worktree:unrelated-tree'
    }
    if (change === 'consumer-grant') {
      f.consumer.projectScopes = [owner]
    }
    if (change === 'provider-grant') {
      f.provider.projectScopes = [owner]
    }
    if (change === 'membership') {
      f.snapshot.members.pop()
    }
    if (change === 'host') {
      f.snapshot.members[2]!.hostId = 'other-host'
    }
    if (change === 'expired') {
      f.leases.release(f.provider.pluginKey, {
        projectKey: owner,
        leaseId: f.query().scope.leaseId
      })
    }
    const query = f.query()
    if (change === 'non-member') {
      query.workspaceId = 'worktree:unrelated-tree'
    }
    if (change !== 'provider-grant') {
      await expect(
        f.run({ ...query, operationId: 'gate-test', command: 'pnpm test' })
      ).rejects.toThrow('scope_denied')
      expect(f.runSnapshot).not.toHaveBeenCalled()
    }
    await expect(f.startWorker()).rejects.toThrow('scope_denied')
    expect(f.launch).not.toHaveBeenCalled()
  })

  it.each([
    ['run', 'membership'],
    ['launch', 'membership'],
    ['launch', 'consumer grant'],
    ['launch', 'provider grant'],
    ['launch', 'lease release']
  ] as const)('rechecks an in-flight %s after %s changes', async (operation, authority) => {
    const f = await setup()
    await f.call('requests.send', f.acquire())
    await f.read()
    const change = async () => {
      if (authority === 'membership') {
        f.snapshot.membershipRevision++
      } else if (authority === 'consumer grant') {
        f.consumer.projectScopes = [owner]
      } else if (authority === 'provider grant') {
        f.provider.projectScopes = [owner]
      } else {
        await f.call('requests.send', f.release())
      }
    }
    if (operation === 'run') {
      const implementation = f.runSnapshot.getMockImplementation()!
      f.runSnapshot.mockImplementationOnce(async () => {
        await change()
        return implementation()
      })
      await expect(f.run()).rejects.toThrow('scope_denied')
      expect(f.runSnapshot).toHaveBeenCalledOnce()
    } else {
      const implementation = f.launch.getMockImplementation()!
      f.launch.mockImplementationOnce(async () => {
        await change()
        return implementation()
      })
      await expect(f.startWorker()).rejects.toThrow('scope_denied')
      expect(f.stop).toHaveBeenCalledWith(
        f.provider.pluginKey,
        expect.objectContaining({
          projectKey: owner,
          sessionId: 'stage-worker'
        })
      )
    }
  })

  it.each(['missing', 'expired', 'provider-reload'] as const)(
    'preserves ordinary owner-project gate access with a %s lease, without opening another project',
    async (change) => {
      const f = await setup()
      await f.call('requests.send', f.acquire())
      await f.read()
      if (change === 'provider-reload') {
        f.provider.generation = 'generation-2'
        f.workflows.reconcile([f.consumer, f.provider])
      } else if (change === 'expired') {
        f.leases.release(f.provider.pluginKey, {
          projectKey: owner,
          leaseId: f.query().scope.leaseId
        })
      } else {
        await f.call('requests.send', f.release())
      }
      f.readState.mockClear()
      await expect(
        f.read({ ...f.query(), workspaceId: 'worktree:service-tree', hostId: 'local' })
      ).resolves.toMatchObject({ state: 'git' })
      expect(f.readState).toHaveBeenCalledExactlyOnceWith({
        projectKey: owner,
        workspaceId: 'worktree:service-tree',
        hostId: 'local'
      })
      await expect(f.read()).rejects.toThrow('scope_denied')
      await expect(f.run()).rejects.toThrow('scope_denied')
    }
  )

  it('keeps read and launch access while the host lease is renewed, and expires it with the host lease', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await setup()
      await f.call('requests.send', f.acquire())
      await f.read()
      vi.setSystemTime(Date.now() + 50_000)
      expect(
        f.leases.update(f.provider.pluginKey, f.provider.generation!, {
          projectKey: owner,
          leaseId: f.query().scope.leaseId,
          allowedWorkspaceIds: f.snapshot.members.map((m) => m.workspaceId),
          maxConcurrentWorkers: 2,
          ttlMs: 60_000
        })
      ).toMatchObject({ status: 'updated' })
      vi.setSystemTime(Date.now() + 50_000)
      await expect(f.read()).resolves.toMatchObject({ state: 'git' })
      await expect(f.startWorker()).resolves.toMatchObject({ result: { status: 'started' } })
      f.readState.mockClear()
      vi.setSystemTime(Date.now() + 11_000)
      await expect(f.read()).rejects.toThrow('scope_denied')
      expect(f.readState).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('executes a two-project Feature run through the real scope provider, host launch, and tests-pass gate', async () => {
    const f = await setup()
    // workstreams saves members with raw ids, as round 31's WRK2-31 shows; its snapshot adds the prefix.
    const serviceTree =
      '64f3ca8d-bbf8-4480-be4f-6809d5beb5a6::/Users/owner/.workday-copy/projects/workday-digest-service'
    const webTree =
      'f12c15ae-19e0-4d9b-938f-7767ab2e18d1::/Users/owner/.workday-copy/home/quirky/workspaces/workday-digest-web/wrk2-31-t-jumps-to-today'
    f.catalog.worktrees[0]!.id = serviceTree
    f.catalog.worktrees[1]!.id = webTree
    const db = new PipelinesDb(':memory:', { inMemory: true })
    const workstreamsDb = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(workstreamsDb, {})
    const coordination = new WorkstreamCoordination(workstreamsDb, {})
    const decisions = new WorkstreamDecisions(workstreamsDb, {})
    const call = f.workflows.bind(f.consumer)
    f.invokeCommand.mockImplementation(async (name, input, caller, _dependency, hostScope) => {
      expect(caller?.projectKeys).toEqual([owner])
      const host = f.workflows.bind(f.provider, hostScope)
      const provider = new WorkstreamsScopeProvider(
        workstreamsDb,
        lifecycle,
        coordination,
        decisions,
        {
          sessions: {
            launch: async (params) =>
              sessionLaunchResult.parse(await host('sessions.launch', params)),
            stop: vi.fn(),
            inspect: vi.fn(),
            setTitle: vi.fn(),
            agents: vi.fn(),
            list: vi.fn(),
            send: vi.fn()
          },
          executionLeases: {
            acquire: async (params) =>
              executionLeaseAcquireResult.parse(await host('executionLeases.acquire', params)),
            release: async (params) =>
              executionLeaseReleaseResult.parse(await host('executionLeases.release', params)),
            status: async (params) =>
              executionLeaseStatusResult.parse(await host('executionLeases.status', params)),
            update: async (params) =>
              executionLeaseUpdateResult.parse(await host('executionLeases.update', params))
          }
        }
      )
      switch (name) {
        case 'scope.get':
          return provider.get(owner, input)
        case 'scope.acquire':
          return provider.acquire(owner, f.consumer.pluginKey, input)
        case 'scope.release':
          return provider.release(owner, input)
        case 'scope.startWorker':
          return provider.startWorker(owner, input)
        case 'scope.report':
          return provider.report(owner, input)
        case 'scope.requestDecision':
          return provider.requestDecision(owner, input)
        case 'scope.changes':
          return provider.changes(owner, input)
        default:
          throw new Error(`Unknown scope command: ${name}`)
      }
    })
    const scope = createRequestScopePort({
      requests: {
        verify: async () => true,
        send: async (params) => responseSchema.parse(await call('requests.send', params))
      }
    })
    const library = new DefinitionLibrary(db, { persistFiles: false })
    for (const repoKey of ['service-repo', 'web-repo']) {
      library.testCommands.save(owner, repoKey, { command: 'pnpm test', cwd: null }, Date.now())
    }
    const engine = new PipelineEngine({
      runs: new PipelineRunStore(db),
      library,
      scope,
      gates: {
        supportsScopeReads: true,
        supportsScopeExecution: true,
        readWorkspaceState: async (query) =>
          executionSnapshotStateResult.parse(await call('executionSnapshots.readState', query)),
        runSnapshot: async (request) =>
          executionSnapshotRunResult.parse(await call('executionSnapshots.run', request))
      }
    })
    try {
      const created = await lifecycle.create({
        projectKey: owner,
        operationId: 'create-digest-workstream',
        name: 'Digest change',
        launchOrchestrator: false,
        attachedWorkspaces: [
          {
            workspaceId: serviceTree,
            repoId: 'service-repo',
            hostId: 'local',
            label: 'Service',
            isFolder: false
          },
          {
            workspaceId: webTree,
            repoId: 'web-repo',
            hostId: 'peer-web',
            label: 'Web',
            isFolder: false
          }
        ]
      })
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      const member = created.workstream.members[1]!
      const run = await engine.apply(owner, {
        scopeId: created.workstream.id,
        pipelineId: 'feature',
        operationId: 'apply-digest-feature',
        startStageId: 'implement'
      })
      expect(
        await engine.launchStageWorker(owner, {
          runId: run.runId,
          stageId: 'implement',
          memberKey: member.memberKey,
          role: 'work',
          operationId: 'implement-web',
          enabledAgents: [
            { agent: 'codex', isStructuredNativeChat: true },
            { agent: 'claude', isStructuredNativeChat: true }
          ],
          skillAvailability: { existsOnHost: true, forAgent: () => ({ canLoad: true }) }
        })
      ).toMatchObject({ status: 'started' })
      expect(f.launch).toHaveBeenCalledWith(
        f.provider.pluginKey,
        expect.objectContaining({
          projectKey: 'project:web',
          workspaceId: webTree,
          hostId: 'peer-web'
        }),
        owner
      )
      const result = await engine.advanceStage(owner, { runId: run.runId, stageId: 'implement' })
      expect(result.outcome).toBe('passed')
      expect(result.run?.stages.implement?.gateResults).toHaveLength(2)
      expect(
        result.run?.stages.implement?.gateResults.every((check) => check.outcome === 'verified')
      ).toBe(true)
      expect(f.runSnapshot).toHaveBeenCalledTimes(2)
      expect(f.runSnapshot).toHaveBeenCalledWith(
        f.consumer.pluginKey,
        expect.objectContaining({ projectKey: 'project:web', workspaceId: `worktree:${webTree}` }),
        expect.any(AbortSignal)
      )
      expect(f.readState).toHaveBeenCalledWith(
        expect.objectContaining({ projectKey: 'project:web', workspaceId: `worktree:${webTree}` })
      )
    } finally {
      db.close()
      workstreamsDb.close()
    }
  })

  it('finishes a single-project reviewer gate when no host lease record survived', async () => {
    const f = await setup()
    const db = new PipelinesDb(':memory:', { inMemory: true })
    const ws = new FakeWorkstreamsProvider()
    ws.seedScope({
      scopeId: 'single-project',
      projectKey: owner,
      members: [
        {
          memberKey: 'service',
          workspaceId: 'worktree:service-tree',
          hostId: 'local',
          repoId: 'service-repo',
          label: 'Service',
          kind: 'git',
          ownership: 'owned',
          remote: false
        }
      ]
    })
    const engine = new PipelineEngine({
      runs: new PipelineRunStore(db),
      library: new DefinitionLibrary(db, { persistFiles: false }),
      scope: createFakeScopePort(ws),
      gates: {
        supportsScopeReads: true,
        readWorkspaceState: async (query) =>
          executionSnapshotStateResult.parse(await f.read(query)),
        runSnapshot: vi.fn()
      }
    })
    try {
      const run = await engine.apply(owner, {
        scopeId: 'single-project',
        pipelineId: 'feature',
        operationId: 'single-review',
        startStageId: 'review'
      })
      await engine.recordVerdict(owner, {
        runId: run.runId,
        stageId: 'review',
        memberKey: 'service',
        bySessionId: 'reviewer',
        status: 'pass',
        reviewedHeadOid: 'a'.repeat(40)
      })
      const result = await engine.advanceStage(owner, { runId: run.runId, stageId: 'review' })
      expect(result.outcome).toBe('passed')
      expect(result.run?.stages.review?.gateResults.at(-1)?.reason).toBe('reviewer_passed')
      await expect(
        f.read({ ...f.query(), scope: { ...f.query().scope, runId: run.runId } })
      ).rejects.toThrow('scope_denied')
    } finally {
      db.close()
    }
  })

  it('rejects ambiguous legacy worktree ownership and logs which check refused it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const f = await setup()
      f.catalog.worktrees[1]!.projectId = null
      f.catalog.projects[0]!.sourceRepoIds.push('web-repo')
      await f.call('requests.send', f.acquire())
      await expect(f.read()).rejects.toThrow('scope_denied')
      expect(f.readState).not.toHaveBeenCalled()
      // the person only ever sees scope_denied, so the app log is where the refusing check is read.
      expect(warn.mock.calls.flat().join('\n')).toContain(': worktree_not_in_granted_projects')
    } finally {
      warn.mockRestore()
    }
  })
})
