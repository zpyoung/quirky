import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  MemberGateCheckResult,
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { makeStage } from './pipeline-test-fixtures'
import { createEmptyStageState } from './pipeline-stage-helpers'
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

const PR_URL = 'https://github.com/example/repo/pull/948'

function gateResult(
  status: MemberGateCheckResult['status'],
  summary: string
): MemberGateCheckResult {
  return { memberKey: WEB, hostId: 'local', status, summary, outputTail: null }
}

function stageState(
  stageId: string,
  status: StageRunState['status'],
  gateResults: MemberGateCheckResult[] = []
): StageRunState {
  const state = createEmptyStageState(stageId)
  state.status = status
  state.gateResults = gateResults
  if (status === 'passed') {
    state.passedBy = 'gate'
  }
  return state
}

function completedRun(stages: PipelineStage[], states: Record<string, StageRunState>): PipelineRun {
  return {
    id: 'run_p1',
    pipelineId: 'bug',
    definition: { id: 'bug', name: 'Bug', description: '', defaultFor: [], stages },
    status: 'completed',
    currentStageId: null,
    stages: states,
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z'
  }
}

function fixStage(): PipelineStage {
  return makeStage({
    id: 'fix',
    name: 'Fix',
    gate: { kind: 'evidence', check: 'tests-pass', timeoutSeconds: 60, attempts: 1 }
  })
}

function draftPrStage(): PipelineStage {
  return makeStage({
    id: 'draft-pr',
    name: 'Draft PR',
    gate: { kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 120, attempts: 3 }
  })
}

function prGateResult(): MemberGateCheckResult {
  return gateResult('passed', `Draft review #948 is open (${PR_URL}).`)
}

