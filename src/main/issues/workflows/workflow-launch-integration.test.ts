import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bugFixDefinition, makeStage } from '../../fork-workstreams/pipeline-test-fixtures'
import type { WorkflowRunSummary } from '../../../shared/issues/workflows/workflow-run-types'
import type {
  WorkflowDefinition,
  WorkflowStep
} from '../../../shared/issues/workflows/workflow-types'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../../runtime/orchestration/workstream-worker-hooks'
import {
  createWorkerWorktree,
  resolveWorkstreamWorkerBase
} from '../../runtime/rpc/methods/orchestration/worker/worker-worktree-creation'
import { HUMAN } from '../issues-fixtures'
import { hotBugs, pipelineEntry } from './workflow-engine-fixtures'
import { realAdapterHarness, type RealAdapterHarness } from './workflow-registration-test-harness'

let r: RealAdapterHarness

beforeEach(() => {
  r = realAdapterHarness()
})

afterEach(() => {
  r.dispose()
})

const auto = (overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition =>
  hotBugs({ approval: 'auto', ...overrides })

function single(step: WorkflowStep): Partial<WorkflowDefinition> {
  return { steps: { fix: step } }
}

const NEW_WORKSTREAM = single({
  type: 'action',
  action: 'new_workstream',
  pipeline: 'bug-fix',
  done: 'end',
  failed: 'end'
})
const HAND_TO_BOT = single({
  type: 'action',
  action: 'hand_to_bot',
  bot: 'scout',
  done: 'end',
  failed: 'end'
})

async function urgent(title = 'Lock leak'): Promise<{ run: WorkflowRunSummary }> {
  const issue = await r.h.fileIssue(title, { priority: 'urgent' })
  await r.h.settle()
  return { run: r.h.runOf(issue.id) }
}

const keyOf = (run: WorkflowRunSummary, stepId = 'fix'): string => `${run.id}/${stepId}`
const lineageOf = (run: WorkflowRunSummary, stepId = 'fix') => ({
  runId: run.id,
  stepId,
  depth: 1
})
const stepOf = (run: WorkflowRunSummary) => r.h.detail(run.id).steps[0]
const oneOffOf = (run: WorkflowRunSummary) => {
  const record = r.workstreams.oneOff.findByOrigin(keyOf(run))
  if (!record) {
    throw new Error('expected a one-off run for the step')
  }
  return record
}
const workstreamOf = (run: WorkflowRunSummary) => {
  const record = r.workstreams.workflow.findByOrigin(keyOf(run))
  if (!record) {
    throw new Error('expected a workstream for the step')
  }
  return record
}
/** Starts a worker the way the orchestrator does, in a repo, and returns the base its worktree is created from. */
async function workerWorktreeBase(
  runId: string,
  repoId: string,
  askedFor?: string
): Promise<string | undefined> {
  const hooks = getWorkstreamWorkerHooks()
  setWorkstreamWorkerHooks(r.workstreams.workerHooks())
  try {
    const bases: (string | undefined)[] = []
    const runtime = {
      showRepo: async () => ({ id: repoId }),
      listManagedWorktrees: async () => ({ worktrees: [] }),
      listRetiredWorktreeNames: async () => ({
        retiredNamesByRepo: {},
        retiredNameTiersByRepo: {}
      }),
      createManagedWorktree: async (request: { baseBranch?: string }) => {
        bases.push(request.baseBranch)
        return { worktree: { id: `${repoId}::/worktrees/w`, displayName: 'w' } }
      },
      listTerminals: async () => ({ terminals: [] })
    }
    const db = {
      getDispatchContextById: () => ({ run_id: runId }),
      recordWorkerStage: () => undefined
    }
    const workerBase = await resolveWorkstreamWorkerBase({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only the methods faked above.
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only the dispatch's run.
      db: db as never,
      dispatchId: 'ctx_1',
      repoSelector: `id:${repoId}`
    })
    await createWorkerWorktree({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only the methods faked above.
      runtime: runtime as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam records only worker stages.
      db: db as never,
      dispatchId: 'ctx_1',
      source: { repoSelector: `id:${repoId}`, parentWorktreeId: undefined },
      params: { name: 'w', from: 'term_coord', ...(askedFor ? { baseBranch: askedFor } : {}) },
      ...(workerBase ? { workerBase } : {}),
      agent: 'codex',
      withAgentTerminal: false,
      effects: []
    })
    return bases[0]
  } finally {
    setWorkstreamWorkerHooks(hooks)
  }
}

const workstreamFolders = (): string[] => readdirSync(join(r.root, 'quirky', 'workstreams'))

/** A recovery pass, with the slot checked on both sides of it. */
async function recover(): Promise<void> {
  expect(r.slots()).toBe(1)
  await r.h.engine.tick()
  expect(r.slots()).toBe(1)
}

describe('worktree run', () => {
  it('creates the worktree and the one-off run, each carrying the step identity', async () => {
    r.h.saveWorkflow(auto())

    const { run } = await urgent()

    expect(r.h.detail(run.id).state).toBe('active')
    const record = oneOffOf(run)
    expect(record.origin).toMatchObject({ stepKey: keyOf(run), attempt: 1 })
    expect(record.oneOff?.startedBy).toMatchObject({ kind: 'workflow', runId: run.id })
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(r.calls.worktreesCreated[0]).toMatch(/^zpyoung\/qrk-\d+-[0-9a-f]{10}$/)
    expect(r.calls.libraryReads).toBe(0)
    expect(stepOf(run).resource).toMatchObject({ kind: 'one-off', workstreamId: record.id })
  })

  it('recovers from a crash before anything was created by launching once', async () => {
    r.h.saveWorkflow(auto())
    r.faults.worktreeCreate = 'before'
    const { run } = await urgent()
    expect(stepOf(run).state).toBe('reconciling')
    expect(r.workstreams.oneOff.findByOrigin(keyOf(run))).toBeNull()

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(await r.workstreams.list({})).toHaveLength(1)
  })

  it('recovers from a crash after the worktree was made by starting the one-off on it', async () => {
    r.h.saveWorkflow(auto())
    r.faults.fetchTracker = true
    const { run } = await urgent()
    expect(stepOf(run).state).toBe('reconciling')
    expect(r.calls.worktreesCreated).toHaveLength(1)

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(oneOffOf(run).oneOff?.workspaceKey).toBe(`worktree:${r.worktrees[0].id}`)
  })

  it('adopts an orchestrator that started before running was committed instead of launching twice', async () => {
    r.h.saveWorkflow(auto())
    r.faults.orchestratorLaunch = 'after'
    const { run } = await urgent()
    expect(stepOf(run).state).toBe('reconciling')
    expect(oneOffOf(run).orchestrator.state).toBe('stopped')

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(oneOffOf(run).orchestrator.state).toBe('running')
    expect(r.calls.orchestratorSessions).toHaveLength(1)
  })

  it('launches the orchestrator once when the runtime proves the first launch never started', async () => {
    r.h.saveWorkflow(auto())
    r.faults.orchestratorLaunch = 'before'
    const { run } = await urgent()
    expect(oneOffOf(run).orchestrator.state).toBe('stopped')
    expect(r.calls.orchestratorSessions).toHaveLength(0)

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.orchestratorSessions).toHaveLength(1)
  })

  it.each(['edited', 'deleted'] as const)(
    'launches the pinned pipeline after the live one was %s',
    async (change) => {
      r.h.saveWorkflow(auto())
      r.faults.worktreeCreate = 'before'
      const { run } = await urgent()
      expect(stepOf(run).state).toBe('reconciling')

      if (change === 'edited') {
        r.h.changePipeline(
          pipelineEntry(bugFixDefinition({ stages: [makeStage({ id: 'other', name: 'Other' })] }))
        )
      } else {
        r.h.library.length = 0
      }
      await recover()

      expect(r.h.detail(run.id).state).toBe('active')
      expect(oneOffOf(run).pipelineRun?.definition.stages.map((stage) => stage.id)).toEqual(['fix'])
      expect(r.calls.libraryReads).toBe(0)
    }
  )

  it('keeps the step on a record that ended while it was reconciling, and starts nothing new', async () => {
    r.h.saveWorkflow(auto())
    r.faults.orchestratorLaunch = 'before'
    const { run } = await urgent()
    await r.workstreams.oneOff.archive(oneOffOf(run).id, 'stopped')

    await r.h.engine.tick()

    expect(r.h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { stepId: 'fix', reason: 'the run was stopped' }
    })
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(await r.workstreams.list({ archived: true })).toHaveLength(1)
    expect(r.slots()).toBe(0)
  })

  it('names a different branch for two runs started together and for two steps of one run', async () => {
    r.h.saveWorkflow(auto({ maxActive: 2 }))
    await urgent('First')
    await urgent('Second')
    expect(new Set(r.calls.worktreesCreated).size).toBe(2)

    const twoSteps = auto({
      id: 'two-steps',
      name: 'Two steps',
      trigger: { ...auto().trigger, match: { kind: ['bug'], labelsAny: ['two'] } },
      start: 'first',
      steps: {
        first: { type: 'action', action: 'worktree_run', pipeline: 'bug-fix', done: 'second' },
        second: { type: 'action', action: 'worktree_run', pipeline: 'bug-fix', done: 'end' }
      }
    })
    r.h.saveWorkflow(twoSteps)
    const issue = await r.h.fileIssue('Two steps', { priority: 'low', labels: ['two'] })
    await r.h.settle()
    const run = r.h.runOf(issue.id)
    const firstRecord = r.workstreams.oneOff.findByOrigin(keyOf(run, 'first'))
    if (!firstRecord) {
      throw new Error('expected the first step to launch')
    }
    await r.workstreams.oneOff.archive(firstRecord.id, 'finished')
    await r.h.settle()

    expect(r.workstreams.oneOff.findByOrigin(keyOf(run, 'second'))).not.toBeNull()
    expect(new Set(r.calls.worktreesCreated).size).toBe(4)
  })
})

