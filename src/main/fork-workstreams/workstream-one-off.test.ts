import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { createPipelineCreateHooks } from './pipeline-create-hooks'
import { createPipelineRunRecord } from './pipeline-stage-helpers'
import { bugFixDefinition, makeStage } from './pipeline-test-fixtures'
import { registerWorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import type { OneOffCreateInput } from './workstream-one-off-create'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

const WEB: WorkspaceKey = 'worktree:repo::/w/web'
const WEB_WORKTREE_ID = 'repo::/w/web'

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
      Promise.resolve({ exists: true, dirtyFileCount: 0, unpushedCommitCount: 0, review: 'none' }),
    liveWorkerCount: () => 0,
    ...overrides
  }
}

function oneOffInput(overrides: Partial<OneOffCreateInput> = {}): OneOffCreateInput {
  return {
    workspaceKey: WEB,
    hostId: 'local',
    workspaceLabel: 'fix-login-redirect',
    pipelineId: 'bug',
    pipelineName: 'Bug',
    goal: 'Fix the login redirect loop',
    tracker: null,
    startStageId: null,
    orchestratorAgent: 'claude',
    orchestratorModel: null,
    startedBy: { kind: 'user' },
    ...overrides
  }
}

function openDecision(): Decision {
  const at = '2026-12-10T00:00:00.000Z'
  return {
    id: 'dec_1',
    number: 1,
    question: 'Ship it?',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: 'ask_1',
    batchId: null,
    sentAt: at,
    settlement: null,
    history: [],
    retired: false,
    createdAt: at,
    updatedAt: at
  }
}

