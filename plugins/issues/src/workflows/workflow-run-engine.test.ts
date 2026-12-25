import { describe, expect, it } from 'vitest'
import type {
  IssueActionSet,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowTrigger
} from './workflow-types'
import { serializeWorkflow } from './workflow-yaml'
import { HUMAN, QUIRKY_KEY } from '../issues-fixtures'
import { listSteps } from './workflow-run-rows'
import {
  DAY,
  MINUTE,
  agentOnBranch,
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'

const PR = 'https://github.com/zpyoung/quirky/pull/960'
const MERGED = {
  state: 'merged',
  identity: { provider: 'github', repo: 'zpyoung/quirky', number: 960 },
  headSha: null
} as const
const CLOSED = { ...MERGED, state: 'closed' } as const
const OPEN = { ...MERGED, state: 'open' } as const

function auto(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return hotBugs({ approval: 'auto', ...overrides })
}

function offerOf(h: WorkflowHarness, runId: string) {
  const offer = h.engine.runSummary(runId).offer
  if (!offer) {
    throw new Error('the run has no open offer')
  }
  return offer
}

async function urgentRun(h: WorkflowHarness, title = 'Lock leak') {
  const issue = await h.fileIssue(title, { priority: 'urgent' })
  await h.settle()
  return { issue, run: h.runOf(issue.id) }
}

function waitAfterFix(wait: WorkflowStep): Partial<WorkflowDefinition> {
  const steps: Record<string, WorkflowStep> = {
    fix: {
      type: 'action',
      action: 'worktree_run',
      pipeline: 'bug-fix',
      done: 'gate',
      failed: 'end'
    },
    gate: wait
  }
  if (wait.type === 'wait' && wait.notMet !== undefined) {
    steps.noted = { type: 'notify', to: ['desktop'], next: 'end' }
  }
  return { steps }
}

function editThenFix(
  trigger: Partial<WorkflowTrigger>,
  set: IssueActionSet
): Partial<WorkflowDefinition> {
  return {
    trigger: { type: 'issue', match: {}, acceptAutomationFiled: false, ...trigger },
    start: 'edit',
    steps: { edit: { type: 'issue_action', set, next: 'fix' }, ...hotBugs().steps }
  }
}

describe('start-work gates', () => {
  it('asks first, then caps, re-check and launch, and claims the issue for the launched agent', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const { issue, run } = await urgentRun(h)

    expect(run.state).toBe('pending')
    expect(run.offer?.plan?.summary).toBe(
      'Worktree run · bug-fix · quirky/main · claude orchestrator'
    )
    expect(h.attention.requests).toHaveLength(1)
    expect(h.launchers.worktreeRun.launched).toEqual([])

    await h.approve(run.id)

    expect(h.detail(run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.launched).toEqual([`${run.id}/fix`])
    expect(h.launchers.worktreeRun.plans[0]).toMatchObject({ pipelineRev: 1, baseRef: 'main' })
    const claimed = (await h.service.get({ id: issue.id })).issue
    expect(claimed.status).toBe('in_progress')
    expect(claimed.workedBy).toMatchObject({ kind: 'agent', tool: 'claude' })
    expect(claimed.linkedWork.some((work) => work.kind === 'worktree')).toBe(true)
    expect(h.logs).toEqual([])
  })

  it('lets one of two simultaneous approvals win and launches once', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const { run } = await urgentRun(h)
    const { id: offerId } = offerOf(h, run.id)

    const results = await Promise.allSettled([
      h.engine.approve({ offerId }, HUMAN),
      h.engine.approve({ offerId }, HUMAN)
    ])
    await h.settle()

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'conflict', details: { reason: 'already_approved' } }
    })
    expect(h.launchers.worktreeRun.launched).toHaveLength(1)
  })

  it('puts a changed plan in a new offer, and refuses an approval of the old one', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const { run } = await urgentRun(h)
    const old = offerOf(h, run.id)

    h.changePipeline(bugFixAt('rev 2'))
    await h.settle()

    const current = offerOf(h, run.id)
    expect(current.id).not.toBe(old.id)
    expect(current.replaces).toBe(old.id)
    expect(current.plan?.pipelineRev).toBe(2)
    expect(h.attention.resolved).toContainEqual({
      subject: { kind: 'offer', offerId: old.id },
      outcome: 'superseded'
    })
    expect(h.attention.requests.at(-1)?.subject).toEqual({ kind: 'offer', offerId: current.id })
    await expect(h.engine.approve({ offerId: old.id }, HUMAN)).rejects.toMatchObject({
      details: { reason: 'offer_superseded', offer: { id: current.id } }
    })
    expect(h.launchers.worktreeRun.launched).toEqual([])

    await h.approve(run.id)
    expect(h.launchers.worktreeRun.plans[0].pipelineRev).toBe(2)
  })

  it('launches a queued step with the plan that was approved, whatever the library says later', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')
    await h.approve(first.run.id)
    await h.approve(second.run.id)
    expect(h.detail(second.run.id)).toMatchObject({ state: 'queued', queuePosition: 1 })

    h.changePipeline(bugFixAt('rev 2'))
    h.endWork(first.run.id, { state: 'done', prUrl: null })
    await h.settle()

    expect(h.detail(second.run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.plans.at(-1)?.pipelineRev).toBe(1)
  })

  it('dismisses a pending run and leaves the issue unchanged apart from its activity', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    const { issue, run } = await urgentRun(h)
    const before = (await h.service.get({ id: issue.id })).issue

    await h.engine.dismiss({ runId: run.id }, HUMAN)

    expect(h.detail(run.id).state).toBe('dismissed')
    const after = await h.service.get({ id: issue.id })
    expect(after.issue).toMatchObject({ status: before.status, workedBy: null })
    expect(after.activity.some((entry) => entry.type === 'workflow')).toBe(true)
    expect(h.attention.resolved).toContainEqual({
      subject: { kind: 'offer', offerId: run.offer?.id },
      outcome: 'dismissed'
    })
  })

  it('goes straight to the cap check when approval is automatic', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const { run } = await urgentRun(h)

    expect(run.state).toBe('active')
    expect(run.offer).toBeNull()
    expect(h.attention.requests).toEqual([])
  })

  it('raises no offer and launches nothing when the run is dismissed while its first plan is being prepared', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    let reachPlanning!: () => void
    const planning = new Promise<void>((resolve) => {
      reachPlanning = resolve
    })
    let finishPlanning!: () => void
    const finish = new Promise<void>((resolve) => {
      finishPlanning = resolve
    })
    h.ports.planning.repoLabel = async () => {
      reachPlanning()
      await finish
      return 'quirky'
    }
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await planning
    const run = h.runOf(issue.id)

    await h.engine.dismiss({ runId: run.id }, HUMAN)
    finishPlanning()
    await h.settle()

    expect(h.detail(run.id)).toMatchObject({ state: 'dismissed', offer: null, steps: [] })
    expect(h.attention.requests).toEqual([])
    expect(h.launchers.worktreeRun.launched).toEqual([])
  })

  it('queues over the cap, then launches or drops after a re-check when a slot frees', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')
    const third = await urgentRun(h, 'Third')
    expect(h.detail(second.run.id)).toMatchObject({ state: 'queued', queuePosition: 1 })
    expect(h.detail(third.run.id)).toMatchObject({ state: 'queued', queuePosition: 2 })

    await h.service.update(
      { id: second.issue.id, status: 'canceled', cancelReason: 'wont_do' },
      HUMAN
    )
    h.endWork(first.run.id, { state: 'done', prUrl: null })
    await h.settle()

    expect(h.detail(second.run.id)).toMatchObject({
      state: 'dropped',
      stateReason: 'the issue was canceled while queued'
    })
    expect(h.detail(third.run.id).state).toBe('active')
  })

  it('does not re-check the trigger before a later start-work step', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        trigger: {
          type: 'issue',
          match: { kind: ['bug'], status: ['todo'] },
          acceptAutomationFiled: false
        },
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'feed',
            failed: 'end'
          },
          feed: { type: 'action', action: 'feed_workstream', workstream: 'ws-tests', done: 'end' }
        }
      })
    )
    const issue = await h.fileIssue('Todo bug', { priority: 'medium', status: 'todo' })
    await h.settle()
    const run = h.runOf(issue.id)
    await h.approve(run.id)
    expect((await h.service.get({ id: issue.id })).issue.status).toBe('in_progress')

    h.endWork(run.id, { state: 'done', prUrl: null })
    await h.settle()

    expect(h.detail(run.id)).toMatchObject({ state: 'pending' })
    expect(h.detail(run.id).offer?.plan?.action).toBe('feed_workstream')
    await h.approve(run.id)
    h.endWork(
      run.id,
      { state: 'done', prUrl: null },
      { stepId: 'feed', launcher: 'feedWorkstream' }
    )
    await h.settle()
    expect(h.detail(run.id).state).toBe('done')
  })

  it.each<{ edit: string; trigger: Partial<WorkflowTrigger>; set: IssueActionSet }>([
    { edit: 'status', trigger: { match: { status: ['todo'] } }, set: { status: 'backlog' } },
    { edit: 'status age', trigger: { inStatusDays: 3 }, set: { status: 'backlog' } },
    { edit: 'priority', trigger: { match: { priority: ['urgent'] } }, set: { priority: 'high' } },
    { edit: 'kind', trigger: { match: { kind: ['bug'] } }, set: { kind: 'task' } },
    {
      edit: 'added label',
      trigger: { match: { labelsNone: ['Started'] } },
      set: { addLabels: ['started'] }
    },
    {
      edit: 'removed label',
      trigger: { match: { labelsAny: ['Flaky'], labelsAll: ['flaky', 'ready'] } },
      set: { removeLabels: ['flaky'] }
    }
  ])('starts work after its own $edit edit ends the match', async ({ trigger, set }) => {
    const h = workflowHarness()
    h.saveWorkflow(auto(editThenFix(trigger, set)))
    const issue = await h.fileIssue('Own edit', {
      priority: 'urgent',
      status: 'todo',
      labels: ['flaky', 'ready']
    })
    await h.settle()
    h.advance(4 * DAY)
    await h.engine.tick()

    const run = h.runOf(issue.id)
    expect(run.state).toBe('active')
    expect(h.launchers.worktreeRun.launched).toEqual([`${run.id}/fix`])
  })

  it.each<{ change: string; update: Pick<IssueActionSet, 'priority' | 'status'> }>([
    { change: 'another field', update: { priority: 'low' } },
    { change: 'the field the run set', update: { status: 'triage' } }
  ])('drops an edited run when a person then changes $change', async ({ update }) => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs(
        editThenFix(
          { match: { status: ['todo'], priority: ['urgent'] } },
          { status: 'backlog', addLabels: ['started'] }
        )
      )
    )
    const issue = await h.fileIssue('Outside edit', { priority: 'urgent', status: 'todo' })
    await h.settle()
    const run = h.runOf(issue.id)
    expect(run.state).toBe('pending')

    await h.service.update({ id: issue.id, ...update }, HUMAN)
    await h.settle()
    await h.approve(run.id)

    expect(h.detail(run.id)).toMatchObject({
      state: 'dropped',
      stateReason: 'the issue no longer matches'
    })
    expect(h.launchers.worktreeRun.launched).toEqual([])
  })

  it('queues behind the host max even when the workflow has room', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto({ maxActive: 5 }))
    await h.engine.setHostMax(1)
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')

    expect(h.detail(first.run.id).state).toBe('active')
    expect(h.detail(second.run.id).state).toBe('queued')
    expect(h.engine.hostSettings()).toMatchObject({ hostMaxActive: 1, activeOnHost: 1 })
  })

  it('counts another approved project against the host cap during a single-project tick', async () => {
    const mobile = 'project:p-mobile'
    const projects = [QUIRKY_KEY, mobile]
    const h = workflowHarness({ approved: projects })
    h.saveWorkflow(auto())
    h.saveWorkflow(auto(), { projectKey: mobile })
    await h.engine.setHostMax(1)
    const first = await urgentRun(h)
    expect(first.run.state).toBe('active')
    projects.splice(0, 1)
    await h.fileIssue('Mobile queue', {
      priority: 'urgent',
      target: { workspace: 'repo-mobile::/work/mobile' }
    })
    await h.settle()
    expect(h.engine.listRuns({ projectKeys: [mobile] })).toMatchObject([{ state: 'queued' }])
    expect(h.engine.hostSettings().activeOnHost).toBe(0)
    expect(h.launchers.worktreeRun.launched).toHaveLength(1)
  })

  it('holds new matches while paused and lets the person start or dismiss them on resume', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    await h.engine.setPaused({ paused: true }, HUMAN)
    const { run } = await urgentRun(h, 'During the pause')
    expect(run).toMatchObject({ state: 'held' })
    expect(run.holds.map((hold) => hold.reason)).toEqual(['paused'])

    await h.engine.setPaused({ paused: false, onResume: 'start' }, HUMAN)
    await h.settle()
    expect(h.detail(run.id).state).toBe('pending')

    await h.engine.setPaused({ paused: true }, HUMAN)
    const other = await urgentRun(h, 'Another')
    await h.engine.setPaused({ paused: false, onResume: 'dismiss' }, HUMAN)
    expect(h.detail(other.run.id).state).toBe('dismissed')
  })

  it('does not count a run that is only waiting against any cap', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(waitAfterFix({ type: 'wait', for: 'days', days: 2, timeout: '3d', met: 'end' }))
    )
    const first = await urgentRun(h, 'First')
    h.endWork(first.run.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(first.run.id).state).toBe('waiting')

    const second = await urgentRun(h, 'Second')

    expect(second.run.state).toBe('active')
  })

  it('keeps a stuck pipeline active with Needs attention, and clears it when it recovers', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')

    h.endWork(first.run.id, { state: 'running', attention: 'the orchestrator is unresponsive' })
    await h.settle()

    expect(h.detail(first.run.id)).toMatchObject({
      state: 'active',
      needsAttention: 'stuck-pipeline'
    })
    expect(h.detail(second.run.id).state).toBe('queued')
    expect(h.attention.notifications).toHaveLength(1)

    h.endWork(first.run.id, { state: 'running', attention: null })
    await h.settle()
    expect(h.detail(first.run.id).needsAttention).toBeNull()
  })

  it('announces an issue change when a recovered pipeline clears Needs attention', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const first = await urgentRun(h, 'First')
    h.endWork(first.run.id, { state: 'running', attention: 'the orchestrator is unresponsive' })
    await h.settle()
    const changes: string[][] = []
    h.service.onChange((change) => changes.push(change.projectKeys))

    h.endWork(first.run.id, { state: 'running', attention: null })
    await h.settle()

    expect(h.detail(first.run.id).needsAttention).toBeNull()
    expect(changes).toContainEqual([QUIRKY_KEY])
  })

  it('lets a canceled run keep its slot until the work it launched ends', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')

    const { run, continuing } = await h.engine.cancel({ runId: first.run.id }, HUMAN)
    await h.settle()

    expect(run.state).toBe('canceled')
    expect(continuing).toEqual([
      { label: `${first.issue.id} First`, stop: { kind: 'one-off', id: 'worktree_run-1' } }
    ])
    expect(h.detail(second.run.id).state).toBe('queued')

    h.endWork(first.run.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(first.run.id).state).toBe('canceled')
    expect(h.detail(second.run.id).state).toBe('active')
  })
})