/** A completed run that ended on its final Draft PR stage, in the shape the given gate left it. */
function draftPrCompletedRun(
  status: StageRunState['status'],
  gateResults: MemberGateCheckResult[]
): PipelineRun {
  return completedRun([fixStage(), draftPrStage()], {
    fix: stageState('fix', 'passed', [gateResult('passed', 'Tests passed.')]),
    'draft-pr': stageState('draft-pr', status, gateResults)
  })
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

  it('launches the retained orchestrator when the pipeline ends on a draft PR during create', async () => {
    const prompts: string[] = []
    const retainedPorts = testPorts(root, {
      launchOrchestrator: (args) => {
        launches += 1
        prompts.push(args.prompt)
        return Promise.resolve()
      }
    })
    const retained = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'retained-profile', 'workstreams')),
      ports: retainedPorts
    })
    registerWorkstreamLifecyclePipelineHooks(retainedPorts, {
      onPipelineApplyOnCreate: async (workstreamId) => {
        await retained.mutate(workstreamId, (draft) => {
          draft.pipelineRun = draftPrCompletedRun('passed', [prGateResult()])
        })
        retained.oneOff.archiveWhenFinished(workstreamId)
      }
    })
    launches = 0

    const run = await retained.oneOff.create(oneOffInput())

    expect(launches).toBe(1)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain(PR_URL)
    expect(prompts[0]).toContain('watch its checks')
    expect(prompts[0]).toContain('never merging it')
    await vi.waitFor(() =>
      expect(
        retained.get(run.id).workstream.activity.some((entry) => entry.kind === 'pr-opened')
      ).toBe(true)
    )
    const kept = retained.get(run.id).workstream
    expect(kept.archivedAt).toBeNull()
    expect(kept.oneOff?.outcome).toBeNull()
    expect(kept.oneOff?.prUrl).toBe(PR_URL)
    expect(kept.orchestrator.state).toBe('running')
    expect(retained.oneOff.draftPrHandoff(run.id)).toEqual({
      stageId: 'draft-pr',
      prUrl: PR_URL
    })

    const stopped = await retained.oneOff.archive(run.id, 'stopped')

    expect(stopped.archivedAt).not.toBeNull()
    expect(stopped.oneOff?.outcome).toBe('stopped')
    expect(stopped.oneOff?.prUrl).toBe(PR_URL)
    expect(retained.oneOff.draftPrHandoff(run.id)).toBeNull()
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

  it('retains the run when the pipeline ends on a draft PR whose checks have not run', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = draftPrCompletedRun('passed', [prGateResult()])
    })

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() =>
      expect(
        service.get(run.id).workstream.activity.some((entry) => entry.kind === 'pr-opened')
      ).toBe(true)
    )
    const retained = service.get(run.id).workstream
    expect(retained.archivedAt).toBeNull()
    expect(retained.oneOff?.outcome).toBeNull()
    expect(retained.oneOff?.prUrl).toBe(PR_URL)
    expect(retained.pipelineRun?.status).toBe('completed')
    expect(retained.orchestrator.state).not.toBe('stopped')
    expect(retained.activity.find((entry) => entry.kind === 'pr-opened')?.summary).toContain(
      'does not mark it ready or merge it'
    )
  })

  it('retains a draft-PR run across a restart without recording the handoff twice', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = draftPrCompletedRun('passed', [prGateResult()])
    })
    service.oneOff.archiveWhenFinished(run.id)
    await vi.waitFor(() =>
      expect(
        service.get(run.id).workstream.activity.some((entry) => entry.kind === 'pr-opened')
      ).toBe(true)
    )
    const handedOffAt = service.get(run.id).workstream.updatedAt

    const restarted = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root)
    })
    restarted.oneOff.archiveWhenFinished(run.id)
    await vi.waitFor(() => expect(restarted.get(run.id).workstream.updatedAt).not.toBe(handedOffAt))

    const after = restarted.get(run.id).workstream
    expect(after.archivedAt).toBeNull()
    expect(after.oneOff?.outcome).toBeNull()
    expect(after.activity.filter((entry) => entry.kind === 'pr-opened')).toHaveLength(1)
  })

  it('archives a retained draft-PR run on an explicit stop, keeping its PR url', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = draftPrCompletedRun('passed', [prGateResult()])
    })
    service.oneOff.archiveWhenFinished(run.id)
    await vi.waitFor(() =>
      expect(
        service.get(run.id).workstream.activity.some((entry) => entry.kind === 'pr-opened')
      ).toBe(true)
    )

    const stopped = await service.oneOff.archive(run.id, 'stopped')

    expect(stopped.archivedAt).not.toBeNull()
    expect(stopped.oneOff?.outcome).toBe('stopped')
    expect(stopped.oneOff?.prUrl).toBe(PR_URL)
  })

  it('archives a completed run whose final stage is not a Draft PR', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = completedRun([fixStage()], {
        fix: stageState('fix', 'passed', [gateResult('passed', 'Tests passed.')])
      })
    })

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    expect(service.get(run.id).workstream.oneOff?.outcome).toBe('finished')
  })

  it('archives a run whose final Draft PR stage was skipped', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = draftPrCompletedRun('skipped', [])
    })

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    const archived = service.get(run.id).workstream
    expect(archived.oneOff?.outcome).toBe('finished')
    expect(archived.oneOff?.prUrl).toBeNull()
  })

  it('archives a run whose Draft PR check was not applicable, as on a folder workspace', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = draftPrCompletedRun('passed', [
        gateResult('not-applicable', 'Draft PR check is not applicable to folder workspaces.')
      ])
    })

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    expect(service.get(run.id).workstream.oneOff?.outcome).toBe('finished')
  })

  it('archives when a later stage already ran after the Draft PR opened', async () => {
    const run = await service.oneOff.create(oneOffInput())
    await service.mutate(run.id, (draft) => {
      draft.pipelineRun = completedRun(
        [
          draftPrStage(),
          makeStage({
            id: 'ci',
            name: 'CI',
            gate: { kind: 'evidence', check: 'tests-pass', timeoutSeconds: 60, attempts: 1 }
          })
        ],
        {
          'draft-pr': stageState('draft-pr', 'passed', [prGateResult()]),
          ci: stageState('ci', 'passed', [gateResult('passed', 'Checks passed.')])
        }
      )
    })

    service.oneOff.archiveWhenFinished(run.id)

    await vi.waitFor(() => expect(service.get(run.id).workstream.archivedAt).not.toBeNull())
    const archived = service.get(run.id).workstream
    expect(archived.oneOff?.outcome).toBe('finished')
    expect(archived.oneOff?.prUrl).toBe(PR_URL)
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
