import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { PluginExecutionLeaseRegistry } from '../../src/main/plugins/plugin-execution-leases'
import type { PluginWorkerHandle } from '../../src/main/plugins/plugin-host-process'
import { PluginWorkflows } from '../../src/main/plugins/plugin-workflows'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import { workstreamScopeCommands } from './workstream-scope-commands'

const owner = 'project:service'
const MINUTE = 60_000
const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function shipped(id: string): Promise<ValidDiscoveredPlugin> {
  const text = await readFile(resolve(`plugins/${id}/quirky-plugin.json`), 'utf8')
  return {
    pluginKey: `quirky.${id}`,
    manifest: pluginManifestSchema.parse(JSON.parse(text.replace('__FIRST_V2_HOST__', '2.0.0'))),
    projectId: owner,
    projectScopes: [owner, 'project:web'],
    rootDir: `/${id}`,
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'generation-1'
  }
}

/** One scope of the service project that owns a worktree of the web project, and runs on it. */
async function openScope() {
  vi.useFakeTimers({ toFake: ['Date'] })
  const pipelines = await shipped('pipelines')
  const workstreams = await shipped('workstreams')
  const other = { ...pipelines, pluginKey: 'lab.scope-consumer' }
  const readState = vi.fn(async () => ({ state: 'folder' as const, activeSessions: 0 }))
  const workflows = new PluginWorkflows(
    join(tmpdir(), 'quirky-lease-renewal'),
    undefined,
    async () => null,
    () => true,
    async () => {},
    async () => ({
      projects: [
        { id: 'service', displayName: 'Service', sourceRepoIds: ['service-repo'] },
        { id: 'web', displayName: 'Web', sourceRepoIds: ['web-repo'] }
      ],
      repos: [],
      groups: [],
      folders: [],
      worktrees: [{ id: 'web-tree', repoId: 'web-repo', projectId: 'web' }]
    }),
    async (): Promise<PluginWorkerHandle> => ({
      commands: [],
      invokeCommand: scopes.invokeCommand,
      deliverEvent: vi.fn(),
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    { readState, run: vi.fn() },
    undefined,
    { executionLeases: new PluginExecutionLeaseRegistry() }
  )
  const scopes = workstreamScopeCommands(workflows, workstreams, owner)
  const plugins = [pipelines, workstreams, other]
  workflows.reconcile(plugins)
  cleanups.push(scopes.close, () => workflows.close())

  const member = (workspaceId: string) => ({
    workspaceId,
    hostId: 'local',
    label: workspaceId,
    isFolder: false
  })
  const created = await scopes.lifecycle.create({
    projectKey: owner,
    operationId: 'create',
    name: 'Digest change',
    launchOrchestrator: false,
    attachedWorkspaces: [{ ...member('web-tree'), repoId: 'web-repo' }]
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const { id: scopeId, lifecycleEpoch, membershipRevision, revision } = created.workstream
  const request = (name: string, input: Record<string, unknown>) =>
    workflows.bind(pipelines)('requests.send', {
      pluginKey: workstreams.pluginKey,
      projectKey: owner,
      name,
      version: 1,
      input: { ...input, scopeId }
    })
  type Run = { scopeId: string; leaseId: string; token: string; runId: string }
  return {
    readState,
    startRun: async (runId: string): Promise<Run> => {
      const granted = z
        .object({
          result: z.object({ lease: z.object({ leaseId: z.string(), token: z.string() }) })
        })
        .parse(
          await request('scope.acquire', {
            mode: 'attach',
            operationId: runId,
            expectedEpoch: lifecycleEpoch,
            expectedMembershipRevision: membershipRevision
          })
        )
      return { scopeId, runId, ...granted.result.lease }
    },
    stopRun: ({ leaseId, token }: Run) =>
      request('scope.release', { operationId: 'stop', leaseId, token, outcome: 'stopped' }),
    read: (scope: Run) =>
      workflows.bind(pipelines)('executionSnapshots.readState', {
        projectKey: owner,
        workspaceId: 'worktree:web-tree',
        scope
      }),
    readAsOtherPlugin: (scope: Run) =>
      workflows.bind(other)('executionSnapshots.readState', {
        projectKey: owner,
        workspaceId: 'worktree:web-tree',
        scope
      }),
    addMember: () =>
      scopes.lifecycle.attachMember({
        ...member('service-tree'),
        projectKey: owner,
        workstreamId: scopeId,
        expectedRevision: revision
      }),
    advance: (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE),
    /** Drops every lease the host held in memory, as a new host process does. */
    restartHost: () => {
      for (const plugin of plugins) {
        plugin.generation = `${plugin.generation}-restarted`
      }
      workflows.reconcile(plugins)
    }
  }
}

it('lets a run read its member hours later and after a host restart, until the run is stopped', async () => {
  const { readState, startRun, stopRun, read, advance, restartHost } = await openScope()
  const run = await startRun('run-digest')
  advance(180)
  await expect(read(run)).resolves.toMatchObject({ state: 'folder' })

  advance(180)
  restartHost()
  await expect(read(run)).resolves.toMatchObject({ state: 'folder' })
  expect(readState).toHaveBeenLastCalledWith({
    projectKey: 'project:web',
    workspaceId: 'worktree:web-tree',
    hostId: 'local'
  })
  await expect(read({ ...run, runId: 'other-run' })).rejects.toThrow('scope_denied')

  await stopRun(run)
  await expect(read(run)).rejects.toThrow('scope_denied')
  restartHost()
  await expect(read(run)).rejects.toThrow('scope_denied')
})

it('refuses a run whose scope gained a member since it started, also after a host restart', async () => {
  const { startRun, read, addMember, restartHost } = await openScope()
  const run = await startRun('run-digest')
  await expect(read(run)).resolves.toMatchObject({ state: 'folder' })
  expect(addMember()).toMatchObject({ ok: true })
  await expect(read(run)).rejects.toThrow('scope_denied')
  restartHost()
  await expect(read(run)).rejects.toThrow('scope_denied')
})

it('keeps a lease from another plugin, and from its own run once a newer run holds the scope', async () => {
  const { readState, startRun, read, readAsOtherPlugin, advance, restartHost } = await openScope()
  const abandoned = await startRun('run-abandoned')
  advance(40)
  await expect(readAsOtherPlugin(abandoned)).rejects.toThrow('scope_denied')
  restartHost()
  await expect(readAsOtherPlugin(abandoned)).rejects.toThrow('scope_denied')

  // the other plugin's tries did not extend the lease, so the scope is free after its hour.
  advance(21)
  const current = await startRun('run-current')
  await expect(read(abandoned)).rejects.toThrow('scope_denied')
  restartHost()
  await expect(read(abandoned)).rejects.toThrow('scope_denied')
  expect(readState).not.toHaveBeenCalled()
  await expect(read(current)).resolves.toMatchObject({ state: 'folder' })
})
