import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { HUMAN, QUIRKY_TARGET } from '../../../issues/issues-fixtures'
import {
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from '../../../issues/workflows/workflow-engine-fixtures'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcRequest, RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'

// the production dispatcher and admission with only the issue handlers registered
vi.mock('./index', async () => ({
  ALL_RPC_METHODS: (await import('./issues')).ISSUES_METHODS
}))

const DESKTOP_UI: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }

const Reservation = z.object({ reservationId: z.string(), expiresAt: z.number() })

function reservationIdOf(response: RpcResponse): string {
  return response.ok ? Reservation.parse(response.result).reservationId : ''
}

const START_WORK = {
  agent: 'claude',
  session: { agentSessionId: 'session-1' },
  sessionLabel: 'Claude'
}

function issuesHost() {
  const workflows: WorkflowHarness = workflowHarness()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission and the issue handlers read only these runtime members.
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: 'build-box' }),
    registerSubscriptionCleanup: () => {},
    requireIssuesService: () => workflows.service,
    getIssueWorkflowEngine: () => workflows.engine,
    resolveIssueActor: async () => HUMAN
  } as unknown as QuirkyRuntimeService
  const dispatcher = new RpcDispatcher({ runtime })
  const call = (method: string, params: object) => {
    const request: RpcRequest = { id: 'rpc_1', authToken: 'token', method, params }
    return dispatcher.dispatch(request, DESKTOP_UI)
  }
  return { workflows, call }
}

/** An urgent bug a workflow asks about, with its approval card showing. */
async function issueWithOpenOffer() {
  const host = issuesHost()
  host.workflows.saveWorkflow(hotBugs())
  const issue = await host.workflows.fileIssue('Lock leak', { priority: 'urgent' })
  await host.workflows.settle()
  const run = host.workflows.runOf(issue.id)
  const offer = host.workflows.engine.runSummary(run.id).offer
  if (!offer) {
    throw new Error('the run has no open offer')
  }
  return { ...host, issue, run, offer }
}

describe('issues.reserveStart and issues.releaseStart', () => {
  it('holds the issue for one person at a time until they release it', async () => {
    const { workflows, call } = issuesHost()
    const issue = await workflows.fileIssue('Lock leak')
    const params = { id: issue.id, target: QUIRKY_TARGET }

    const first = await call('issues.reserveStart', params)
    const second = await call('issues.reserveStart', params)
    const released = await call('issues.releaseStart', { reservationId: reservationIdOf(first) })
    const third = await call('issues.reserveStart', params)

    expect(first).toMatchObject({
      ok: true,
      result: { reservationId: expect.any(String), expiresAt: expect.any(Number) }
    })
    expect(second).toMatchObject({
      ok: false,
      error: { code: 'conflict', data: { reason: 'start_in_progress' } }
    })
    expect(released).toMatchObject({ ok: true })
    expect(third).toMatchObject({ ok: true })
  })

  it('drops a run that has not launched and takes its approval card down', async () => {
    const { workflows, call, issue, run, offer } = await issueWithOpenOffer()

    const reserved = await call('issues.reserveStart', { id: issue.id, target: QUIRKY_TARGET })

    expect(reserved).toMatchObject({ ok: true })
    expect(workflows.engine.runSummary(run.id).state).toBe('dropped')
    expect(workflows.attention.resolved).toContainEqual({
      subject: { kind: 'offer', offerId: offer.id },
      outcome: 'ended'
    })
  })

  it('refuses once a workflow launched the issue, and names the workflow', async () => {
    const { workflows, call, issue, run, offer } = await issueWithOpenOffer()
    await workflows.engine.approve({ offerId: offer.id }, HUMAN)
    await workflows.settle()

    const reserved = await call('issues.reserveStart', { id: issue.id, target: QUIRKY_TARGET })

    expect(reserved).toMatchObject({
      ok: false,
      error: {
        code: 'conflict',
        data: { reason: 'workflow_running', runId: run.id, workflowName: 'Hot bugs' }
      }
    })
  })
})

describe('issues.startWork', () => {
  it('drops a run that has not launched when no reservation was taken', async () => {
    const { workflows, call, issue, run, offer } = await issueWithOpenOffer()

    const started = await call('issues.startWork', {
      id: issue.id,
      target: QUIRKY_TARGET,
      ...START_WORK
    })

    expect(started).toMatchObject({ ok: true, result: { issue: { id: issue.id } } })
    expect(workflows.engine.runSummary(run.id).state).toBe('dropped')
    expect(workflows.attention.resolved).toContainEqual({
      subject: { kind: 'offer', offerId: offer.id },
      outcome: 'ended'
    })
  })

  it('consumes the reservation id, and refuses one that was released', async () => {
    const { workflows, call } = issuesHost()
    const issue = await workflows.fileIssue('Lock leak')
    const reserved = await call('issues.reserveStart', { id: issue.id, target: QUIRKY_TARGET })
    const reservationId = reservationIdOf(reserved)

    const started = await call('issues.startWork', {
      id: issue.id,
      target: QUIRKY_TARGET,
      reservationId,
      ...START_WORK
    })
    const again = await call('issues.startWork', {
      id: issue.id,
      target: QUIRKY_TARGET,
      reservationId,
      ...START_WORK
    })

    expect(started).toMatchObject({ ok: true })
    expect(again).toMatchObject({
      ok: false,
      error: { code: 'conflict', data: { reason: 'reservation_lost' } }
    })
  })
})