describe('one-off runs on the workstream service', () => {
  let root: string
  let service: WorkstreamService
  let launches: number
  let removals: number
  let applied: { membersAtApply: string[]; startStageId: string | null | undefined }[]
  let withdrawnAsks: string[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-one-off-'))
    launches = 0
    removals = 0
    applied = []
    withdrawnAsks = []
    const ports = testPorts(root, {
      launchOrchestrator: () => {
        launches += 1
        return Promise.resolve()
      },
      removeMember: () => {
        removals += 1
        return Promise.resolve()
      }
    })
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports
    })
    registerWorkstreamLifecyclePipelineHooks(ports, {
      onPipelineApplyOnCreate: (workstreamId, _pipelineId, startStageId) => {
        applied.push({
          membersAtApply: service.get(workstreamId).workstream.members.map((m) => m.workspaceKey),
          startStageId
        })
        return Promise.resolve()
      },
      onDecisionsWithdrawn: (_workstream, withdrawn) => {
        withdrawnAsks.push(...withdrawn.flatMap((entry) => (entry.askId ? [entry.askId] : [])))
      }
    })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('attaches the member before the pipeline opens, turns the liaison off and names the run', async () => {
    const run = await service.oneOff.create(oneOffInput({ startStageId: 'review' }))

    expect(run.name).toBe('fix-login-redirect · Bug')
    expect(run.settings.liaisonEnabled).toBe(false)
    expect(run.liaison).toBeUndefined()
    expect(run.members).toMatchObject([{ workspaceKey: WEB, ownership: 'attached' }])
    expect(applied).toEqual([{ membersAtApply: [WEB], startStageId: 'review' }])
    expect(run.oneOff).toMatchObject({
      workspaceKey: WEB,
      hostId: 'local',
      workspaceLabel: 'fix-login-redirect',
      goal: 'Fix the login redirect loop',
      startedBy: { kind: 'user' },
      outcome: null,
      prUrl: null
    })
    expect(launches).toBe(1)
  })

  it('rolls the run back and reports unavailable when the orchestrator fails to launch', async () => {
    const failingPorts = testPorts(root, {
      launchOrchestrator: () => Promise.reject(new Error('no agent binary'))
    })
    const failing = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'failing-profile', 'workstreams')),
      ports: failingPorts
    })
    registerWorkstreamLifecyclePipelineHooks(failingPorts, {
      onPipelineApplyOnCreate: () => Promise.resolve()
    })

    await expect(failing.oneOff.create(oneOffInput())).rejects.toMatchObject({
      reason: 'one_off_orchestrator_unavailable',
      message: expect.stringContaining('no agent binary')
    })
    expect(await failing.list({})).toHaveLength(0)
    expect(failing.oneOff.activeFor({ hostId: 'local', workspaceKey: WEB })).toBeNull()
  })

  it('does not launch an orchestrator for a run whose pipeline completed during create', async () => {
    const completingPorts = testPorts(root, {
      launchOrchestrator: () => {
        launches += 1
        return Promise.resolve()
      }
    })
    const completing = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'completing-profile', 'workstreams')),
      ports: completingPorts
    })
    registerWorkstreamLifecyclePipelineHooks(completingPorts, {
      onPipelineApplyOnCreate: async (workstreamId) => {
        await completing.mutate(workstreamId, (draft) => {
          draft.pipelineRun = {
            id: 'run_p1',
            pipelineId: 'bug',
            definition: { id: 'bug', name: 'Bug', description: '', defaultFor: [], stages: [] },
            status: 'completed',
            currentStageId: null,
            stages: {},
            orchestratorUnresponsiveSince: null,
            rewakeSentAt: null,
            appliedAt: '2026-12-10T00:00:00.000Z',
            updatedAt: '2026-12-10T00:00:00.000Z'
          }
        })
        completing.oneOff.archiveWhenFinished(workstreamId)
      }
    })
    launches = 0

    const run = await completing.oneOff.create(oneOffInput())

    expect(launches).toBe(0)
    expect(completing.get(run.id).workstream.archivedAt).not.toBeNull()
    expect(completing.get(run.id).workstream.oneOff?.outcome).toBe('finished')
  })

  it('refuses a second run on a worktree that already has an active one', async () => {
    const first = await service.oneOff.create(oneOffInput())

    await expect(
      service.oneOff.create(oneOffInput({ pipelineId: 'feature' }))
    ).rejects.toMatchObject({
      reason: 'one_off_run_active',
      data: { workstreamId: first.id }
    })
    expect(await service.list({})).toHaveLength(1)
  })

  it('refuses a worktree that belongs to an ordinary workstream', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(ordinary.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    await expect(service.oneOff.create(oneOffInput())).rejects.toMatchObject({
      reason: 'workspace_in_other_workstream',
      data: { workstreamId: ordinary.id }
    })
    expect(await service.list({})).toHaveLength(1)
  })

  it('allows a new run once the previous one has ended', async () => {
    const first = await service.oneOff.create(oneOffInput())
    await service.oneOff.archive(first.id, 'stopped')

    const second = await service.oneOff.create(oneOffInput())

    expect(second.id).not.toBe(first.id)
    expect(second.members.map((member) => member.workspaceKey)).toEqual([WEB])
  })

  it('archives with outcome finished when the pipeline completes', async () => {
    const run = await service.oneOff.create(oneOffInput())

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    expect(service.get(run.id).workstream.oneOff?.outcome).toBe('finished')
  })

  it('leaves an ordinary workstream alone when a pipeline completes on it', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })

    service.oneOff.archiveWhenFinished(ordinary.id)
    await Promise.resolve()

    expect(service.get(ordinary.id).workstream.archivedAt).toBeNull()
  })

  it('archives with outcome stopped, and archiving again changes nothing', async () => {
    const run = await service.oneOff.create(oneOffInput())

    const stopped = await service.oneOff.archive(run.id, 'stopped')
    const again = await service.oneOff.archive(run.id, 'finished')

    expect(stopped.archivedAt).not.toBeNull()
    expect(stopped.oneOff?.outcome).toBe('stopped')
    expect(again.archivedAt).toBe(stopped.archivedAt)
    expect(again.oneOff?.outcome).toBe('stopped')
  })

  it('refuses to archive an ordinary workstream as a one-off', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })

    await expect(service.oneOff.archive(ordinary.id, 'stopped')).rejects.toMatchObject({
      reason: 'not_one_off'
    })
  })

  it('archives with outcome worktree-removed when the worktree is deleted', async () => {
    const run = await service.oneOff.create(oneOffInput())

    await service.noteWorktreeRemoved(WEB_WORKTREE_ID)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    const archived = service.get(run.id).workstream
    expect(archived.oneOff?.outcome).toBe('worktree-removed')
    expect(archived.members).toEqual([])
  })

  it('keeps the attached member and never removes the worktree on archive', async () => {
    const run = await service.oneOff.create(oneOffInput())

    const archived = await service.oneOff.archive(run.id, 'finished')

    expect(archived.members.map((member) => member.workspaceKey)).toEqual([WEB])
    expect(removals).toBe(0)
  })

  it('withdraws open decisions in the archive commit', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.decisions = [openDecision()]
    })

    const archived = await service.oneOff.archive(run.id, 'stopped')

    expect(archived.decisions?.[0]).toMatchObject({
      state: 'settled',
      retired: true,
      askId: null,
      settlement: { withdrawn: true }
    })
    expect(withdrawnAsks).toEqual(['ask_1'])
  })

  it('lists one-offs with their run info in the service summaries', async () => {
    const run = await service.oneOff.create(oneOffInput())

    const [summary] = await service.list({})

    expect(summary?.id).toBe(run.id)
    expect(summary?.oneOff?.workspaceKey).toBe(WEB)
  })
})