describe('new workstream', () => {
  const flow = () => auto(NEW_WORKSTREAM)

  it('stores the approved base on the workstream so its workers branch from it', async () => {
    r.h.saveWorkflow(flow())

    const { run } = await urgent()

    const record = workstreamOf(run)
    expect(stepOf(run).plan?.baseRef).toBe('main')
    expect(r.workstreams.workflow.workerBaseFor(record.id, 'repo-quirky')).toBe('main')
    expect(r.workstreams.workflow.workerBaseFor(record.id, 'repo-other')).toBeNull()
    expect(await workerWorktreeBase(record.runId, 'repo-quirky', 'origin/dev')).toBe('main')
    expect(await workerWorktreeBase(record.runId, 'repo-other', 'origin/dev')).toBe('origin/dev')
    expect(record.origin?.lineage).toMatchObject({ runId: run.id, stepId: 'fix' })
  })

  it('finds the folder, home workspace and run a cut-short create made, and makes each once', async () => {
    r.h.saveWorkflow(flow())
    r.faults.ensureProjectGroup = true
    const { run } = await urgent()
    expect(stepOf(run).state).toBe('reconciling')
    expect(r.workstreams.workflow.provisioningFor(keyOf(run))).not.toBeNull()

    r.faults.createRun = true
    await recover()
    expect(stepOf(run).state).toBe('reconciling')

    r.store.failNextSave = true
    await recover()
    expect(stepOf(run).state).toBe('reconciling')

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(workstreamFolders()).toEqual([workstreamOf(run).slug])
    expect(r.calls.folderWorkspaces).toHaveLength(1)
    expect(r.calls.runs.size).toBe(1)
    expect(r.calls.orchestratorSessions).toHaveLength(1)
    expect(r.workstreams.workflow.provisioningFor(keyOf(run))).toBeNull()
  })

  it('continues from an identity chosen before any effect, using its ids and folder', async () => {
    r.h.saveWorkflow(hotBugs(NEW_WORKSTREAM))
    const { run } = await urgent()
    const entry = {
      stepKey: keyOf(run),
      attempt: 1,
      workstreamId: 'ws_chosen',
      slug: 'chosen-folder',
      folderPath: join(r.root, 'quirky', 'workstreams', 'chosen-folder'),
      orchestratorSessionId: 'claude_session_chosen',
      createdAt: new Date().toISOString(),
      name: 'QRK-1 Lock leak',
      workspaceKey: null
    }
    await r.journal.begin(entry)
    expect(await r.launchers.newWorkstream.find(keyOf(run))).toMatchObject({ state: 'incomplete' })

    await r.h.approve(run.id)

    expect(workstreamOf(run)).toMatchObject({ id: 'ws_chosen', slug: 'chosen-folder' })
    expect(workstreamFolders()).toEqual(['chosen-folder'])
    expect(r.calls.orchestratorSessions).toEqual(['claude_session_chosen'])
    expect(r.journal.find(keyOf(run))).toBeNull()
  })

  it('finishes a record whose journal entry was not removed before the crash', async () => {
    r.h.saveWorkflow(flow())
    r.faults.orchestratorLaunch = 'before'
    const { run } = await urgent()
    const record = workstreamOf(run)
    await r.journal.begin({
      stepKey: keyOf(run),
      attempt: 1,
      workstreamId: record.id,
      slug: record.slug,
      folderPath: record.home.folderPath,
      orchestratorSessionId: record.orchestrator.agentSessionId ?? '',
      createdAt: record.createdAt,
      name: record.name,
      workspaceKey: null
    })

    await recover()

    expect(r.journal.find(keyOf(run))).toBeNull()
    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.orchestratorSessions).toHaveLength(1)
  })

  it('applies the pipeline and attaches on the same record when only that was left', async () => {
    r.h.saveWorkflow(flow())
    r.faults.applyPipeline = true
    const { run } = await urgent()
    expect(workstreamOf(run).pipelineRun ?? null).toBeNull()

    await recover()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(workstreamOf(run).pipelineRun?.definition.id).toBe('bug-fix')
    expect(r.calls.applied).toBe(1)
    expect(r.calls.orchestratorSessions).toHaveLength(1)
    expect(await r.workstreams.list({})).toHaveLength(1)
  })

  it('adopts a workstream that was fully created but never acknowledged', async () => {
    r.h.saveWorkflow(hotBugs(NEW_WORKSTREAM))
    const { run } = await urgent()
    const made = await r.workstreams.create({
      name: 'QRK-1 Lock leak',
      orchestratorAgent: 'claude',
      pipelineId: 'bug-fix',
      pinnedDefinition: bugFixDefinition({ stages: [makeStage({ id: 'fix', name: 'Fix' })] }),
      origin: { stepKey: keyOf(run), attempt: 1, lineage: lineageOf(run) }
    })

    await r.h.approve(run.id)

    expect(r.h.detail(run.id).state).toBe('active')
    expect(stepOf(run).resource).toMatchObject({ kind: 'workstream', workstreamId: made.id })
    expect(await r.workstreams.list({})).toHaveLength(1)
    expect(r.calls.orchestratorSessions).toHaveLength(1)
  })

  it('reopens the same workstream for a Retry after its end was recorded', async () => {
    r.h.saveWorkflow(flow())
    const { run } = await urgent()
    const first = workstreamOf(run)
    await r.workstreams.closeCommit(first.id, { removeWorkspaceKeys: [] })
    await r.h.settle()
    expect(r.h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { reason: 'the workstream was archived' }
    })

    await r.h.engine.retry({ runId: run.id }, HUMAN)
    await r.h.settle()

    const second = workstreamOf(run)
    expect(second.id).toBe(first.id)
    expect(second.archivedAt).toBeNull()
    expect(second.origin?.attempt).toBe(2)
    expect(r.calls.applied).toBe(2)
    expect(r.h.detail(run.id).state).toBe('active')
  })
})

