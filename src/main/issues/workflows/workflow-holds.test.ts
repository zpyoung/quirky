import { describe, expect, it } from 'vitest'
import { createIssue } from '../issues-create'
import { HUMAN, QUIRKY_KEY, UNKNOWN_AGENT } from '../issues-fixtures'
import {
  MINUTE,
  agentOnBranch,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'

const REVIEW = { provider: 'github', repo: 'zpyoung/quirky', number: 951 } as const
const OPEN = { state: 'open', identity: REVIEW, headSha: 'c0ffee' } as const
const MERGED = { state: 'merged', identity: REVIEW, headSha: 'c0ffee' } as const

function reasonsOf(h: WorkflowHarness, runId: string): string[] {
  return h.detail(runId).holds.map((hold) => hold.reason)
}

async function fileFromBranch(h: WorkflowHarness, title: string) {
  const issue = await h.fileIssue(title, {
    priority: 'urgent',
    actor: agentOnBranch('zpyoung/composer-ime')
  })
  await h.settle()
  return { issue, run: h.runOf(issue.id) }
}

async function mergeBranch(h: WorkflowHarness): Promise<void> {
  h.review.byBranchResult = MERGED
  h.advance(6 * MINUTE)
  await h.engine.tick()
}

describe('stacked holds', () => {
  it('leaves a run held for the pause after its branch merges, and advances it once the pause lifts', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = OPEN
    await h.engine.setPaused({ paused: true }, HUMAN)

    const { run } = await fileFromBranch(h, 'Filed from a branch')
    expect(reasonsOf(h, run.id)).toEqual(['paused', 'branch'])

    await mergeBranch(h)
    expect(h.detail(run.id)).toMatchObject({ state: 'held' })
    expect(reasonsOf(h, run.id)).toEqual(['paused'])

    await h.engine.setPaused({ paused: false, onResume: 'start' }, HUMAN)
    await h.settle()
    expect(h.detail(run.id).state).toBe('pending')
    expect(h.attention.requests).toHaveLength(1)
  })

  it('leaves a run held for its branch after the pause lifts, and advances it when the branch merges', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = OPEN
    await h.engine.setPaused({ paused: true }, HUMAN)
    const { run } = await fileFromBranch(h, 'Filed from a branch')

    await h.engine.setPaused({ paused: false, onResume: 'start' }, HUMAN)
    await h.settle()
    expect(reasonsOf(h, run.id)).toEqual(['branch'])
    expect(h.detail(run.id).state).toBe('held')

    await mergeBranch(h)
    expect(h.detail(run.id).state).toBe('pending')
    expect(h.attention.requests).toHaveLength(1)
  })

  it('dismisses on resume only the runs the pause alone holds, and leaves a branch hold in force', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs())
    h.review.byBranchResult = OPEN
    await h.engine.setPaused({ paused: true }, HUMAN)
    const { run: stacked } = await fileFromBranch(h, 'Filed from a branch')
    const plain = await h.fileIssue('Plain', { priority: 'urgent' })
    await h.settle()
    const plainRun = h.runOf(plain.id)
    expect(reasonsOf(h, stacked.id)).toEqual(['paused', 'branch'])
    expect(reasonsOf(h, plainRun.id)).toEqual(['paused'])

    await h.engine.setPaused({ paused: false, onResume: 'dismiss' }, HUMAN)
    await h.settle()

    expect(h.detail(plainRun.id).state).toBe('dismissed')
    expect(h.detail(stacked.id)).toMatchObject({ state: 'held' })
    expect(reasonsOf(h, stacked.id)).toEqual(['branch'])

    await mergeBranch(h)
    expect(h.detail(stacked.id).state).toBe('pending')
  })

  it('releases a chain-depth hold on request and leaves the pause in force', async () => {
    const h = workflowHarness()
    const gaps: WorkflowDefinition = hotBugs({
      id: 'test-gaps',
      name: 'Test gaps',
      trigger: { type: 'issue', match: { kind: ['test_gap'] }, acceptAutomationFiled: true },
      start: 'tell',
      steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } }
    })
    h.saveWorkflow(gaps)
    await h.engine.setPaused({ paused: true }, HUMAN)

    h.service.writeForWorkflow(
      {
        kind: 'workflow',
        runId: 'wfr_x',
        stepId: 's',
        lineage: { runId: 'wfr_x', stepId: 's', depth: 4 }
      },
      (scope) =>
        createIssue(
          scope,
          QUIRKY_KEY,
          { displayName: 'quirky', sourceRepoIds: ['repo-quirky'] },
          { target: { project: QUIRKY_KEY }, kind: 'test_gap', title: 'Deep', notDuplicate: true },
          UNKNOWN_AGENT
        )
    )
    await h.settle()
    const run = h.onlyRun()
    expect(reasonsOf(h, run.id)).toEqual(['chain-depth', 'paused'])

    await h.engine.release({ runId: run.id, mode: 'now' }, HUMAN)
    expect(reasonsOf(h, run.id)).toEqual(['paused'])
    expect(h.detail(run.id).state).toBe('held')

    await h.engine.setPaused({ paused: false, onResume: 'start' }, HUMAN)
    await h.settle()
    expect(h.detail(run.id).state).toBe('done')
  })

  it('adds the auto-pause hold only to runs that have not launched, and clears it when the workflow is turned back on', async () => {
    const h = workflowHarness()
    const uid = h.saveWorkflow(hotBugs({ maxActive: 5 }))
    const waiting = await h.fileIssue('Waiting', { priority: 'urgent' })
    const active = await h.fileIssue('Launched', { priority: 'urgent' })
    await h.settle()
    await h.approve(h.runOf(active.id).id)
    h.launchers.worktreeRun.refuseWith = 'no room'
    for (const title of ['One', 'Two', 'Three']) {
      const issue = await h.fileIssue(title, { priority: 'urgent' })
      await h.settle()
      await h.approve(h.runOf(issue.id).id)
    }

    expect(h.engine.revisions.detail(uid).pausedReason).toBe('failures')
    const waitingRun = h.runOf(waiting.id)
    expect(waitingRun.state).toBe('held')
    expect(reasonsOf(h, waitingRun.id)).toEqual(['workflow-paused'])
    expect(h.runOf(active.id)).toMatchObject({ state: 'active', holds: [] })

    h.engine.revisions.setEnabled({ workflowUid: uid, enabled: true, byUser: true }, HUMAN)
    await h.settle()
    expect(h.engine.revisions.detail(uid).pausedReason).toBeNull()
    expect(h.detail(waitingRun.id).state).toBe('pending')
  })

  it('holds a queued launch when the pause is on and the slot frees, and launches it on resume', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const first = await h.fileIssue('First', { priority: 'urgent' })
    const second = await h.fileIssue('Second', { priority: 'urgent' })
    await h.settle()
    const secondRun = h.runOf(second.id)
    expect(secondRun.state).toBe('queued')

    await h.engine.setPaused({ paused: true }, HUMAN)
    h.endWork(h.runOf(first.id).id, { state: 'done', prUrl: null })
    await h.settle()

    expect(h.detail(secondRun.id)).toMatchObject({ state: 'held' })
    expect(reasonsOf(h, secondRun.id)).toEqual(['paused'])
    expect(h.detail(secondRun.id).steps[0].state).toBe('queued')

    await h.engine.setPaused({ paused: false, onResume: 'start' }, HUMAN)
    await h.settle()
    expect(h.detail(secondRun.id).state).toBe('active')
  })
})