describe('waits', () => {
  it('takes not met with a reason when there is no PR or it closed, and ends not met without a path', async () => {
    const h = workflowHarness()
    const withPath = waitAfterFix({
      type: 'wait',
      for: 'pr_merged',
      timeout: '14d',
      met: 'end',
      notMet: 'noted'
    })
    h.saveWorkflow(auto(withPath))
    const noPr = await urgentRun(h, 'No PR')
    h.endWork(noPr.run.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(noPr.run.id)).toMatchObject({ state: 'done' })
    expect(h.detail(noPr.run.id).steps.find((step) => step.stepId === 'gate')).toMatchObject({
      output: 'not_met',
      outputReason: 'no PR'
    })

    h.review.byUrlResults.set(PR, CLOSED)
    const closed = await urgentRun(h, 'Closed')
    h.endWork(closed.run.id, { state: 'done', prUrl: PR })
    await h.settle()
    expect(h.detail(closed.run.id).steps.find((step) => step.stepId === 'gate')).toMatchObject({
      output: 'not_met',
      outputReason: 'closed unmerged'
    })
  })

  it('ends the run not met when the wait has no not-met path', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(waitAfterFix({ type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }))
    )
    const { run } = await urgentRun(h)

    h.endWork(run.id, { state: 'done', prUrl: null })
    await h.settle()

    expect(h.detail(run.id).state).toBe('not_met')
  })

  it('passes at once when the PR merged before the run reached the wait', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto({
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'say',
            failed: 'end'
          },
          say: { type: 'issue_action', comment: 'Draft PR {{run.pr}} is up', next: 'gate' },
          gate: { type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }
        }
      })
    )
    const { issue, run } = await urgentRun(h)
    h.review.byUrlResults.set(PR, MERGED)

    h.endWork(run.id, { state: 'done', prUrl: PR })
    await h.settle()

    expect(h.detail(run.id).state).toBe('done')
    expect(h.detail(run.id).steps.find((step) => step.stepId === 'gate')?.output).toBe('met')
    const comments = (await h.service.get({ id: issue.id })).activity.filter(
      (entry) => entry.type === 'comment'
    )
    expect(comments.map((entry) => entry.body)).toEqual([`Draft PR ${PR} is up`])
  })

  it('ends a merge wait when a merged pull request is observed, without waiting for the tick', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(waitAfterFix({ type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }))
    )
    const { run } = await urgentRun(h)
    h.review.byUrlResults.set(PR, OPEN)
    h.endWork(run.id, { state: 'done', prUrl: PR })
    await h.settle()
    expect(h.detail(run.id).state).toBe('waiting')

    const intent = listSteps(h.store.connection(), run.id).find(
      (step) => step.stepId === 'fix'
    )?.launchIntent
    h.review.byUrlResults.set(PR, MERGED)
    h.engine.notePullRequest({
      repoId: 'other-repo',
      branch: intent?.branchName ?? '',
      number: 960,
      state: 'merged',
      headSha: null
    })
    await h.settle()
    expect(h.detail(run.id).state).toBe('waiting')

    h.engine.notePullRequest({
      repoId: 'repo-quirky',
      branch: intent?.branchName ?? '',
      number: 960,
      state: 'merged',
      headSha: null
    })
    await h.settle()

    expect(h.detail(run.id).state).toBe('done')
    expect(h.detail(run.id).steps.find((step) => step.stepId === 'gate')?.output).toBe('met')
  })

  it('takes met when an approval wait is approved, and not met when its offer is dismissed', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(
        waitAfterFix({ type: 'wait', for: 'approval', timeout: '2d', met: 'end', notMet: 'noted' })
      )
    )
    const approved = await urgentRun(h, 'Approved')
    h.endWork(approved.run.id, { state: 'done', prUrl: null })
    await h.settle()
    const waitOffer = offerOf(h, approved.run.id)
    expect(waitOffer).toMatchObject({ kind: 'wait', plan: null })
    expect(h.detail(approved.run.id).state).toBe('pending')

    await h.engine.approve({ offerId: waitOffer.id }, HUMAN)
    await h.settle()
    expect(h.detail(approved.run.id).steps.find((step) => step.stepId === 'gate')?.output).toBe(
      'met'
    )

    const dismissed = await urgentRun(h, 'Dismissed')
    h.endWork(dismissed.run.id, { state: 'done', prUrl: null })
    await h.settle()
    await h.engine.dismiss(
      { runId: dismissed.run.id, offerId: offerOf(h, dismissed.run.id).id },
      HUMAN
    )
    await h.settle()
    expect(h.detail(dismissed.run.id).state).toBe('done')
    expect(h.detail(dismissed.run.id).steps.find((step) => step.stepId === 'gate')).toMatchObject({
      output: 'not_met',
      outputReason: 'dismissed'
    })
  })

  it('records a manual override as the person own decision, never as the event', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(waitAfterFix({ type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }))
    )
    const { run } = await urgentRun(h)
    h.review.byUrlResults.set(PR, { ...MERGED, state: 'open' })
    h.endWork(run.id, { state: 'done', prUrl: PR })
    await h.settle()
    expect(h.detail(run.id).state).toBe('waiting')

    await h.engine.continueWait({ runId: run.id, stepId: 'gate' }, HUMAN)
    await h.settle()

    expect(h.detail(run.id).steps.find((step) => step.stepId === 'gate')).toMatchObject({
      output: 'met',
      outputReason: 'manual override'
    })
    expect(h.events().map((event) => event.kind)).toContain('wait-overridden')
  })

  it('keeps the review a branch wait first found, so another merged review on a reused branch does not end it', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto(waitAfterFix({ type: 'wait', for: 'branch_merged', timeout: '14d', met: 'end' }))
    )
    const { run } = await urgentRun(h)
    h.review.byBranchResult = OPEN
    h.endWork(run.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(run.id).state).toBe('waiting')

    const olderReview = { ...MERGED.identity, number: 41 }
    h.review.byBranchResult = { ...MERGED, identity: olderReview }
    h.advance(6 * MINUTE)
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe('waiting')
    expect(h.review.byBranchCalls.at(-1)).toMatchObject({
      known: OPEN.identity,
      headCommit: 'c0ffee'
    })

    h.review.byBranchResult = MERGED
    h.advance(6 * MINUTE)
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe('done')
  })

  it('keeps a run in flight on the revision it started with', async () => {
    const h = workflowHarness()
    const follow = auto({
      steps: {
        fix: {
          type: 'action',
          action: 'worktree_run',
          pipeline: 'bug-fix',
          done: 'pause',
          failed: 'end'
        },
        pause: { type: 'wait', for: 'days', days: 1, timeout: '2d', met: 'follow' },
        follow: { type: 'issue_action', comment: 'Followed up', next: 'end' }
      }
    })
    h.saveWorkflow(follow)
    const first = await urgentRun(h, 'First')
    h.endWork(first.run.id, { state: 'done', prUrl: null })
    await h.settle()

    h.engine.revisions.saveWorkflow(
      {
        projectKey: QUIRKY_KEY,
        slug: 'hot-bugs',
        yaml: serializeWorkflow(auto()),
        source: 'editor',
        byUser: true
      },
      HUMAN
    )
    const second = await urgentRun(h, 'Second')
    h.advance(DAY)
    await h.engine.tick()

    expect(h.detail(second.run.id).workflowRev).toBe(2)
    expect(h.detail(first.run.id)).toMatchObject({ workflowRev: 1, state: 'done' })
    const comments = (await h.service.get({ id: first.issue.id })).activity.filter(
      (entry) => entry.type === 'comment'
    )
    expect(comments.map((entry) => entry.body)).toEqual(['Followed up'])
  })
})