describe('feed workstream', () => {
  async function targetWorkstream() {
    const target = await r.workstreams.create({ name: 'Test gaps', orchestratorAgent: 'claude' })
    r.h.validation.workstreams = [{ id: target.id }]
    return target
  }
  const feeding = (workstream: string) =>
    single({ type: 'action', action: 'feed_workstream', workstream, done: 'end', failed: 'end' })

  it('adds one todo carrying the step identity once approved, and ends when it is done', async () => {
    const target = await targetWorkstream()
    r.h.saveWorkflow(hotBugs(feeding(target.id)))
    const { run } = await urgent()
    expect(r.workstreams.get(target.id).workstream.todos).toEqual([])

    await r.h.approve(run.id)

    const todos = r.workstreams.get(target.id).workstream.todos
    expect(todos).toMatchObject([{ text: expect.stringContaining('Lock leak'), state: 'open' }])
    expect(todos[0].origin?.stepKey).toBe(keyOf(run))
    expect(r.h.detail(run.id).state).toBe('active')

    await r.workstreams.updateTodo(target.id, todos[0].id, { state: 'done' })
    await r.h.settle()
    expect(r.h.detail(run.id).state).toBe('done')
  })

  it('adopts a todo that was added but never acknowledged, adding no second one', async () => {
    const target = await targetWorkstream()
    r.h.saveWorkflow(hotBugs(feeding(target.id)))
    const { run } = await urgent()
    await r.workstreams.addTodo(target.id, {
      text: 'QRK-1 Lock leak',
      by: 'user',
      origin: { stepKey: keyOf(run), attempt: 1, lineage: lineageOf(run) }
    })

    await r.h.approve(run.id)

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.workstreams.get(target.id).workstream.todos).toHaveLength(1)
  })

  it('fails the step when the workstream is archived, and refuses a Retry while it stays archived', async () => {
    const target = await targetWorkstream()
    r.h.saveWorkflow(hotBugs(feeding(target.id)))
    const { run } = await urgent()
    await r.h.approve(run.id)
    await r.workstreams.closeCommit(target.id, { removeWorkspaceKeys: [] })
    await r.h.settle()
    expect(r.h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { reason: 'the workstream was archived' }
    })

    await r.h.engine.retry({ runId: run.id }, HUMAN)
    await r.h.settle()

    expect(r.h.detail(run.id)).toMatchObject({ state: 'failed' })
    expect(r.workstreams.get(target.id).workstream.todos).toHaveLength(1)
  })
})

