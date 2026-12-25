import {
  handleScopeAcquire,
  handleScopeRelease,
  refuseReceipt,
  stableFixtureId,
  validateStoredLease,
  type LeaseStoreContext,
  type StoredScope
} from './fake-workstreams-leases'
import {
  scopeChangesParams,
  scopeChangesResult,
  scopeGetParams,
  scopeGetResult,
  scopeReportParams,
  scopeReportResult,
  scopeRequestDecisionParams,
  scopeRequestDecisionResult,
  scopeStartWorkerParams,
  scopeStartWorkerResult,
  type ScopeChangesResult,
  type ScopeEvent,
  type ScopeGetResult,
  type ScopeMember,
  type ScopeReportResult,
  type ScopeRequestDecisionResult,
  type ScopeSnapshot,
  type ScopeStartWorkerResult
} from './workstreams-scope-v1'
import {
  scopeTestMetadataParams,
  scopeTestMetadataResult,
  type ScopeTestMetadataResult
} from './workstreams-test-metadata-v1'
import {
  scopeDecisionStatusParams,
  type ScopeDecisionStatusResult
} from './workstreams-decision-status-v1'

const PNPM_PROJECT: ScopeTestMetadataResult = {
  status: 'read',
  facts: {
    node: { hasTestScript: true, packageManager: null },
    python: null,
    cargo: null,
    lockfiles: ['pnpm-lock.yaml'],
    unreadable: []
  }
}

export type WorkstreamsFaults = {
  failNextAcquireWithTimeout?: boolean
  failNextStartWorkerWithTimeout?: boolean
  peerOfflineHostIds?: Set<string>
}

/**
 * Stateful, fault-injectable fake Workstreams v1 scope provider.
 * Enforces fenced epochs, membership revisions, exclusive leases, operation-ID
 * receipts, restricted one-off boundaries, and resumable event cursors.
 */
export class FakeWorkstreamsProvider {
  private readonly scopes = new Map<string, StoredScope>()
  private readonly receipts = new Map<string, unknown>()
  private readonly events: ScopeEvent[] = []
  private readonly deletedWorkspaces = new Set<string>()
  private readonly testMetadata = new Map<string, ScopeTestMetadataResult>()
  readonly faults: WorkstreamsFaults = {}
  private seq = 0
  private readonly nowMs: () => number

  constructor(options?: { nowMs?: () => number }) {
    this.nowMs = options?.nowMs ?? Date.now
  }

  private leaseCtx(): LeaseStoreContext {
    return {
      scopes: this.scopes,
      receipts: this.receipts,
      nowMs: this.nowMs,
      shouldTimeoutAcquire: () => {
        if (this.faults.failNextAcquireWithTimeout) {
          this.faults.failNextAcquireWithTimeout = false
          return true
        }
        return false
      }
    }
  }

  seedScope(input: {
    scopeId: string
    owner?: string
    projectKey: string
    members: ScopeMember[]
    workerLimit?: number
    canUseLiaison?: boolean
  }): ScopeSnapshot {
    const snapshot: ScopeSnapshot = {
      scopeId: input.scopeId,
      owner: input.owner ?? 'owner',
      projectKey: input.projectKey,
      active: true,
      restricted: false,
      listedInWorkstreams: true,
      lifecycleEpoch: 1,
      membershipRevision: 1,
      orchestratorSessionId: stableFixtureId('orch', input.scopeId),
      members: input.members,
      capabilities: {
        canExpandMembers: true,
        canUseLiaison: input.canUseLiaison ?? true,
        canReopen: true,
        workerLimit: input.workerLimit ?? 4,
        supportsRemoteWorkers: true
      }
    }
    this.scopes.set(input.scopeId, {
      snapshot,
      lease: null,
      activeWorkers: new Set(),
      decisions: new Map()
    })
    return structuredClone(snapshot)
  }

  /** Replaces what a workspace's manifests say; unseeded workspaces are pnpm projects. */
  seedTestMetadata(workspaceId: string, result: ScopeTestMetadataResult): void {
    this.testMetadata.set(workspaceId, result)
  }

