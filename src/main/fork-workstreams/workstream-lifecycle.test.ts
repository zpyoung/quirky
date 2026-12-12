import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { createPipelineCreateHooks } from './pipeline-create-hooks'
import { createPipelineRunRecord } from './pipeline-stage-helpers'
import { bugFixDefinition, makeStage } from './pipeline-test-fixtures'
import { workstreamError } from './workstream-escalation-port'
import { workstreamsRootForWorkspaceDir } from './workstream-folder'
import { registerWorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import { WorkstreamRecordBook } from './workstream-record-book'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'
const WEB: WorkspaceKey = 'worktree:repo::/w/web'

class FlakyStore extends WorkstreamStore {
  failNextSave = false

  override save(workstream: Workstream): Promise<void> {
    if (this.failNextSave) {
      this.failNextSave = false
      return Promise.reject(new Error('disk full'))
    }
    return super.save(workstream)
  }
}

function testPorts(root: string, overrides: Partial<WorkstreamPorts> = {}): WorkstreamPorts {
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve(null),
    fetchTracker: () => Promise.resolve(null),
    ensureProjectGroup: () => Promise.resolve('group-1'),
    createFolderWorkspace: () => Promise.resolve({ id: 'fw-1' }),
    removeFolderWorkspace: () => Promise.resolve(),
    mintOrchestratorSessionId: (agent) => `${agent}_session_1`,
    createRun: () => 'run_1',
    launchOrchestrator: () => Promise.resolve(),
    stopOrchestrator: () => Promise.resolve(),
    removeMember: () => Promise.resolve(),
    memberExists: () => Promise.resolve(true),
    repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
    sessionWorkspace: () => Promise.resolve(null),
    attachDestination: () => Promise.reject(new Error('not used')),
    readMemberEvidence: () =>
      Promise.resolve({
        exists: true,
        dirtyFileCount: 0,
        unpushedCommitCount: 0,
        review: 'merged'
      }),
    liveWorkerCount: () => 0,
    ...overrides
  }
}

