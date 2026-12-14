import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import { MANUAL_RESERVATION_TTL_MS, reserveIssueStart } from '../issues-claim'
import { HUMAN, QUIRKY_TARGET } from '../issues-fixtures'
import { requireIssue } from '../issues-row-mapping'
import { MINUTE, agentOnBranch, hotBugs } from './workflow-engine-fixtures'
import { realAdapterHarness, type RealAdapterHarness } from './workflow-registration-test-harness'

let r: RealAdapterHarness

beforeEach(() => {
  r = realAdapterHarness()
})

afterEach(() => {
  r.dispose()
})

const WORKFLOW_RUNNING = { code: 'conflict', details: { reason: 'workflow_running' } }

function reserve(issue: IssueRecord) {
  return r.h.store.write(r.h.now(), (scope) =>
    reserveIssueStart(scope, requireIssue(scope.db, issue.uid), HUMAN)
  ).value
}

function reserveError(issue: IssueRecord): unknown {
  try {
    reserve(issue)
  } catch (error) {
    return error
  }
  throw new Error('expected the reservation to be refused')
}

function startInput(issue: IssueRecord, reservationId?: string) {
  return {
    id: issue.id,
    target: QUIRKY_TARGET,
    agent: 'claude',
    session: { agentSessionId: 'session-1' },
    sessionLabel: 'Claude',
    ...(reservationId ? { reservationId } : {})
  }
}

function reservationRows(): number {
  return Number(
    r.h.store.connection().prepare('SELECT COUNT(*) AS total FROM issue_work_reservations').get()
      ?.total
  )
}

async function urgentIssue(title: string, priority: 'urgent' | 'medium' = 'urgent') {
  const issue = await r.h.fileIssue(title, { priority })
  await r.h.settle()
  return issue
}

describe('a manual start and an automated launch for one issue', () => {
  it('lets a manual reserve that came first win: the pending run is dropped and nothing launches', async () => {
    r.h.saveWorkflow(hotBugs())
    const issue = await urgentIssue('Lock leak')
    const run = r.h.runOf(issue.id)
    const offerId = run.offer?.id ?? ''

    const { reservationId, dropped } = reserve(issue)

    expect(dropped).toEqual([{ runId: run.id, offerIds: [offerId] }])
    expect(r.h.detail(run.id).state).toBe('dropped')
    await expect(r.h.engine.approve({ offerId }, HUMAN)).rejects.toThrow()
    expect(r.calls.worktreesCreated).toEqual([])
    expect(await r.workstreams.list({})).toEqual([])

    await r.h.service.startWork(startInput(issue, reservationId), HUMAN)
    expect(reservationRows()).toBe(0)
    expect((await r.h.service.get({ id: issue.id })).issue.status).toBe('in_progress')
  })

  it('lets an approval that came first win: the reserve is refused and one run launches', async () => {
    r.h.saveWorkflow(hotBugs())
    const issue = await urgentIssue('Lock leak')
    const run = r.h.runOf(issue.id)

    const approving = r.h.engine.approve({ offerId: run.offer?.id ?? '' }, HUMAN)
    expect(reserveError(issue)).toMatchObject(WORKFLOW_RUNNING)
    await approving
    await r.h.settle()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(await r.workstreams.list({})).toHaveLength(1)
    await expect(r.h.service.startWork(startInput(issue), HUMAN)).rejects.toMatchObject(
      WORKFLOW_RUNNING
    )
  })

  it('keeps refusing the manual start while a launch is still reconciling, and launches once', async () => {
    r.h.saveWorkflow(hotBugs({ approval: 'auto' }))
    r.faults.worktreeCreate = 'before'
    const issue = await urgentIssue('Lock leak')
    const run = r.h.runOf(issue.id)
    expect(r.h.detail(run.id).steps[0].state).toBe('reconciling')

    expect(reserveError(issue)).toMatchObject(WORKFLOW_RUNNING)
    await r.h.engine.tick()

    expect(r.h.detail(run.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
    expect(await r.workstreams.list({})).toHaveLength(1)
  })

  it('drops a queued run, which holds no reservation row, without touching the one that launched', async () => {
    r.h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const launched = await urgentIssue('Launched')
    const queued = await urgentIssue('Queued')
    const queuedRun = r.h.runOf(queued.id)
    expect(r.h.detail(queuedRun.id).state).toBe('queued')
    expect(reservationRows()).toBe(1)

    const { dropped } = reserve(queued)

    expect(dropped).toMatchObject([{ runId: queuedRun.id }])
    expect(r.h.detail(queuedRun.id).state).toBe('dropped')
    expect(r.h.detail(r.h.runOf(launched.id).id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
  })

  it('drops a run held on a branch, which holds no reservation row', async () => {
    r.h.saveWorkflow(hotBugs())
    r.h.review.byBranchResult = {
      state: 'open',
      identity: { provider: 'github', repo: 'zpyoung/quirky', number: 960 },
      headSha: null
    }
    const issue = await r.h.fileIssue('Filed from a branch', {
      priority: 'urgent',
      actor: agentOnBranch('zpyoung/composer-ime')
    })
    await r.h.settle()
    const run = r.h.runOf(issue.id)
    expect(r.h.detail(run.id).state).toBe('held')

    expect(reserve(issue).dropped).toMatchObject([{ runId: run.id }])
    expect(r.h.detail(run.id).state).toBe('dropped')
  })

  it('answers an older client that sends no reservation id the same way', async () => {
    r.h.saveWorkflow(hotBugs())
    const pending = await urgentIssue('Pending')
    const pendingRun = r.h.runOf(pending.id)

    await r.h.service.startWork(startInput(pending), HUMAN)

    expect(r.h.detail(pendingRun.id).state).toBe('dropped')
    expect((await r.h.service.get({ id: pending.id })).issue.status).toBe('in_progress')
    expect(r.calls.worktreesCreated).toEqual([])
  })

  it('reclaims an expired manual reservation, so a later match launches', async () => {
    r.h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const issue = await urgentIssue('Lock leak', 'medium')
    reserve(issue)

    await r.h.raise(issue.id, 'urgent')
    await r.h.settle()
    expect(r.h.allRuns()).toEqual([])

    r.h.advance(MANUAL_RESERVATION_TTL_MS + MINUTE)
    await r.h.engine.tick()
    expect(reservationRows()).toBe(0)

    await r.h.raise(issue.id, 'low')
    await r.h.raise(issue.id, 'urgent')
    await r.h.settle()

    expect(r.h.runOf(issue.id).state).toBe('active')
    expect(r.calls.worktreesCreated).toHaveLength(1)
  })
})
