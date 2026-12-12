import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkflowRunSummary } from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import { HUMAN } from '../issues-fixtures'
import { hotBugs } from './workflow-engine-fixtures'
import { realAdapterHarness, type RealAdapterHarness } from './workflow-registration-test-harness'

let r: RealAdapterHarness

beforeEach(() => {
  r = realAdapterHarness()
})

afterEach(() => {
  r.dispose()
})

/** Comments and notifies when the work fails, as a person would write it. */
function failing(): WorkflowDefinition {
  return hotBugs({
    approval: 'auto',
    steps: {
      fix: {
        type: 'action',
        action: 'worktree_run',
        pipeline: 'bug-fix',
        done: 'end',
        failed: 'report'
      },
      report: { type: 'issue_action', comment: 'Could not finish: {{step.error}}', next: 'tell' },
      tell: { type: 'notify', to: ['desktop'], next: 'end' }
    }
  })
}

async function urgentRun(title: string): Promise<{ id: string; run: WorkflowRunSummary }> {
  const issue = await r.h.fileIssue(title, { priority: 'urgent' })
  await r.h.settle()
  return { id: issue.id, run: r.h.runOf(issue.id) }
}

async function end(run: WorkflowRunSummary, outcome: 'stopped' | 'finished'): Promise<void> {
  const record = r.workstreams.oneOff.findByOrigin(`${run.id}/fix`)
  if (!record) {
    throw new Error('expected a one-off run for the step')
  }
  await r.workstreams.oneOff.archive(record.id, outcome)
  await r.h.settle()
}

describe('what a failure leaves the run as', () => {
  it('runs the failed path, still ends the run failed, and frees the slot', async () => {
    r.h.saveWorkflow(failing())
    const { id, run } = await urgentRun('Lock leak')
    expect(r.h.detail(run.id).state).toBe('active')

    await end(run, 'stopped')

    expect(r.h.detail(run.id)).toMatchObject({
      state: 'failed',
      failure: { stepId: 'fix', reason: 'the run was stopped' }
    })
    const detail = await r.h.service.get({ id })
    expect(detail.activity.find((entry) => entry.type === 'comment')?.body).toBe(
      'Could not finish: the run was stopped'
    )
    expect(r.h.attention.notifications.map((entry) => entry.title)).toContain('Hot bugs')
    expect(r.slots()).toBe(0)
  })

  it('pauses the workflow after three failed runs in a row, and holds the next match', async () => {
    const uid = r.h.saveWorkflow(failing())
    for (const title of ['One', 'Two']) {
      await end((await urgentRun(title)).run, 'stopped')
    }
    expect(r.h.engine.revisions.detail(uid).pausedReason).toBeNull()

    await end((await urgentRun('Three')).run, 'stopped')

    expect(r.h.engine.revisions.detail(uid).pausedReason).toBe('failures')
    expect(r.h.attention.notifications.map((entry) => entry.title)).toContain('Hot bugs paused')
    const { run: next } = await urgentRun('Four')
    expect(r.h.detail(next.id)).toMatchObject({ state: 'held' })
    expect(r.calls.worktreesCreated).toHaveLength(3)
  })

  it('resets the streak when a run finishes', async () => {
    const uid = r.h.saveWorkflow(failing())
    await end((await urgentRun('One')).run, 'stopped')
    await end((await urgentRun('Two')).run, 'stopped')
    const good = (await urgentRun('Good')).run
    await end(good, 'finished')
    expect(r.h.detail(good.id).state).toBe('done')

    await end((await urgentRun('Three')).run, 'stopped')
    await end((await urgentRun('Four')).run, 'stopped')

    expect(r.h.engine.revisions.detail(uid).pausedReason).toBeNull()
  })

  it('clears the failure on a Retry, which can then end done', async () => {
    r.h.saveWorkflow(failing())
    const { run } = await urgentRun('Lock leak')
    await end(run, 'stopped')
    expect(r.h.detail(run.id).state).toBe('failed')

    await r.h.engine.retry({ runId: run.id }, HUMAN)
    await r.h.settle()
    expect(r.h.detail(run.id)).toMatchObject({ state: 'active', failure: null })
    expect(r.h.detail(run.id).steps.map((step) => step.stepId)).toEqual(['fix'])

    await end(run, 'finished')

    expect(r.h.detail(run.id)).toMatchObject({ state: 'done', failure: null })
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(r.slots()).toBe(0)
  })
})