describe('hand to bot', () => {
  const flow = () => auto(HAND_TO_BOT)
  const itemKey = (run: WorkflowRunSummary) => keyOf(run)
  const delivery = (run: WorkflowRunSummary) => {
    const [item] = r.bots.findItemsByExternalKey(itemKey(run))
    return item ? r.botStore.workflow.info(item.id)?.delivery : undefined
  }

  it('opens one item and delivers it in one chat', async () => {
    r.h.saveWorkflow(flow())

    const { run } = await urgent()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.bots.findItemsByExternalKey(itemKey(run))).toHaveLength(1)
    expect(r.calls.botSessions).toHaveLength(1)
    expect(delivery(run)?.state).toBe('delivered')
  })

  it('delivers an item that was opened but never sent, once', async () => {
    r.h.saveWorkflow(hotBugs(HAND_TO_BOT))
    const { run } = await urgent()
    const { item } = r.botStore.workflow.open({
      botId: 'scout',
      title: 'QRK-1 Lock leak',
      text: 'Look at it',
      externalKey: itemKey(run),
      attempt: 1,
      lineage: lineageOf(run)
    })

    await r.h.approve(run.id)

    expect(stepOf(run).resource).toMatchObject({ kind: 'bot-item', itemId: item.id })
    expect(r.calls.botSessions).toHaveLength(1)
    expect(r.bots.findItemsByExternalKey(itemKey(run))).toHaveLength(1)
  })

  it.each(['before', 'after'] as const)(
    'ends with one session when the launch stopped %s the session started',
    async (fault) => {
      r.h.saveWorkflow(flow())
      r.faults.botLaunch = fault
      const { run } = await urgent()
      expect(stepOf(run).state).toBe('reconciling')
      const minted = delivery(run)?.sessionId

      await recover()

      expect(r.h.detail(run.id).state).toBe('active')
      expect(r.calls.botSessions).toEqual([minted])
      expect(delivery(run)?.state).toBe('delivered')
    }
  )

  it('queues for a paused bot, holds the step as live, and delivers once on the drain', async () => {
    r.h.saveWorkflow(flow())
    r.bots.setPaused('scout', true)

    const { run } = await urgent()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(delivery(run)?.state).toBe('queued')
    expect(r.calls.botSessions).toEqual([])

    r.bots.setPaused('scout', false)
    await r.bots.flushSome('scout', 5)

    expect(r.calls.botSessions).toHaveLength(1)
    expect(delivery(run)?.state).toBe('delivered')
  })

  it('adopts an item that was delivered but never acknowledged', async () => {
    r.h.saveWorkflow(hotBugs(HAND_TO_BOT))
    const { run } = await urgent()
    const { item } = r.botStore.workflow.open({
      botId: 'scout',
      title: 'QRK-1 Lock leak',
      text: 'Look at it',
      externalKey: itemKey(run),
      attempt: 1,
      lineage: lineageOf(run)
    })
    await r.bots.deliverWorkflowItem(item.id)

    await r.h.approve(run.id)

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.botSessions).toHaveLength(1)
  })

  it('opens the next item for a Retry only after the first one closed', async () => {
    r.h.saveWorkflow(flow())
    const { run } = await urgent()
    const [first] = r.bots.findItemsByExternalKey(itemKey(run))
    await r.bots.closeItem(first.id, 'canceled', 'Not for me')
    await r.h.settle()
    expect(r.h.detail(run.id)).toMatchObject({ state: 'failed', failure: { reason: 'Not for me' } })

    await r.h.engine.retry({ runId: run.id }, HUMAN)
    await r.h.settle()

    const items = r.bots.findItemsByExternalKey(itemKey(run))
    expect(items.map((item) => item.status)).toEqual(['working', 'canceled'])
    expect(r.botStore.workflow.info(items[0].id)?.attempt).toBe(2)
    expect(r.calls.botSessions).toHaveLength(2)
  })
})