  closeScope(scopeId: string, reason = 'closed_by_owner'): void {
    const stored = this.scopes.get(scopeId)
    if (!stored) {
      return
    }
    stored.snapshot = {
      ...stored.snapshot,
      active: false,
      lifecycleEpoch: stored.snapshot.lifecycleEpoch + 1
    }
    stored.lease = null
    this.emit(stored.snapshot, { kind: 'scope.closed', reason })
  }

  reopenScope(scopeId: string): boolean {
    const stored = this.scopes.get(scopeId)
    if (!stored || !stored.snapshot.capabilities.canReopen) {
      return false
    }
    stored.snapshot = {
      ...stored.snapshot,
      active: true,
      lifecycleEpoch: stored.snapshot.lifecycleEpoch + 1
    }
    this.emit(stored.snapshot, { kind: 'scope.reopened' })
    return true
  }

  removeMember(scopeId: string, memberKey: string): void {
    const stored = this.scopes.get(scopeId)
    const member = stored?.snapshot.members.find((m) => m.memberKey === memberKey)
    if (!stored || !member) {
      return
    }
    stored.snapshot = {
      ...stored.snapshot,
      membershipRevision: stored.snapshot.membershipRevision + 1,
      members: stored.snapshot.members.filter((m) => m.memberKey !== memberKey)
    }
    this.emit(stored.snapshot, {
      kind: 'scope.member.removed',
      memberKey,
      workspaceId: member.workspaceId
    })
  }

  settleDecision(input: {
    scopeId: string
    decisionId: string
    optionId: string | null
    text: string | null
    settledBy: 'owner' | 'paired-device' | 'liaison' | 'system'
    actor?: string | null
  }): boolean {
    const stored = this.scopes.get(input.scopeId)
    const entry = stored?.decisions.get(input.decisionId)
    if (!stored || !entry || entry.settled) {
      return false
    }
    entry.settled = true
    this.emit(stored.snapshot, {
      kind: 'scope.decision.settled',
      decisionId: input.decisionId,
      correlationId: entry.correlationId,
      optionId: input.optionId,
      text: input.text,
      settledBy: input.settledBy,
      actor: input.actor ?? null
    })
    return true
  }

  finishWorker(input: {
    scopeId: string
    sessionId: string
    memberKey?: string | null
    outcome: 'completed' | 'failed' | 'cancelled' | 'crashed' | 'timeout'
    summary?: string | null
  }): void {
    const stored = this.scopes.get(input.scopeId)
    if (!stored) {
      return
    }
    stored.activeWorkers.delete(input.sessionId)
    this.emit(stored.snapshot, {
      kind: 'scope.worker.ended',
      sessionId: input.sessionId,
      memberKey: input.memberKey ?? null,
      outcome: input.outcome,
      summary: input.summary ?? null
    })
  }

  listNormalWorkstreamIds(): string[] {
    return [...this.scopes.values()]
      .filter((s) => s.snapshot.listedInWorkstreams)
      .map((s) => s.snapshot.scopeId)
  }

  wasWorkspaceDeleted(workspaceId: string): boolean {
    return this.deletedWorkspaces.has(workspaceId)
  }

  handle(projectKey: string, name: string, rawInput: unknown): unknown {
    switch (name) {
      case 'scope.get':
        return this.scopeGet(projectKey, rawInput)
      case 'scope.changes':
        return this.scopeChanges(projectKey, rawInput)
      case 'scope.acquire':
        return handleScopeAcquire(this.leaseCtx(), projectKey, rawInput)
      case 'scope.release':
        return handleScopeRelease(this.leaseCtx(), projectKey, rawInput)
      case 'scope.startWorker':
        return this.scopeStartWorker(projectKey, rawInput)
      case 'scope.report':
        return this.scopeReport(projectKey, rawInput)
      case 'scope.requestDecision':
        return this.scopeRequestDecision(projectKey, rawInput)
      case 'scope.testMetadata':
        return this.scopeTestMetadata(projectKey, rawInput)
      case 'scope.decisionStatus':
        return this.scopeDecisionStatus(projectKey, rawInput)
      default:
        throw new Error(`unknown_method:${name}`)
    }
  }