describe('one-off runs started by a workflow step', () => {
  const origin: WorkflowOrigin = {
    stepKey: 'wfr_1/fix',
    attempt: 1,
    lineage: { runId: 'wfr_1', stepId: 'fix', depth: 1 }
  }
  const pinned = bugFixDefinition({ stages: [makeStage({ id: 'fix', name: 'Fix' })] })
  const workflowInput = () =>
    oneOffInput({
      origin,
      pinnedDefinition: pinned,
      pipelineId: pinned.id,
      startedBy: { kind: 'workflow', workflowName: 'Hot bugs', runId: 'wfr_1', label: 'Hot bugs' }
    })
  let root: string
  let service: WorkstreamService
  let launches: string[]
  let live: Set<string>
  let failLaunch: boolean
  let stuck: boolean
  let libraryReads: number
  let removedHomes: string[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-workflow-one-off-'))
    launches = []
    live = new Set()
    failLaunch = false
    stuck = false
    libraryReads = 0
    removedHomes = []
    const ports = testPorts(root, {
      launchOrchestrator: ({ sessionId }) => {
        launches.push(sessionId)
        live.add(sessionId)
        return failLaunch ? Promise.reject(new Error('lost the reply')) : Promise.resolve()
      },
      stopOrchestrator: (sessionId) => {
        if (!stuck) {
          live.delete(sessionId)
        }
        return Promise.resolve()
      },
      isSessionLive: (sessionId) => Promise.resolve(live.has(sessionId)),
      removeFolderWorkspace: (id) => {
        removedHomes.push(id)
        return Promise.resolve()
      }
    })
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports
    })
    registerWorkstreamLifecyclePipelineHooks(
      ports,
      createPipelineCreateHooks({
        getEntry: () => {
          libraryReads += 1
          return Promise.reject(new Error('the library entry is gone'))
        },
        apply: async (workstreamId, _params, definition) => {
          if (!definition) {
            throw new Error('expected a pinned definition')
          }
          await service.mutate(workstreamId, (draft) => {
            draft.pipelineRun = createPipelineRunRecord({
              runId: 'prun_1',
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

  it('returns the first run for a second create with the same step key', async () => {
    const first = await service.oneOff.create(workflowInput())
    const second = await service.oneOff.create(workflowInput())

    expect(second.id).toBe(first.id)
    expect(launches).toHaveLength(1)
    expect(first.origin).toEqual(origin)
    expect(first.oneOff?.startedBy).toMatchObject({ kind: 'workflow', runId: 'wfr_1' })
    expect(service.oneOff.findByOrigin(origin.stepKey)?.id).toBe(first.id)
  })

  it('refuses an invalid pinned definition before creating anything', async () => {
    await expect(
      service.oneOff.create({ ...workflowInput(), pinnedDefinition: { ...pinned, stages: [] } })
    ).rejects.toMatchObject({ reason: 'pipeline_invalid' })

    expect(service.oneOff.provisioningFor(origin.stepKey)).toBeNull()
    expect(await service.list({})).toEqual([])
  })

  it('applies the pinned definition without reading the library', async () => {
    const run = await service.oneOff.create(workflowInput())

    expect(libraryReads).toBe(0)
    expect(run.pipelineRun?.definition.stages.map((stage) => stage.id)).toEqual(
      pinned.stages.map((stage) => stage.id)
    )
  })

  it('finishes a run whose launch threw on the same record, adopting the session that started', async () => {
    failLaunch = true
    await expect(service.oneOff.create(workflowInput())).rejects.toThrow('did not start')
    const half = service.oneOff.findByOrigin(origin.stepKey)
    expect(half?.orchestrator.state).toBe('stopped')
    if (!half) {
      throw new Error('expected the half-made run to be kept')
    }
    failLaunch = false

    const resumed = await service.oneOff.resumeCreate(half.id, pinned)

    expect(resumed.id).toBe(half.id)
    expect(resumed.orchestrator.state).toBe('running')
    expect(launches).toHaveLength(1)
  })

  it('launches again only when the runtime proves the first session never started', async () => {
    failLaunch = true
    await expect(service.oneOff.create(workflowInput())).rejects.toThrow()
    const half = service.oneOff.findByOrigin(origin.stepKey)
    if (!half) {
      throw new Error('expected the half-made run to be kept')
    }
    failLaunch = false
    live.clear()

    await service.oneOff.resumeCreate(half.id, pinned)

    expect(launches).toHaveLength(2)
  })

  it('abandons a half-made run only once everything it started is proven gone', async () => {
    failLaunch = true
    await expect(service.oneOff.create(workflowInput())).rejects.toThrow()
    const half = service.oneOff.findByOrigin(origin.stepKey)
    if (!half) {
      throw new Error('expected the half-made run to be kept')
    }

    stuck = true
    const unproven = await service.oneOff.abandonCreate(half.id)
    expect(unproven.proven).toBe(false)
    expect(unproven.remaining).toEqual(['the orchestrator session'])
    expect(service.get(half.id).workstream.archivedAt).toBeNull()
    expect(existsSync(half.home.folderPath)).toBe(true)

    stuck = false
    const proven = await service.oneOff.abandonCreate(half.id)
    expect(proven).toEqual({ proven: true, remaining: [] })
    expect(() => service.get(half.id)).toThrow()
    expect(existsSync(half.home.folderPath)).toBe(false)
    expect(removedHomes).toEqual(['fw-1'])
    expect(service.oneOff.findByOrigin(origin.stepKey)).toBeNull()
  })
})
