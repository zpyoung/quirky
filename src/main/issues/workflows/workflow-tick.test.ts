import { describe, expect, it } from 'vitest'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import { HUMAN } from '../issues-fixtures'
import { reserveIssueStart } from '../issues-claim'
import { requireIssue } from '../issues-row-mapping'
import { DAY, MINUTE, START_TIME, hotBugs, workflowHarness } from './workflow-engine-fixtures'

const HOUR = 60 * MINUTE
const PR = 'https://github.com/zpyoung/quirky/pull/960'

function staleIdeas(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return hotBugs({
    id: 'stale-ideas',
    name: 'Stale ideas',
    trigger: {
      type: 'issue',
      match: { kind: ['idea'] },
      untouchedDays: 14,
      acceptAutomationFiled: false
    },
    start: 'tell',
    steps: { tell: { type: 'notify', to: ['desktop'], next: 'end' } },
    ...overrides
  })
}

function claimer(): WorkflowDefinition {
  return staleIdeas({
    id: 'claimer',
    name: 'Claimer',
    trigger: { type: 'issue', match: { kind: ['idea'] }, acceptAutomationFiled: false }
  })
}

function crossings(h: ReturnType<typeof workflowHarness>) {
  return h.store
    .connection()
    .prepare('SELECT outcome FROM workflow_time_crossings ORDER BY rowid')
    .all()
    .map((row) => String(row.outcome))
}

describe('time conditions', () => {
  it('treats crossing a threshold as a new match exactly once', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(staleIdeas())
    await h.fileIssue('Maybe someday', { kind: 'idea' })

    h.advance(13 * DAY + 23 * HOUR)
    await h.engine.tick()
    expect(h.allRuns()).toEqual([])

    h.advance(2 * HOUR)
    await h.engine.tick()
    expect(h.allRuns()).toHaveLength(1)
    expect(h.events().map((event) => event.summary)).toContain(
      'Workflow Stale ideas matched: untouched for 14 days'
    )

    await h.engine.tick()
    expect(h.allRuns()).toHaveLength(1)
    expect(crossings(h)).toEqual(['run'])
  })

  it('finds a crossing that happened while the host was down on the first tick after', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(staleIdeas())
    await h.fileIssue('Maybe someday', { kind: 'idea' })

    h.advance(40 * DAY)
    await h.engine.tick()

    expect(h.allRuns()).toHaveLength(1)
  })

  it('does not backfill issues that crossed before the workflow was armed', async () => {
    const h = workflowHarness({ bind: false })
    await h.fileIssue('Old idea', { kind: 'idea' })
    h.advance(30 * DAY)
    h.saveWorkflow(staleIdeas())

    await h.engine.tick()

    expect(h.allRuns()).toEqual([])
    expect(crossings(h)).toEqual([])
  })

  it('does not reconsider a skipped crossing, and fires on a new crossing after a new touch', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(claimer())
    h.saveWorkflow(staleIdeas())
    const idea = await h.fileIssue('Maybe someday', { kind: 'idea' })
    const claimerRun = h.onlyRun()

    h.advance(14 * DAY + HOUR)
    await h.engine.tick()
    expect(h.allRuns()).toHaveLength(1)
    expect(crossings(h)).toEqual(['skipped'])
    expect(h.events().map((event) => event.summary)).toContain(
      'Skipped: already being worked by Claimer'
    )

    await h.engine.cancel({ runId: claimerRun.id }, HUMAN)
    await h.engine.tick()
    expect(h.allRuns().map((run) => run.workflowName)).toEqual(['Claimer'])
    expect(crossings(h)).toEqual(['skipped'])

    await h.service.comment({ id: idea.id, body: 'Still thinking' }, HUMAN)
    h.advance(14 * DAY + HOUR)
    await h.engine.tick()

    expect(
      h
        .allRuns()
        .map((run) => run.workflowName)
        .sort()
    ).toEqual(['Claimer', 'Stale ideas'])
    expect(crossings(h)).toEqual(['skipped', 'run'])
  })

  it('does not count the engine own comment as an outside touch', async () => {
    const h = workflowHarness({ bind: false })
    h.saveWorkflow(
      hotBugs({
        id: 'noter',
        name: 'Noter',
        trigger: {
          type: 'issue',
          match: { kind: ['bug'], priority: ['urgent'] },
          acceptAutomationFiled: false
        },
        start: 'note',
        steps: { note: { type: 'issue_action', comment: 'Noted', next: 'end' } }
      })
    )
    const bug = await h.fileIssue('Lock leak', { priority: 'urgent' })
    h.advance(5 * DAY)

    h.engine.bindPorts(h.ports)
    await h.settle()

    const row = h.store
      .connection()
      .prepare('SELECT last_touched_at, last_external_touch_at FROM issues WHERE uid = ?')
      .get(bug.uid)
    expect(h.runOf(bug.id).state).toBe('done')
    expect(Number(row?.last_touched_at)).toBe(START_TIME + 5 * DAY)
    expect(Number(row?.last_external_touch_at)).toBe(START_TIME)
  })
})