describe('manual runs', () => {
  it('approves only the first start-work step the preview showed, and later steps follow their own setting', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(
      hotBugs({
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'second',
            failed: 'end'
          },
          second: { type: 'action', action: 'feed_workstream', workstream: 'ws-tests', done: 'end' }
        }
      })
    )
    const issue = await h.fileIssue('Quiet bug', { priority: 'low' })
    const [preview] = await h.engine.previewRuns({ workflowUid: uid, issueUids: [issue.uid] })
    expect(preview).toMatchObject({ matchesNow: false, startable: true, stepId: 'fix' })

    const [started] = await h.engine.startRuns(
      {
        workflowUid: uid,
        workflowRev: 1,
        items: [{ issueUid: issue.uid, stepId: 'fix', planHash: preview.plan?.hash ?? null }]
      },
      HUMAN
    )
    await h.settle()

    expect(h.detail(started.id)).toMatchObject({ origin: 'manual', state: 'active', offer: null })
    h.endWork(started.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(started.id)).toMatchObject({ state: 'pending' })
    expect(h.detail(started.id).offer?.plan?.action).toBe('feed_workstream')
  })

  it('holds a manual run on an issue filed from an unmerged branch until it is released', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs())
    h.review.byBranchResult = OPEN
    const issue = await h.fileIssue('Filed from a branch', {
      priority: 'low',
      actor: agentOnBranch('zpyoung/composer-ime')
    })
    const [preview] = await h.engine.previewRuns({ workflowUid: uid, issueUids: [issue.uid] })
    expect(preview).toMatchObject({ heldBy: 'branch', branch: 'zpyoung/composer-ime' })

    const [started] = await h.engine.startRuns(
      {
        workflowUid: uid,
        workflowRev: 1,
        items: [{ issueUid: issue.uid, stepId: 'fix', planHash: preview.plan?.hash ?? null }]
      },
      HUMAN
    )
    await h.settle()

    expect(h.detail(started.id)).toMatchObject({ origin: 'manual', state: 'held' })
    expect(h.detail(started.id).holds.map((hold) => hold.reason)).toEqual(['branch'])
    expect(h.launchers.worktreeRun.launched).toEqual([])

    await h.engine.release({ runId: started.id, mode: 'now' }, HUMAN)
    await h.settle()
    expect(h.detail(started.id)).toMatchObject({ state: 'active', offer: null })
  })
})