  private scopeGet(projectKey: string, rawInput: unknown): ScopeGetResult {
    const { scopeId } = scopeGetParams.parse(rawInput)
    const stored = this.scopes.get(scopeId)
    if (!stored) {
      return scopeGetResult.parse({ found: false, reason: 'not_found' })
    }
    if (stored.snapshot.projectKey !== projectKey) {
      return scopeGetResult.parse({ found: false, reason: 'scope_denied' })
    }
    return scopeGetResult.parse({ found: true, snapshot: structuredClone(stored.snapshot) })
  }

  private scopeTestMetadata(projectKey: string, rawInput: unknown): ScopeTestMetadataResult {
    const { target } = scopeTestMetadataParams.parse(rawInput)
    const stored = target.kind === 'member' ? this.scopes.get(target.scopeId) : undefined
    const member =
      target.kind === 'member' && stored?.snapshot.projectKey === projectKey
        ? stored.snapshot.members.find((m) => m.memberKey === target.memberKey)
        : undefined
    if (target.kind === 'member' && !member) {
      return { status: 'unavailable', reason: 'not_found' }
    }
    if (member && member.hostId !== 'local') {
      return { status: 'unavailable', reason: 'peer_unsupported' }
    }
    const workspaceId = target.kind === 'workspace' ? target.workspaceId : member!.workspaceId
    return scopeTestMetadataResult.parse(this.testMetadata.get(workspaceId) ?? PNPM_PROJECT)
  }

  /** Every question the fake holds is the owner's; it has no liaison. */
  private scopeDecisionStatus(projectKey: string, rawInput: unknown): ScopeDecisionStatusResult {
    const { scopeId, correlationIds } = scopeDecisionStatusParams.parse(rawInput)
    const stored = this.scopes.get(scopeId)
    if (!stored || stored.snapshot.projectKey !== projectKey) {
      return { status: 'unavailable', reason: 'not_found' }
    }
    const decisions = [...stored.decisions]
      .filter(([, entry]) => correlationIds.includes(entry.correlationId))
      .map(([decisionId, entry]) => ({
        correlationId: entry.correlationId,
        decisionId,
        lifecycleEpoch: stored.snapshot.lifecycleEpoch,
        occurrence: 0,
        state: entry.settled ? ('settled' as const) : ('waiting-on-you' as const),
        responder: entry.settled ? null : ('owner' as const),
        respondBy: null,
        delivery: entry.settled ? null : ('sent' as const)
      }))
    return { status: 'read', decisions }
  }

  private scopeChanges(projectKey: string, rawInput: unknown): ScopeChangesResult {
    const query = scopeChangesParams.parse(rawInput)
    const visible = this.events.filter((event) => {
      const stored = this.scopes.get(event.scopeId)
      return (
        stored?.snapshot.projectKey === projectKey &&
        (!query.scopeId || event.scopeId === query.scopeId)
      )
    })
    // like the real feed, an unknown cursor reads from the start and the end echoes the cursor.
    const offset = visible.findIndex((e) => e.cursor === query.cursor) + 1
    const page = visible.slice(offset, offset + query.limit)
    return scopeChangesResult.parse({
      events: page,
      cursor: page.at(-1)?.cursor ?? query.cursor ?? null
    })
  }