describe('waits and the queue on the tick', () => {
  it('takes not met when a wait times out', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        approval: 'auto',
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'gate',
            failed: 'end'
          },
          gate: { type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end', notMet: 'noted' },
          noted: { type: 'notify', to: ['desktop'], next: 'end' }
        }
      })
    )
    h.review.byUrlResults.set(PR, {
      state: 'open',
      identity: { provider: 'github', repo: 'zpyoung/quirky', number: 960 },
      headSha: null
    })
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    const run = h.runOf(issue.id)
    h.endWork(run.id, { state: 'done', prUrl: PR })
    await h.settle()
    expect(h.detail(run.id).state).toBe('waiting')

    h.advance(13 * DAY)
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe('waiting')

    h.advance(2 * DAY)
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe('done')
    expect(h.detail(run.id).steps.find((step) => step.stepId === 'gate')).toMatchObject({
      output: 'not_met',
      outputReason: 'timed out'
    })
  })

  it('probes a review at most once per interval', async () => {
    const h = workflowHarness()
    h.saveWorkflow(
      hotBugs({
        approval: 'auto',
        steps: {
          fix: {
            type: 'action',
            action: 'worktree_run',
            pipeline: 'bug-fix',
            done: 'gate',
            failed: 'end'
          },
          gate: { type: 'wait', for: 'pr_merged', timeout: '14d', met: 'end' }
        }
      })
    )
    h.review.byUrlResults.set(PR, {
      state: 'open',
      identity: { provider: 'github', repo: 'zpyoung/quirky', number: 960 },
      headSha: null
    })
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    h.endWork(h.runOf(issue.id).id, { state: 'done', prUrl: PR })
    await h.settle()
    expect(h.review.byUrlCalls).toHaveLength(1)

    h.advance(MINUTE)
    await h.engine.tick()
    expect(h.review.byUrlCalls).toHaveLength(1)

    h.advance(5 * MINUTE)
    await h.engine.tick()
    expect(h.review.byUrlCalls).toHaveLength(2)
  })

  it('drains the queue when the host max is raised', async () => {
    const h = workflowHarness()
    h.saveWorkflow(hotBugs({ approval: 'auto', maxActive: 5 }))
    await h.engine.setHostMax(1)
    const first = await h.fileIssue('First', { priority: 'urgent' })
    const second = await h.fileIssue('Second', { priority: 'urgent' })
    await h.settle()
    expect(h.runOf(second.id).state).toBe('queued')

    await h.engine.setHostMax(2)
    await h.engine.tick()

    expect(h.runOf(first.id).state).toBe('active')
    expect(h.runOf(second.id).state).toBe('active')
  })

  it('deletes a manual reservation once it has expired', async () => {
    const h = workflowHarness()
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    h.store.write(h.now(), (scope) =>
      reserveIssueStart(scope, requireIssue(scope.db, issue.uid), HUMAN)
    )
    const rows = (): number =>
      Number(
        h.store.connection().prepare('SELECT COUNT(*) AS total FROM issue_work_reservations').get()
          ?.total
      )

    h.advance(9 * MINUTE)
    await h.engine.tick()
    expect(rows()).toBe(1)

    h.advance(2 * MINUTE)
    await h.engine.tick()
    expect(rows()).toBe(0)
  })
})
