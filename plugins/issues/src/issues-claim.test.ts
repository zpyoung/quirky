import { describe, expect, it } from 'vitest'
import { installExchange } from './issue-exchange'
import { workflowAttention } from './workflows/workflow-alerts'
import type { IssueRecord } from './issue-types'
import { MANUAL_RESERVATION_TTL_MS, reserveIssueStart, releaseIssueStart } from './issues-claim'
import { HUMAN, QUIRKY_KEY, QUIRKY_TARGET } from './issues-fixtures'
import { requireIssue } from './issues-row-mapping'
import {
  MINUTE,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflows/workflow-engine-fixtures'

function reserve(h: WorkflowHarness, issue: IssueRecord) {
  return h.store.write(h.now(), (scope) =>
    reserveIssueStart(scope, requireIssue(scope.db, issue.uid), HUMAN)
  ).value
}

function thrownBy(work: () => unknown): unknown {
  try {
    work()
  } catch (error) {
    return error
  }
  throw new Error('expected the call to throw')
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

function reservationRows(h: WorkflowHarness): number {
  return Number(
    h.store.connection().prepare('SELECT COUNT(*) AS total FROM issue_work_reservations').get()
      ?.total
  )
}

describe('reserving a manual start', () => {
  it('takes the issue for ten minutes, refuses a second start, and replaces an expired one', async () => {
    const h = workflowHarness({ bind: false })
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })

    const first = reserve(h, issue)
    expect(first.expiresAt).toBe(h.now() + MANUAL_RESERVATION_TTL_MS)
    expect(thrownBy(() => reserve(h, issue))).toMatchObject({
      code: 'conflict',
      details: { reason: 'start_in_progress' }
    })

    h.advance(MANUAL_RESERVATION_TTL_MS + MINUTE)
    const second = reserve(h, issue)
    expect(second.reservationId).not.toBe(first.reservationId)
    expect(reservationRows(h)).toBe(1)
  })

  it('drops a workflow run that has not launched, and refuses once one has', async () => {
    const h = workflowHarness()
    const db = h.store.connection()
    installExchange(db)
    h.ports.attention = (scope) => workflowAttention(scope, QUIRKY_KEY)
    h.saveWorkflow(hotBugs())
    const waiting = await h.fileIssue('Waiting', { priority: 'urgent' })
    await h.settle()
    const run = h.runOf(waiting.id)
    const offerId = run.offer?.id

    const pending = db.prepare('SELECT count(*) AS n FROM workflow_alerts WHERE project_key=?')
    expect(pending.get(QUIRKY_KEY)?.n).toBe(1)
    const result = reserve(h, waiting)
    expect(pending.get(QUIRKY_KEY)?.n).toBe(0)
    expect(result.dropped).toEqual([{ runId: run.id, offerIds: [offerId] }])
    expect(h.detail(run.id)).toMatchObject({
      state: 'dropped',
      stateReason: 'you started work yourself'
    })

    const launched = await h.fileIssue('Launched', { priority: 'urgent' })
    await h.settle()
    await h.approve(h.runOf(launched.id).id)
    expect(thrownBy(() => reserve(h, launched))).toMatchObject({
      code: 'conflict',
      details: { reason: 'workflow_running', runId: h.runOf(launched.id).id }
    })
  })
})

describe('starting work with a reservation', () => {
  it('consumes the reservation in the transaction that records the claim', async () => {
    const h = workflowHarness({ bind: false })
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    const { reservationId } = reserve(h, issue)

    await h.service.startWork(startInput(issue, reservationId), HUMAN)

    expect(reservationRows(h)).toBe(0)
    expect((await h.service.get({ id: issue.id })).issue.status).toBe('in_progress')
  })

  it('refuses a reservation that is not the live one, and releases one that was not used', async () => {
    const h = workflowHarness({ bind: false })
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    const { reservationId } = reserve(h, issue)

    await expect(h.service.startWork(startInput(issue, 'rsv_other'), HUMAN)).rejects.toMatchObject({
      details: { reason: 'reservation_lost' }
    })
    h.store.write(h.now(), (scope) => releaseIssueStart(scope, reservationId))
    expect(reservationRows(h)).toBe(0)
  })

  it('checks the same things when an older client sends no reservation id', async () => {
    const h = workflowHarness({ bind: false })
    const issue = await h.fileIssue('Lock leak', { priority: 'medium' })
    reserve(h, issue)

    await expect(h.service.startWork(startInput(issue), HUMAN)).rejects.toMatchObject({
      details: { reason: 'start_in_progress' }
    })
  })

  it('does not hand a reserved issue to the next-ready claim', async () => {
    const h = workflowHarness({ bind: false })
    const reserved = await h.fileIssue('Reserved', { priority: 'urgent', status: 'todo' })
    const free = await h.fileIssue('Free', { priority: 'low', status: 'todo' })
    reserve(h, reserved)

    const claimed = await h.service.claim({ target: QUIRKY_TARGET }, HUMAN)

    expect(claimed.issue?.id).toBe(free.id)
  })
})