describe('a Retry', () => {
  it('reuses the worktree and replaces the one-off run only after its end is recorded', async () => {
    r.h.saveWorkflow(auto())
    const { run } = await urgent()
    const first = oneOffOf(run)
    await expect(r.h.engine.retry({ runId: run.id }, HUMAN)).rejects.toMatchObject({
      code: 'conflict'
    })

    await r.workstreams.oneOff.archive(first.id, 'stopped')
    await r.h.settle()
    await r.h.engine.retry({ runId: run.id }, HUMAN)
    await r.h.settle()

    const second = oneOffOf(run)
    expect(second.id).not.toBe(first.id)
    expect(second.origin?.attempt).toBe(2)
    expect(second.oneOff?.workspaceKey).toBe(first.oneOff?.workspaceKey)
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(r.h.detail(run.id).state).toBe('active')
    expect(
      r.h.detail(run.id).steps[0].attempts.map((attempt) => [attempt.attempt, attempt.outcome])
    ).toEqual([
      [1, 'failed'],
      [2, null]
    ])
  })
})

describe('giving up on a launch that began', () => {
  it('frees the slot only once the abandon is proven, and never on a guess', async () => {
    r.h.saveWorkflow(auto())
    r.faults.orchestratorLaunchFails = true
    const { run } = await urgent()
    expect(stepOf(run).state).toBe('reconciling')
    const kept = oneOffOf(run)

    await recover()
    await recover()
    r.faults.probeFails = true
    await recover()
    expect(stepOf(run).state).toBe('reconciling')
    expect(r.workstreams.get(kept.id).workstream.archivedAt).toBeNull()
    expect(r.slots()).toBe(1)

    r.faults.probeFails = false
    await r.h.engine.tick()

    expect(r.h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { stepId: 'fix', reason: "Couldn't start the run" }
    })
    expect(r.slots()).toBe(0)
    expect(r.workstreams.oneOff.findByOrigin(keyOf(run))).toBeNull()
  })

  it('does nothing more for a step that is already acknowledged', async () => {
    r.h.saveWorkflow(auto())
    const { run } = await urgent()

    await r.h.engine.tick()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(await r.workstreams.list({})).toHaveLength(1)
    expect(r.calls.orchestratorSessions).toHaveLength(1)
  })
})
