import type { OwnerApprovalResolution, OwnerApprovalsContext } from '@quirky/plugin-sdk'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { installExchange } from '../issue-exchange'
import { HUMAN, QUIRKY_KEY } from '../issues-fixtures'
import { hotBugs, workflowHarness } from './workflow-engine-fixtures'
import { deliverAlerts, workflowAttention } from './workflow-alerts'
import { applyOwnerAnswers, publishOwnerRequests } from './workflow-owner-requests'
import { serializeWorkflow } from './workflow-yaml'

const check = async () => {}

function fakeApprovals() {
  const answers: OwnerApprovalResolution[] = []
  const submit = vi.fn<OwnerApprovalsContext['submit']>(async (input) => ({
    status: 'pending',
    approvalId: 'approval',
    correlationId: input.correlationId
  }))
  const ownerApprovals: OwnerApprovalsContext = {
    submit,
    withdraw: async () => ({ withdrawn: true }),
    changes: async ({ cursor }) => {
      const items = answers.filter((item) => Number(item.cursor) > Number(cursor ?? 0))
      return { items, cursor: items.at(-1)?.cursor ?? cursor ?? null }
    }
  }
  const answer = (correlationId: string, optionId: string) =>
    answers.push({
      cursor: String(answers.length + 1),
      approvalId: 'approval',
      correlationId,
      projectKey: QUIRKY_KEY,
      state: 'answered',
      optionId,
      text: null,
      actor: 'owner',
      resolvedAt: 1
    })
  return { context: { ownerApprovals, contracts: { ownerApprovals: 1 } }, submit, answer }
}

it('starts the run whose offer the owner approved from their inbox', async () => {
  const h = workflowHarness()
  installExchange(h.store.connection())
  const host = fakeApprovals()
  h.saveWorkflow(hotBugs())
  const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
  await h.settle()

  expect(await publishOwnerRequests(h.store, host.context, QUIRKY_KEY, check)).toBe(0)
  host.answer(host.submit.mock.calls[0]?.[0].correlationId ?? '', 'approve')
  await applyOwnerAnswers(h.store, host.context, QUIRKY_KEY, h.engine, check)
  await h.settle()

  expect(h.detail(h.runOf(issue.id).id).state).toBe('active')
  expect(h.launchers.worktreeRun.launched).toHaveLength(1)
})

it('drops an answer to rule text that has since been replaced', async () => {
  const h = workflowHarness()
  installExchange(h.store.connection())
  const host = fakeApprovals()
  const uid = h.saveWorkflow(hotBugs())
  const propose = (name: string) =>
    h.engine.revisions.saveWorkflow(
      {
        projectKey: QUIRKY_KEY,
        slug: 'hot-bugs',
        yaml: serializeWorkflow(hotBugs({ name })),
        source: 'cli',
        byUser: false
      },
      HUMAN
    )
  propose('First')
  expect(await publishOwnerRequests(h.store, host.context, QUIRKY_KEY, check)).toBe(0)
  const stale = host.submit.mock.calls[0]?.[0]
  propose('Second')

  host.answer(stale?.correlationId ?? '', 'approve')
  const failures = await applyOwnerAnswers(h.store, host.context, QUIRKY_KEY, h.engine, check)

  expect(stale?.floor).toBe('scope-change')
  expect(failures).toBe(0)
  expect(h.engine.revisions.liveYaml(uid)).toContain('Hot bugs')
})

function alerting(contracts: Record<string, number>) {
  const h = workflowHarness()
  const db = h.store.connection()
  installExchange(db)
  h.ports.attention = (scope) => workflowAttention(scope, QUIRKY_KEY)
  const host = fakeApprovals()
  const context = { ...host.context, contracts }
  const send = vi.fn(async () => ({ delivered: true }))
  const lease = { jobId: randomUUID(), token: randomUUID() }
  const tick = async () => {
    const failures = await publishOwnerRequests(h.store, context, QUIRKY_KEY, check)
    // The harness clock runs ahead of the wall clock that decides what is due.
    db.exec('UPDATE workflow_alerts SET due=0')
    await deliverAlerts(h.store, QUIRKY_KEY, { projectAlerts: { send }, contracts }, lease)
    return failures
  }
  return { h, host, send, tick }
}

type Contracts = Record<string, number>

it.each<{
  host: string
  contracts: Contracts
  error: string | null
  alerts: number
  submits: number
  failures: number
}>([
  { host: 'no inbox contract', contracts: {}, error: null, alerts: 1, submits: 0, failures: 0 },
  {
    host: 'a busy inbox',
    contracts: { ownerApprovals: 1 },
    error: 'host busy',
    alerts: 0,
    submits: 2,
    failures: 1
  },
  {
    host: 'a headless host',
    contracts: { ownerApprovals: 1 },
    error: 'owner_approvals_unavailable',
    alerts: 1,
    submits: 1,
    failures: 0
  }
])('announces an offer by exactly one route with $host', async (row) => {
  const { h, host, send, tick } = alerting(row.contracts)
  h.saveWorkflow(hotBugs())
  await h.fileIssue('Lock leak', { priority: 'urgent' })
  await h.settle()
  if (row.error) {
    host.submit.mockRejectedValueOnce(new Error(row.error))
  }

  expect(await tick()).toBe(row.failures)
  await tick()

  expect(send).toHaveBeenCalledTimes(row.alerts)
  expect(host.submit).toHaveBeenCalledTimes(row.submits)
})

it.each<{ contracts: Contracts; notices: number }>([
  { contracts: { ownerApprovals: 1 }, notices: 0 },
  { contracts: { ownerApprovals: 1, 'ownerApprovals.updates': 1 }, notices: 1 }
])('always alerts for a stuck step, since a notice is silent: $contracts', async (row) => {
  const { h, host, send, tick } = alerting(row.contracts)
  h.saveWorkflow(hotBugs({ approval: 'auto' }))
  const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
  await h.settle()
  h.endWork(h.runOf(issue.id).id, { state: 'running', attention: 'Waiting for input' })
  await h.settle()

  await tick()

  expect(send).toHaveBeenCalledTimes(1)
  expect(host.submit.mock.calls.filter(([input]) => input.informational)).toHaveLength(row.notices)
})