  private scopeStartWorker(projectKey: string, rawInput: unknown): ScopeStartWorkerResult {
    const req = scopeStartWorkerParams.parse(rawInput)
    const key = `startWorker:${projectKey}:${req.operationId}`
    const prior = this.receipts.get(key)
    if (prior) {
      return scopeStartWorkerResult.parse(prior)
    }
    const refusal = validateStoredLease(
      this.leaseCtx(),
      projectKey,
      req.scopeId,
      req.leaseId,
      req.token,
      req.expectedEpoch,
      req.expectedMembershipRevision
    )
    if (refusal) {
      return refuseReceipt(this.receipts, key, req.operationId, refusal.code, refusal.reason)
    }
    const stored = this.scopes.get(req.scopeId)!
    const member = stored.snapshot.members.find((m) => m.memberKey === req.memberKey)
    if (!member) {
      const code = stored.snapshot.restricted ? 'restricted_scope_violation' : 'not_found'
      return refuseReceipt(this.receipts, key, req.operationId, code, 'Member not in scope')
    }
    if (this.faults.peerOfflineHostIds?.has(member.hostId)) {
      return refuseReceipt(
        this.receipts,
        key,
        req.operationId,
        'peer_unreachable',
        `Peer ${member.hostId} offline`
      )
    }
    if (stored.snapshot.restricted) {
      for (const earlier of stored.activeWorkers) {
        if (stored.activeWorkers.size < stored.snapshot.capabilities.workerLimit) {
          break
        }
        stored.activeWorkers.delete(earlier)
      }
    }
    if (stored.activeWorkers.size >= stored.snapshot.capabilities.workerLimit) {
      return refuseReceipt(
        this.receipts,
        key,
        req.operationId,
        'worker_limit_reached',
        'Worker limit reached'
      )
    }
    const sessionId = stableFixtureId('sess', `${req.scopeId}:${req.operationId}`)
    stored.activeWorkers.add(sessionId)
    const response: ScopeStartWorkerResult = {
      status: 'started',
      operationId: req.operationId,
      sessionId,
      surface: 'chat',
      agent: req.agent,
      model: req.model ?? null,
      startedAt: new Date(this.nowMs()).toISOString()
    }
    this.receipts.set(key, response)
    if (this.faults.failNextStartWorkerWithTimeout) {
      this.faults.failNextStartWorkerWithTimeout = false
      throw new Error('simulated_timeout_after_commit')
    }
    return scopeStartWorkerResult.parse(response)
  }

  private scopeReport(projectKey: string, rawInput: unknown): ScopeReportResult {
    const req = scopeReportParams.parse(rawInput)
    const key = `report:${projectKey}:${req.operationId}`
    const prior = this.receipts.get(key)
    if (prior) {
      return scopeReportResult.parse(prior)
    }
    const refusal = validateStoredLease(
      this.leaseCtx(),
      projectKey,
      req.scopeId,
      req.leaseId,
      req.token,
      req.expectedEpoch
    )
    if (refusal) {
      return refuseReceipt(this.receipts, key, req.operationId, refusal.code, refusal.reason)
    }
    const recorded: ScopeReportResult = {
      status: 'recorded',
      operationId: req.operationId,
      receiptId: stableFixtureId('rcpt', req.operationId)
    }
    this.receipts.set(key, recorded)
    return recorded
  }

  private scopeRequestDecision(projectKey: string, rawInput: unknown): ScopeRequestDecisionResult {
    const req = scopeRequestDecisionParams.parse(rawInput)
    const key = `decision:${projectKey}:${req.operationId}`
    const prior = this.receipts.get(key)
    if (prior) {
      return scopeRequestDecisionResult.parse(prior)
    }
    const refusal = validateStoredLease(
      this.leaseCtx(),
      projectKey,
      req.scopeId,
      req.leaseId,
      req.token,
      req.expectedEpoch
    )
    if (refusal) {
      return refuseReceipt(this.receipts, key, req.operationId, refusal.code, refusal.reason)
    }
    const stored = this.scopes.get(req.scopeId)!
    const decisionId = stableFixtureId('dec', `${req.scopeId}:${req.operationId}`)
    stored.decisions.set(decisionId, { correlationId: req.correlationId, settled: false })
    const filed: ScopeRequestDecisionResult = {
      status: 'filed',
      operationId: req.operationId,
      decisionId
    }
    this.receipts.set(key, filed)
    return filed
  }

  private emit(snapshot: ScopeSnapshot, details: Record<string, unknown>): void {
    this.seq += 1
    const eventId = `ev_${this.seq}`
    this.events.push({
      ...details,
      eventId,
      cursor: eventId,
      scopeId: snapshot.scopeId,
      lifecycleEpoch: snapshot.lifecycleEpoch,
      membershipRevision: snapshot.membershipRevision,
      at: new Date(this.nowMs()).toISOString()
    } as ScopeEvent)
  }
}
