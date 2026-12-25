import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import { TRACE_LIMITS } from '../../shared/trace-observation'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'
import { startTraceObservation } from './trace-observation-startup'
import { toolEvent } from './trace-observation-test-fixture'

const machine = vi.hoisted(() => ({ userData: '', identity: 'first-machine' }))
vi.mock('../quirky-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getProfileUserDataPath: () => machine.userData
}))
vi.mock('../persistence/profile-state/profile-state-access-identity', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  profileStateAccessMachineIdentity: () => machine.identity
}))

const REMOTE_WORKTREE = 'repo_remote::/srv/remote'
let service: TraceObservationService | null = null

const folderSession: TraceSessionCaller = {
  record: {
    sessionId: 'session-notes',
    provider: 'pi',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:notes',
      workspaceKind: 'folder'
    }
  },
  holdsProof: true
}

function start(): TraceObservationService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: start-up reads only these two lists.
  const runtime = {
    listRepos: () => [{ id: 'repo_remote', connectionId: 'devbox' }],
    listPluginWorkspaceIdentities: async () => [
      { id: REMOTE_WORKTREE, repoId: 'repo_remote', projectId: null, branch: 'main', head: null }
    ]
  } as unknown as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: start-up reads only these catalog rows and the directory.
  const store = {
    getProfileStorageDirectory: () => join(machine.userData, 'profiles', 'default'),
    getProjects: () => [{ id: 'remote', displayName: 'Remote', sourceRepoIds: ['repo_remote'] }],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [{ id: 'notes', name: 'Notes', projectGroupId: null }]
  } as unknown as Store
  service = startTraceObservation(runtime, store)
  if (!service) {
    throw new Error('expected Observe to start')
  }
  return service
}

const enable = (observe: TraceObservationService, project: string) =>
  observe.enable({
    project,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: {
      maxAgeDays: TRACE_LIMITS.maxAgeDays.default,
      maxBytes: TRACE_LIMITS.maxBytes.default
    }
  })

beforeEach(() => {
  machine.userData = mkdtempSync(join(tmpdir(), 'quirky-trace-startup-'))
  machine.identity = 'first-machine'
})

afterEach(() => {
  service?.stop()
  rmSync(machine.userData, { recursive: true, force: true })
})

it('observes a folder workspace across a restart, but not where the whole data folder is copied', async () => {
  const observe = start()
  await expect(enable(observe, 'project:remote')).rejects.toMatchObject({
    refusal: 'project_not_found'
  })
  await enable(observe, 'folder:notes')
  const { collection, scope } = await observe.openCollection(folderSession, TRAJECTORY_CAPABILITIES)
  expect(
    await observe.ingest(folderSession, collection, [toolEvent('call-1', scope, Date.now())])
  ).toEqual([{ status: 'accepted', reason: null }])

  observe.stop()
  expect((await start().status()).scopes).toMatchObject([{ state: 'observing' }])

  service?.stop()
  machine.identity = 'second-machine'
  expect((await start().status()).scopes).toMatchObject([
    { project: 'folder:notes', state: 'stopped', stored: { events: 1 } }
  ])
})