describe('launching and reconciling', () => {
  it('keeps the slot of a launch that threw after its effect, and adopts the resource', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    h.launchers.worktreeRun.throwAfterCreate = 'connection reset'
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')

    expect(h.detail(first.run.id).steps[0].state).toBe('reconciling')
    expect(h.detail(second.run.id).state).toBe('queued')
    expect(h.events().map((event) => event.kind)).toContain('reconciling')

    h.launchers.worktreeRun.throwAfterCreate = null
    await h.engine.tick()

    expect(h.detail(first.run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.launched).toEqual([`${first.run.id}/fix`])
    expect(h.detail(second.run.id).state).toBe('queued')
  })

  it('launches again from find when nothing carries the step key, and waits while find cannot tell', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    h.launchers.worktreeRun.throwOnLaunch = 'network down'
    const { run } = await urgentRun(h)
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')

    h.launchers.worktreeRun.throwOnLaunch = null
    h.launchers.worktreeRun.findUnknown = 'store unreadable'
    await h.engine.tick()
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')
    expect(h.launchers.worktreeRun.launched).toEqual([])

    h.launchers.worktreeRun.findUnknown = null
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.launched).toHaveLength(1)
  })

  it('keeps a reconciling launch and its slot while its launcher is unavailable', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    h.launchers.worktreeRun.throwAfterCreate = 'connection reset'
    const first = await urgentRun(h, 'First')
    const second = await urgentRun(h, 'Second')
    expect(h.detail(first.run.id).steps[0].state).toBe('reconciling')

    h.ports.worktreeRun = null
    await h.engine.tick()

    expect(h.detail(first.run.id)).toMatchObject({ state: 'launching' })
    expect(h.detail(first.run.id).steps[0].state).toBe('reconciling')
    expect(h.detail(second.run.id).state).toBe('queued')
    expect(h.engine.hostSettings().activeOnHost).toBe(1)

    h.ports.worktreeRun = h.launchers.worktreeRun
    h.launchers.worktreeRun.throwAfterCreate = null
    await h.engine.tick()
    expect(h.detail(first.run.id).state).toBe('active')
    expect(h.launchers.worktreeRun.launched).toEqual([`${first.run.id}/fix`])
  })

  it('does not launch for a run that ended before its work started, and frees the slot', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    h.launchers.worktreeRun.throwOnLaunch = 'network down'
    const { run } = await urgentRun(h)
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')

    await h.engine.cancel({ runId: run.id }, HUMAN)
    h.launchers.worktreeRun.throwOnLaunch = null
    await h.engine.tick()

    expect(h.launchers.worktreeRun.launched).toEqual([])
    expect(h.detail(run.id)).toMatchObject({ state: 'canceled' })
    expect(h.detail(run.id).steps[0].state).toBe('failed')
    expect(h.engine.hostSettings().activeOnHost).toBe(0)
  })

  it('fails the step only on a typed refusal, and frees the slot', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    h.launchers.worktreeRun.refuseWith = 'the workspace is taken'

    const { run } = await urgentRun(h)

    expect(h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { stepId: 'fix', reason: 'the workspace is taken' }
    })
    expect(h.engine.hostSettings().activeOnHost).toBe(0)
  })

  it('retries a failed step under the same identity with a higher attempt, and refuses a retry otherwise', async () => {
    const h = workflowHarness()
    h.saveWorkflow(auto())
    const { run } = await urgentRun(h)
    await expect(h.engine.retry({ runId: run.id }, HUMAN)).rejects.toMatchObject({
      details: { reason: 'not_failed' }
    })

    h.endWork(run.id, { state: 'failed', reason: 'a stage stopped' })
    await h.settle()
    expect(h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { reason: 'a stage stopped' }
    })

    await h.engine.retry({ runId: run.id }, HUMAN)
    await h.settle()

    const retried = h.detail(run.id)
    expect(retried).toMatchObject({ state: 'active', failure: null })
    expect(retried.steps[0].attempts.map((attempt) => [attempt.attempt, attempt.outcome])).toEqual([
      [1, 'failed'],
      [2, null]
    ])
    expect(h.launchers.worktreeRun.launched).toEqual([`${run.id}/fix`, `${run.id}/fix`])
  })
})

