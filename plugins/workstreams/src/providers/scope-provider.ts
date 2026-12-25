import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  scopeChangesParams,
  scopeChangesResult,
  scopeGetParams,
  scopeGetResult,
  scopeReleaseParams,
  scopeReportParams,
  scopeReportResult,
  scopeRequestDecisionParams,
  scopeRequestDecisionResult,
  scopeStartWorkerParams,
  scopeStartWorkerResult,
  type ScopeAcquireResult,
  type ScopeChangesResult,
  type ScopeGetResult,
  type ScopeReleaseResult,
  type ScopeRenewResult,
  type ScopeReportResult,
  type ScopeRequestDecisionResult,
  type ScopeStartWorkerResult
} from '../contracts/scope-v1'
import type { WorkstreamCoordination } from '../domain/workstream-coordination'
import type { WorkstreamDecisions } from '../domain/workstream-decisions'
import type { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { ScopeLeaseRecord, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'
import {
  deliverPipelineHandoffs,
  PIPELINE_APPLIED_REPORT_KIND,
  queuePipelineHandoff
} from '../domain/pipeline-handoff-delivery'
import {
  acquireScopeLease,
  liveWorkers,
  releaseScopeLease,
  renewHostLease,
  renewScopeLease,
  stopWorkerSessions
} from './scope-lease-ops'
import { renewLeaseForHost } from './scope-lease-renewal'

export type ScopeProviderPorts = {
  sessions?: Context['sessions']
  executionLeases?: Context['executionLeases']
}

const savedFiling = z.object({ decision: z.object({ id: z.string() }) })

/** Implements the quirky.workstreams scope v1 provider handlers for Pipelines and generic consumers. */
export class WorkstreamsScopeProvider {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly lifecycle: WorkstreamLifecycle,
    private readonly coordination: WorkstreamCoordination,
    private readonly decisions: WorkstreamDecisions,
    private readonly ports: ScopeProviderPorts,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  private validateLease(
    projectKey: string,
    leaseId: string,
    token: string,
    scopeId: string,
    expectedEpoch?: number,
    expectedMembershipRevision?: number
  ):
    | { ok: true; lease: ScopeLeaseRecord; ws: WorkstreamRecord }
    | {
        ok: false
        code:
          | 'not_found'
          | 'scope_inactive'
          | 'epoch_mismatch'
          | 'membership_mismatch'
          | 'scope_denied'
        reason: string
      } {
    const lease = this.db.getLease(leaseId)
    if (
      !lease ||
      lease.token !== token ||
      lease.scopeId !== scopeId ||
      lease.projectKey !== projectKey
    ) {
      return { ok: false, code: 'scope_denied', reason: 'Invalid or mismatched scope lease token.' }
    }
    const ws = this.db.getWorkstream(projectKey, scopeId)
    if (!ws) {
      return { ok: false, code: 'not_found', reason: 'Scope not found.' }
    }
    if (ws.status !== 'active') {
      return { ok: false, code: 'scope_inactive', reason: `Scope is ${ws.status}.` }
    }
    if (expectedEpoch !== undefined && ws.lifecycleEpoch !== expectedEpoch) {
      return { ok: false, code: 'epoch_mismatch', reason: 'Stale lifecycle epoch.' }
    }
    if (lease.lifecycleEpoch !== ws.lifecycleEpoch) {
      return { ok: false, code: 'epoch_mismatch', reason: 'Lease belongs to an earlier epoch.' }
    }
    if (
      expectedMembershipRevision !== undefined &&
      ws.membershipRevision !== expectedMembershipRevision
    ) {
      return { ok: false, code: 'membership_mismatch', reason: 'Stale membership revision.' }
    }
    const renewed = renewScopeLease(this.db, leaseId, this.nowMs())
    if (!renewed) {
      return {
        ok: false,
        code: 'scope_inactive',
        reason: 'Scope lease has been released or replaced.'
      }
    }
    return { ok: true, lease: renewed, ws }
  }

  get(projectKey: string, rawInput: unknown): ScopeGetResult {
    const params = scopeGetParams.parse(rawInput)
    const ws = this.db.getWorkstream(projectKey, params.scopeId)
    if (!ws) {
      return scopeGetResult.parse({ found: false, reason: 'not_found' })
    }
    return scopeGetResult.parse({ found: true, snapshot: this.lifecycle.toScopeSnapshot(ws) })
  }

  changes(projectKey: string, rawInput: unknown): ScopeChangesResult {
    const params = scopeChangesParams.parse(rawInput)
    const page = this.db.listScopeEvents(projectKey, params)
    return scopeChangesResult.parse(page)
  }

  acquire(
    projectKey: string,
    consumerPluginKey: string,
    rawInput: unknown
  ): Promise<ScopeAcquireResult> {
    return acquireScopeLease(
      this.db,
      this.lifecycle,
      this.ports.executionLeases,
      this.nowMs,
      projectKey,
      consumerPluginKey,
      rawInput
    )
  }

  async renew(
    projectKey: string,
    consumerPluginKey: string,
    rawInput: unknown
  ): Promise<ScopeRenewResult> {
    return renewLeaseForHost(
      this.db,
      this.lifecycle,
      this.ports.executionLeases,
      (scopeId, token, { leaseId, lifecycleEpoch, membershipRevision }) =>
        this.validateLease(projectKey, leaseId, token, scopeId, lifecycleEpoch, membershipRevision),
      projectKey,
      consumerPluginKey,
      rawInput
    )
  }

  async release(projectKey: string, rawInput: unknown): Promise<ScopeReleaseResult> {
    const params = scopeReleaseParams.parse(rawInput)
    const result = await releaseScopeLease(
      this.db,
      this.ports.sessions,
      this.ports.executionLeases,
      this.nowMs,
      projectKey,
      params
    )
    if (result.status !== 'refused') {
      const lease = this.db.getLease(params.leaseId)
      if (lease) {
        await this.decisions.withdrawRequestedDecisions(projectKey, params.scopeId, lease)
      }
    }
    return result
  }

  async startWorker(projectKey: string, rawInput: unknown): Promise<ScopeStartWorkerResult> {
    const params = scopeStartWorkerParams.parse(rawInput)
    const prior = this.db.getReceipt(projectKey, `scope.startWorker:${params.operationId}`)
    if (prior) {
      return scopeStartWorkerResult.parse(prior.result)
    }
    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch,
      params.expectedMembershipRevision
    )
    if (!check.ok) {
      return scopeStartWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: check.code,
        reason: check.reason
      })
    }
    const { ws } = check
    const member = ws.members.find((m) => m.memberKey === params.memberKey)
    if (!member) {
      return scopeStartWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: ws.restricted ? 'restricted_scope_violation' : 'not_found',
        reason: `Member ${params.memberKey} is not in scope ${ws.id}.`
      })
    }
    if (ws.restricted) {
      await this.endEarlierOneOffWorkers(projectKey, ws, params.operationId)
    }
    if (liveWorkers(ws).length >= ws.workerCap) {
      return scopeStartWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'worker_limit_reached',
        reason: `Worker limit (${ws.workerCap}) reached for scope ${ws.id}.`
      })
    }

    if (this.ports.executionLeases) {
      const host = await renewHostLease(this.db, this.ports.executionLeases, ws, check.lease)
      if (!host.ok) {
        return scopeStartWorkerResult.parse({
          status: 'refused',
          operationId: params.operationId,
          code: 'scope_denied',
          reason: host.reason
        })
      }
    }

    const now = this.nowMs()
    let sessionId = `wsess_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    let surface: 'chat' | 'terminal' = params.interactive ? 'terminal' : 'chat'
    let startedAt = new Date(now).toISOString()
    let model = params.model ?? null

    if (this.ports.sessions) {
      const launched = await this.ports.sessions.launch({
        operationId: `scope-worker:${params.operationId}`,
        projectKey,
        workspaceId: member.workspaceId,
        hostId: params.hostId,
        agent: params.agent,
        model: params.model,
        effort: params.effort,
        prompt: params.prompt,
        continueSessionId: params.continueSessionId,
        interactive: params.interactive,
        leaseId: params.leaseId
      })
      if (launched.status !== 'started') {
        const code =
          launched.code === 'worker_cap_reached'
            ? 'worker_limit_reached'
            : launched.code === 'peer_offline'
              ? 'peer_unreachable'
              : 'scope_denied'
        return scopeStartWorkerResult.parse({
          status: 'refused',
          operationId: params.operationId,
          code,
          reason: launched.reason
        })
      }
      sessionId = launched.sessionId
      surface = launched.surface
      startedAt = launched.startedAt
      model = launched.model
    }

    // read again: reports and a release can change the scope while the agent starts.
    const current = this.db.getWorkstream(projectKey, ws.id)
    if (!current || (current.restricted && current.status !== 'active')) {
      await this.ports.sessions?.stop({
        operationId: `scope-worker-late:${params.operationId}`,
        projectKey,
        sessionId
      })
      return scopeStartWorkerResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'scope_inactive',
        reason: 'Scope was released while its agent was starting.'
      })
    }
    const prevRev = current.revision
    current.sessions.push({
      sessionId,
      role: 'worker',
      memberKey: member.memberKey,
      hostId: params.hostId,
      agent: params.agent,
      model,
      startedAt,
      stoppedAt: null
    })
    current.revision += 1
    current.updatedAt = now
    this.db.updateWorkstreamCas(current, prevRev)

    const result: ScopeStartWorkerResult = scopeStartWorkerResult.parse({
      status: 'started',
      operationId: params.operationId,
      sessionId,
      surface,
      agent: params.agent,
      model,
      startedAt
    })
    this.db.saveReceipt(
      projectKey,
      `scope.startWorker:${params.operationId}`,
      'scope.startWorker',
      result,
      now
    )
    return result
  }

  /**
   * A one-off run asks for one agent per stage, in turn, and only once the stage before it was
   * handed over, so its earlier agents are closed to give their slot to the next one.
   */
  private async endEarlierOneOffWorkers(
    projectKey: string,
    ws: WorkstreamRecord,
    operationId: string
  ): Promise<void> {
    const live = liveWorkers(ws)
    const toEnd = live.slice(0, Math.max(0, live.length - ws.workerCap + 1))
    if (toEnd.length === 0) {
      return
    }
    const prevRev = ws.revision
    await stopWorkerSessions(
      this.ports.sessions,
      projectKey,
      toEnd,
      `scope-worker-handover:${operationId}`
    )
    for (const session of toEnd) {
      session.stoppedAt = new Date(this.nowMs()).toISOString()
    }
    ws.revision += 1
    ws.updatedAt = this.nowMs()
    this.db.updateWorkstreamCas(ws, prevRev)
  }

  report(projectKey: string, rawInput: unknown): ScopeReportResult {
    const params = scopeReportParams.parse(rawInput)
    const prior = this.db.getReceipt(projectKey, `scope.report:${params.operationId}`)
    if (prior) {
      return scopeReportResult.parse(prior.result)
    }
    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!check.ok) {
      return scopeReportResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: check.code,
        reason: check.reason
      })
    }
    const recorded = this.coordination.recordActivity({
      projectKey,
      workstreamId: params.scopeId,
      kind: 'report',
      actor: check.lease.consumerPluginKey,
      summary: params.summary,
      payload: {
        kind: params.kind,
        subject: params.subject ?? null,
        mirrorToLiaison: params.mirrorToLiaison,
        ...params.payload
      }
    })
    if (!recorded.ok) {
      return scopeReportResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'not_found',
        reason: recorded.reason
      })
    }
    if (params.kind === PIPELINE_APPLIED_REPORT_KIND) {
      queuePipelineHandoff(this.db, recorded.workstream, recorded.activityId, this.nowMs())
    }
    const result: ScopeReportResult = scopeReportResult.parse({
      status: 'recorded',
      operationId: params.operationId,
      receiptId: recorded.activityId
    })
    this.db.saveReceipt(
      projectKey,
      `scope.report:${params.operationId}`,
      'scope.report',
      result,
      this.nowMs()
    )
    return result
  }

  /** Hands queued pipeline-applied reports to each workstream's coordinator session. */
  async deliverPipelineHandoffs(projectKey: string): Promise<void> {
    await deliverPipelineHandoffs(this.db, this.ports.sessions, projectKey, this.nowMs)
  }

  /** The decision an earlier request under this id saved, unless it was since withdrawn. */
  private savedDecision(projectKey: string, scopeId: string, operationId: string) {
    const saved = savedFiling.safeParse(this.db.getReceipt(projectKey, operationId)?.result)
    const decision = this.db
      .getWorkstream(projectKey, scopeId)
      ?.decisions.find((entry) => entry.id === saved.data?.decision.id)
    return decision?.answeredBy === 'system' ? undefined : decision
  }

  async requestDecision(
    projectKey: string,
    rawInput: unknown
  ): Promise<ScopeRequestDecisionResult> {
    const params = scopeRequestDecisionParams.parse(rawInput)
    const prior = this.db.getReceipt(projectKey, `scope.requestDecision:${params.operationId}`)
    if (prior) {
      return scopeRequestDecisionResult.parse(prior.result)
    }
    const check = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!check.ok) {
      // a card saved before the lease was lost stays filed, or its answer would match nothing.
      const saved =
        check.code === 'scope_inactive'
          ? this.savedDecision(projectKey, params.scopeId, `scope-dec:${params.operationId}`)
          : null
      return scopeRequestDecisionResult.parse(
        saved
          ? { status: 'filed', operationId: params.operationId, decisionId: saved.id }
          : {
              status: 'refused',
              operationId: params.operationId,
              code: check.code,
              reason: check.reason
            }
      )
    }
    const filed = await this.decisions.requestDecision({
      operationId: `scope-dec:${params.operationId}`,
      projectKey,
      workstreamId: params.scopeId,
      expectedEpoch: params.expectedEpoch,
      question: `${check.ws.name}: ${params.title}\n\n${params.body}`.slice(0, 2000),
      options: params.options,
      floor: params.floor === 'required-stage' ? 'irreversible' : null,
      correlationId: params.correlationId,
      requestedBy: check.lease.consumerPluginKey
    })
    if (!filed.ok) {
      return scopeRequestDecisionResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: filed.code === 'epoch_mismatch' ? 'epoch_mismatch' : 'scope_inactive',
        reason: filed.reason
      })
    }
    this.db.saveReceipt(
      projectKey,
      `scope.decision-owner:${filed.decision.id}`,
      'scope.decision-owner',
      check.lease.leaseId,
      this.nowMs()
    )
    const current = this.validateLease(
      projectKey,
      params.leaseId,
      params.token,
      params.scopeId,
      params.expectedEpoch
    )
    if (!current.ok) {
      await this.decisions.withdrawRequestedDecisions(projectKey, params.scopeId, check.lease)
      return scopeRequestDecisionResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: current.code,
        reason: current.reason
      })
    }
    const result: ScopeRequestDecisionResult = scopeRequestDecisionResult.parse({
      status: 'filed',
      operationId: params.operationId,
      decisionId: filed.decision.id
    })
    this.db.saveReceipt(
      projectKey,
      `scope.requestDecision:${params.operationId}`,
      'scope.requestDecision',
      result,
      this.nowMs()
    )
    return result
  }
}