describe('WorkstreamLifecycle close', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-lifecycle-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('completes a retried close after the first attempt removed the worktree but failed to persist', async () => {
    const store = new FlakyStore(join(root, 'profile', 'workstreams'))
    const onDisk = new Set<string>([WEB])
    const ports = testPorts(root, {
      removeMember: (member) => {
        if (!onDisk.delete(member.workspaceKey)) {
          return Promise.reject(new OrchestrationError('selector_not_found', 'selector_not_found'))
        }
        return Promise.resolve()
      },
      memberExists: (member) => Promise.resolve(onDisk.has(member.workspaceKey))
    })
    const service = new WorkstreamService({ store, ports })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    store.failNextSave = true
    await expect(service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })).rejects.toThrow(
      'disk full'
    )
    expect(onDisk.has(WEB)).toBe(false)
    const afterFailure = service.get(created.id).workstream
    expect(afterFailure.archivedAt).toBeNull()
    expect(afterFailure.members.map((member) => member.workspaceKey)).toEqual([WEB])

    const closed = await service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })

    expect(closed.archivedAt).not.toBeNull()
    expect(closed.members).toEqual([])
  })

  it('stops the workers of a removed member before removing it, the rest after, and records how many', async () => {
    const calls: string[] = []
    const KEPT: WorkspaceKey = 'worktree:repo::/w/api'
    const live = new Set<string>([WEB, KEPT])
    const service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root, {
        releaseWorkers: (runId, workspaceKeys) => {
          const stopped = [...live].filter((key) => !workspaceKeys || workspaceKeys.includes(key))
          stopped.forEach((key) => live.delete(key))
          calls.push(`release:${runId}:${workspaceKeys?.join(',') ?? 'all'}`)
          return Promise.resolve(stopped.length)
        },
        removeMember: (member) => {
          calls.push(`remove:${member.workspaceKey}`)
          return Promise.resolve()
        }
      })
    })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: KEPT,
      branch: 'c'
    })

    const closed = await service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })

    expect(calls).toEqual([`release:run_1:${WEB}`, `remove:${WEB}`, 'release:run_1:all'])
    expect(closed.activity.at(-1)).toMatchObject({
      kind: 'closed',
      summary: 'Workstream closed; stopped 2 live workers'
    })
  })

  it('leaves the workers of kept members running when a removal fails', async () => {
    const KEPT: WorkspaceKey = 'worktree:repo::/w/api'
    const live = new Set<string>([WEB, KEPT])
    const service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root, {
        releaseWorkers: (_runId, workspaceKeys) => {
          const stopped = [...live].filter((key) => !workspaceKeys || workspaceKeys.includes(key))
          stopped.forEach((key) => live.delete(key))
          return Promise.resolve(stopped.length)
        },
        removeMember: () => Promise.reject(new Error('git refused'))
      })
    })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: KEPT,
      branch: 'c'
    })

    await expect(service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })).rejects.toThrow(
      'git refused'
    )

    expect([...live]).toEqual([KEPT])
    expect(service.get(created.id).workstream.archivedAt).toBeNull()
  })

  it('stops the workers of a kept member too, and closes even when stopping them fails', async () => {
    const released: string[] = []
    let failing = false
    const service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root, {
        releaseWorkers: (runId) => {
          released.push(runId)
          return failing ? Promise.reject(new Error('host unreachable')) : Promise.resolve(1)
        }
      })
    })
    const kept = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(kept.id, { hostId: 'local', workspaceKey: WEB })

    const closedKept = await service.closeCommit(kept.id, { removeWorkspaceKeys: [] })

    expect(released).toEqual(['run_1'])
    expect(closedKept.activity.at(-1)?.summary).toBe('Workstream closed; stopped 1 live worker')

    failing = true
    const other = await service.create({ name: 'Other work', orchestratorAgent: 'claude' })
    const closedDespiteFailure = await service.closeCommit(other.id, { removeWorkspaceKeys: [] })

    expect(closedDespiteFailure.archivedAt).not.toBeNull()
    expect(closedDespiteFailure.activity.at(-1)?.summary).toBe('Workstream closed')
  })

  it('stops no worker when the close is refused', async () => {
    const released: string[] = []
    const service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root, {
        releaseWorkers: (runId) => {
          released.push(runId)
          return Promise.resolve(1)
        }
      })
    })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: 'local', workspaceKey: WEB })

    await expect(
      service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })
    ).rejects.toMatchObject({ reason: 'cannot_remove_attached' })

    expect(released).toEqual([])
  })
})

describe('WorkstreamLifecycle reopen', () => {
  const REMOTE_HOST = 'ssh:build'
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-lifecycle-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  async function reopenedWithRemoteMember(existence: boolean | 'unverified'): Promise<Workstream> {
    const service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root, { memberExists: () => Promise.resolve(existence) })
    })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.attachMember(created.id, { hostId: REMOTE_HOST, workspaceKey: WEB })
    await service.closeCommit(created.id, { removeWorkspaceKeys: [] })
    return service.reopen(created.id)
  }

  it('drops a remote member whose host confirms the worktree is gone', async () => {
    const reopened = await reopenedWithRemoteMember(false)

    expect(reopened.members).toEqual([])
    expect(reopened.activity.map((entry) => entry.summary)).toContain(
      `${WEB} is gone and was dropped`
    )
  })

  it('keeps a remote member its host could not be asked about, and notes it', async () => {
    const reopened = await reopenedWithRemoteMember('unverified')

    expect(reopened.members.map((member) => member.workspaceKey)).toEqual([WEB])
    expect(reopened.activity).toContainEqual(
      expect.objectContaining({
        kind: 'milestone',
        subject: WEB,
        summary: expect.stringContaining('could not be verified')
      })
    )
  })

  it('keeps a remote member its host confirms is still there, without a note', async () => {
    const reopened = await reopenedWithRemoteMember(true)

    expect(reopened.members.map((member) => member.workspaceKey)).toEqual([WEB])
    expect(reopened.activity.some((entry) => entry.summary.includes('could not be verified'))).toBe(
      false
    )
  })
})