describe('failures', () => {
  const failing = (): WorkflowDefinition =>
    auto({
      steps: {
        fix: {
          type: 'action',
          action: 'worktree_run',
          pipeline: 'bug-fix',
          repo: 'repo-gone',
          done: 'end',
          failed: 'report'
        },
        report: { type: 'issue_action', comment: 'Could not start: {{step.error}}', next: 'tell' },
        tell: { type: 'notify', to: ['desktop'], next: 'end' }
      }
    })

  it('runs the failed path, still ends the run failed, and leaves the issue status alone', async () => {
    const h = workflowHarness()
    h.validation.repoIds = ['repo-quirky', 'repo-gone']
    h.saveWorkflow(failing())
    const { issue, run } = await urgentRun(h)

    expect(run.state).toBe('failed')
    expect(run.failure).toEqual({
      stepId: 'fix',
      reason: "Repo repo-gone isn't available on this host"
    })
    const detail = await h.service.get({ id: issue.id })
    expect(detail.issue.status).toBe('backlog')
    expect(detail.activity.find((entry) => entry.type === 'comment')?.body).toBe(
      "Could not start: Repo repo-gone isn't available on this host"
    )
    expect(h.attention.notifications.map((entry) => entry.title)).toContain('Hot bugs')
    expect(h.engine.hostSettings().activeOnHost).toBe(0)
    expect(h.logs).toEqual([])
  })

  it('pauses the workflow after three failed runs in a row, and holds the next match', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(auto())
    h.launchers.worktreeRun.refuseWith = 'no room'
    await urgentRun(h, 'One')
    await urgentRun(h, 'Two')
    expect(h.engine.revisions.detail(uid).pausedReason).toBeNull()
    await urgentRun(h, 'Three')

    expect(h.engine.revisions.detail(uid).pausedReason).toBe('failures')
    expect(h.events().map((event) => event.kind)).toContain('workflow-paused')
    expect(h.attention.notifications.map((entry) => entry.title)).toContain('Hot bugs paused')

    const next = await urgentRun(h, 'Four')
    expect(next.run).toMatchObject({ state: 'held' })
    expect(next.run.holds.map((hold) => hold.reason)).toEqual(['workflow-paused'])
  })

  it('ends a failed run failed when it reaches an unmet wait with no not-met path', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      auto({
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'gate',
            failed: 'gate'
          },
          gate: { type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }
        }
      })
    )
    const { run } = await urgentRun(h)

    h.endWork(run.id, { state: 'failed', reason: 'a stage stopped' })
    await h.settle()

    expect(h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { stepId: 'fix', reason: 'a stage stopped' }
    })
  })

  it('resets the streak when a run finishes', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(auto({ maxActive: 5 }))
    h.launchers.worktreeRun.refuseWith = 'no room'
    await urgentRun(h, 'One')
    await urgentRun(h, 'Two')
    h.launchers.worktreeRun.refuseWith = null
    const good = await urgentRun(h, 'Good')
    h.endWork(good.run.id, { state: 'done', prUrl: null })
    await h.settle()
    expect(h.detail(good.run.id).state).toBe('done')

    h.launchers.worktreeRun.refuseWith = 'no room'
    await urgentRun(h, 'Three')
    await urgentRun(h, 'Four')

    expect(h.engine.revisions.detail(uid).pausedReason).toBeNull()
  })
})
