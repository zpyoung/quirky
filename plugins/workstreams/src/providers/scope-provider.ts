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
  type ScopeAcquireResult,
  type ScopeChangesResult,
  type ScopeGetResult,
  type ScopeReleaseResult,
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
import { acquireScopeLease, releaseScopeLease, renewRestrictedLease } from './scope-lease-ops'
import { startScopeWorker } from './scope-worker-start'

export type ScopeProviderPorts = {
  sessions?: Context['sessions']
  executionLeases?: Context['executionLeases']
}

const savedFiling = z.object({ decision: z.object({ id: z.string() }) })

/** Implements all 7 frozen quirky.workstreams scope v1 provider handlers for Pipelines and generic consumers. */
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
    expectedMembershipRevision?: number,
    followUp = false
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
    const now = this.nowMs()
    const lease = this.db.getLease(leaseId)
    if (
      !lease ||
      lease.token !== token ||
      lease.scopeId !== scopeId ||
      lease.projectKey !== projectKey
    ) {
      return { ok: false, code: 'scope_denied', reason: 'Invalid or mismatched scope lease token.' }
    }
    const gone = {
      ok: false as const,
      code: 'scope_inactive' as const,
      reason: 'Scope lease has been released or expired.'
    }
    if (
      lease.releasedAt !== null ||
      (lease.expiresAt <= now && !lease.restricted && !(followUp && this.mayFollowUp(lease)))
    ) {
      return gone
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
    // an attached lease past its time only gets here to follow up.
    if (lease.expiresAt > now || !lease.restricted) {
      return { ok: true, lease, ws }
    }
    const renewed = renewRestrictedLease(this.db, ws, lease, now)
    return renewed ? { ok: true, lease: renewed, ws } : gone
  }

  /**
   * An expired lease no longer runs anything, but its holder may still ask again about a question
   * the owner already answered, as long as nobody has leased the scope since.
   */
  private mayFollowUp({ projectKey, scopeId, leaseId }: ScopeLeaseRecord): boolean {
    if (this.db.hasNewerLease(scopeId, leaseId)) {
      return false
    }
    return !!this.db
      .getWorkstream(projectKey, scopeId)
      ?.decisions.some(
        (decision) =>
          decision.state === 'settled' &&
          decision.answeredBy !== 'system' &&
          this.db.getReceipt(projectKey, `scope.decision-owner:${decision.id}`)?.result === leaseId
      )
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

  async release(projectKey: string, rawInput: unknown): Promise<ScopeReleaseResult> {
    const params = scopeReleaseParams.parse(rawInput)
    const result = await releaseScopeLease(this.db, this.ports, this.nowMs, projectKey, params)
    // a stop not yet confirmed still ends the run, so its questions can't be answered any more.
    if (result.status !== 'refused' || result.code === 'peer_unreachable') {
      const lease = this.db.getLease(params.leaseId)
      if (lease) {
        await this.decisions.withdrawRequestedDecisions(projectKey, params.scopeId, lease)
      }
    }
    return result
  }

  async startWorker(projectKey: string, rawInput: unknown): Promise<ScopeStartWorkerResult> {
    const params = scopeStartWorkerParams.parse(rawInput)
    return startScopeWorker(
      {
        db: this.db,
        ports: this.ports,
        nowMs: this.nowMs,
        validate: () =>
          this.validateLease(
            projectKey,
            params.leaseId,
            params.token,
            params.scopeId,
            params.expectedEpoch,
            params.expectedMembershipRevision
          )
      },
      projectKey,
      params
    )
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
      params.expectedEpoch,
      undefined,
      true
    )
    if (!check.ok) {
      // a card saved before the lease ran out stays filed, or its answer would match nothing.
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
      params.expectedEpoch,
      undefined,
      true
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