describe('WorkstreamLifecycle pipeline create validation and rollback', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-lifecycle-pipeline-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('leaves no persisted record, folder, or run when pipeline validation rejects before create', async () => {
    const createFolderWorkspace = vi.fn(async () => ({ id: 'fw-1' }))
    const createRun = vi.fn(() => 'run_1')
    const onPipelineApplyOnCreate = vi.fn(async () => undefined)
    const storeDir = join(root, 'profile', 'workstreams')
    const ports = testPorts(root, {
      createFolderWorkspace,
      createRun
    })
    registerWorkstreamLifecyclePipelineHooks(ports, {
      validatePipelineBeforeCreate: async (pipelineId) => {
        throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`)
      },
      onPipelineApplyOnCreate
    })

    const service = new WorkstreamService({
      store: new WorkstreamStore(storeDir),
      ports
    })

    await expect(
      service.create({
        name: 'Broken pipeline',
        orchestratorAgent: 'claude',
        pipelineId: 'broken'
      })
    ).rejects.toMatchObject({ reason: 'pipeline_invalid' })

    expect(createFolderWorkspace).not.toHaveBeenCalled()
    expect(createRun).not.toHaveBeenCalled()
    expect(onPipelineApplyOnCreate).not.toHaveBeenCalled()
    expect(await service.list({})).toEqual([])
    expect(await service.list({ archived: true })).toEqual([])
    expect(existsSync(storeDir)).toBe(false)
    expect(existsSync(workstreamsRootForWorkspaceDir(ports.workspaceDir()))).toBe(false)
  })

  it('rolls back folder, workers, and active record if onPipelineApplyOnCreate throws unexpectedly', async () => {
    const removeFolderWorkspace = vi.fn(async () => undefined)
    const releaseWorkers = vi.fn(async () => 0)
    const storeDir = join(root, 'profile', 'workstreams')
    const ports = testPorts(root, {
      removeFolderWorkspace,
      releaseWorkers
    })
    let createdWorkstreamId: string | null = null
    registerWorkstreamLifecyclePipelineHooks(ports, {
      validatePipelineBeforeCreate: async () => undefined,
      onPipelineApplyOnCreate: async (workstreamId) => {
        createdWorkstreamId = workstreamId
        throw workstreamError('pipeline_invalid', 'Pipeline changed mid-create')
      }
    })

    const service = new WorkstreamService({
      store: new WorkstreamStore(storeDir),
      ports
    })

    await expect(
      service.create({
        name: 'Mid-create failure',
        orchestratorAgent: 'claude',
        pipelineId: 'broken'
      })
    ).rejects.toMatchObject({ reason: 'pipeline_invalid' })

    expect(removeFolderWorkspace).toHaveBeenCalledWith('fw-1')
    expect(releaseWorkers).toHaveBeenCalledWith('run_1')
    expect(await service.list({})).toEqual([])
    expect(await service.list({ archived: true })).toEqual([])
    expect(createdWorkstreamId).toBeTruthy()
    let serviceGetError: unknown
    try {
      service.get(createdWorkstreamId!)
    } catch (error) {
      serviceGetError = error
    }
    expect(serviceGetError).toMatchObject({ reason: 'workstream_not_found' })
    const reloadedBook = new WorkstreamRecordBook(new WorkstreamStore(storeDir), {})
    let bookRequireError: unknown
    try {
      reloadedBook.require(createdWorkstreamId!)
    } catch (error) {
      bookRequireError = error
    }
    expect(bookRequireError).toMatchObject({ reason: 'workstream_not_found' })
    expect(existsSync(storeDir) ? readdirSync(storeDir) : []).toEqual([])
    const wsRoot = workstreamsRootForWorkspaceDir(ports.workspaceDir())
    expect(existsSync(wsRoot) ? readdirSync(wsRoot) : []).toEqual([])
  })
})

describe('workstreams created by a workflow step', () => {
  const origin: WorkflowOrigin = {
    stepKey: 'wfr_1/plan',
    attempt: 1,
    lineage: { runId: 'wfr_1', stepId: 'plan', depth: 1 }
  }
  const pinned = bugFixDefinition({ stages: [makeStage({ id: 'fix', name: 'Fix' })] })
  const input = (overrides: { attempt?: number } = {}) => ({
    name: 'QRK-1 Flaky login',
    orchestratorAgent: 'claude',
    pipelineId: pinned.id,
    pinnedDefinition: pinned,
    origin: { ...origin, attempt: overrides.attempt ?? 1 }
  })
  let root: string
  let store: FlakyStore
  let orchestratorLaunches: string[]
  let applied: number
  let homes: string[]
  let runs: Map<string, string>
  let step: { failGroup: boolean; failRun: boolean }
  let service: WorkstreamService

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-workflow-'))
    store = new FlakyStore(join(root, 'profile', 'workstreams'))
    orchestratorLaunches = []
    applied = 0
    homes = []
    runs = new Map()
    step = { failGroup: false, failRun: false }
    const ports = testPorts(root, {
      ensureProjectGroup: () => {
        if (step.failGroup) {
          step.failGroup = false
          return Promise.reject(new Error('project group unavailable'))
        }
        return Promise.resolve('group-1')
      },
      createFolderWorkspace: ({ folderPath }) => {
        homes.push(folderPath)
        return Promise.resolve({ id: 'fw-1' })
      },
      findFolderWorkspaceByPath: (folderPath) =>
        Promise.resolve(homes.includes(folderPath) ? { id: 'fw-1' } : null),
      createRun: ({ workstreamId }) => {
        if (step.failRun) {
          step.failRun = false
          throw new Error('orchestration unavailable')
        }
        if (workstreamId) {
          runs.set(workstreamId, 'run_1')
        }
        return 'run_1'
      },
      findRunByWorkstreamId: (workstreamId) => runs.get(workstreamId) ?? null,
      launchOrchestrator: ({ sessionId, role }) => {
        if (role !== 'liaison') {
          orchestratorLaunches.push(sessionId)
        }
        return Promise.resolve()
      }
    })
    service = new WorkstreamService({ store, ports })
    registerWorkstreamLifecyclePipelineHooks(
      ports,
      createPipelineCreateHooks({
        getEntry: () => Promise.reject(new Error('the library is not read')),
        apply: async (workstreamId, _params, definition) => {
          if (!definition) {
            throw new Error('expected a pinned definition')
          }
          applied += 1
          await service.mutate(workstreamId, (draft) => {
            draft.pipelineRun = createPipelineRunRecord({
              runId: `prun_${applied}`,
              definition,
              startStageId: definition.stages[0]?.id ?? '',
              oldRun: null,
              at: new Date().toISOString(),
              isSwitch: false
            })
          })
        }
      })
    )
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('returns the first record for a second create with the same step key, and stores the worker base', async () => {
    const workerBase = { repoId: 'repo-quirky', baseRef: 'origin/main' }

    const first = await service.create({ ...input(), workerBase })
    const second = await service.create({ ...input(), workerBase })

    expect(second.id).toBe(first.id)
    expect(orchestratorLaunches).toHaveLength(1)
    expect(applied).toBe(1)
    expect(first.origin).toEqual(origin)
    expect(service.workflow.findByOrigin(origin.stepKey)?.id).toBe(first.id)
    expect(service.workflow.workerBaseFor(first.id, 'repo-quirky')).toBe('origin/main')
    expect(service.workflow.workerBaseFor(first.id, 'repo-other')).toBeNull()
  })

  it('finds each effect a cut-short create already made instead of making it twice', async () => {
    step.failGroup = true
    await expect(service.create(input())).rejects.toThrow('project group unavailable')
    step.failRun = true
    await expect(service.create(input())).rejects.toThrow('orchestration unavailable')
    store.failNextSave = true
    await expect(service.create(input())).rejects.toThrow('disk full')
    expect(service.workflow.provisioningFor(origin.stepKey)).not.toBeNull()

    const record = await service.create(input())

    const folders = readdirSync(workstreamsRootForWorkspaceDir(join(root, 'quirky', 'workspaces')))
    expect(folders).toEqual([record.slug])
    expect(homes).toHaveLength(1)
    expect(runs.size).toBe(1)
    expect(orchestratorLaunches).toHaveLength(1)
    expect(service.workflow.provisioningFor(origin.stepKey)).toBeNull()
    expect(await service.list({})).toHaveLength(1)
  })

  it('reopens an ended workstream for a Retry and applies the pinned pipeline again', async () => {
    const first = await service.create(input())
    await service.closeCommit(first.id, { removeWorkspaceKeys: [] })

    const retried = await service.create(input({ attempt: 2 }))

    expect(retried.id).toBe(first.id)
    expect(retried.archivedAt).toBeNull()
    expect(retried.origin?.attempt).toBe(2)
    expect(applied).toBe(2)
    expect(orchestratorLaunches).toHaveLength(2)
  })
})
