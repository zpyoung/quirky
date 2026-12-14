import { createHash, randomUUID } from 'node:crypto'
import {
  scopeAcquireParams,
  scopeAcquireResult,
  scopeReleaseParams,
  scopeReleaseResult,
  type ScopeAcquireResult,
  type ScopeLease,
  type ScopeRefusalCode,
  type ScopeReleaseResult,
  type ScopeSnapshot
} from './workstreams-scope-v1'

export type StoredScope = {
  snapshot: ScopeSnapshot
  lease: ScopeLease | null
  activeWorkers: Set<string>
  decisions: Map<string, { correlationId: string; settled: boolean }>
}

export type LeaseStoreContext = {
  scopes: Map<string, StoredScope>
  receipts: Map<string, unknown>
  nowMs: () => number
  shouldTimeoutAcquire: () => boolean
}

export function stableFixtureId(prefix: string, seed: string): string {
  return `${prefix}_${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`
}

export function refuseReceipt(
  receipts: Map<string, unknown>,
  key: string,
  operationId: string,
  code: ScopeRefusalCode,
  reason: string
): { status: 'refused'; operationId: string; code: ScopeRefusalCode; reason: string } {
  const value = { status: 'refused' as const, operationId, code, reason }
  receipts.set(key, value)
  return value
}

export function validateStoredLease(
  ctx: LeaseStoreContext,
  projectKey: string,
  scopeId: string,
  leaseId: string,
  token: string,
  expectedEpoch: number,
  expectedMembershipRevision?: number
): { code: ScopeRefusalCode; reason: string } | null {
  const stored = ctx.scopes.get(scopeId)
  if (!stored || stored.snapshot.projectKey !== projectKey) {
    return { code: 'scope_denied', reason: 'Scope not accessible in project' }
  }
  if (!stored.snapshot.active) {
    return { code: 'scope_inactive', reason: 'Scope is no longer active' }
  }
  if (
    !stored.lease ||
    stored.lease.leaseId !== leaseId ||
    stored.lease.token !== token ||
    stored.lease.expiresAt <= ctx.nowMs()
  ) {
    return { code: 'epoch_mismatch', reason: 'Lease is invalid or expired' }
  }
  if (stored.snapshot.lifecycleEpoch !== expectedEpoch) {
    return { code: 'epoch_mismatch', reason: 'Stale lifecycle epoch' }
  }
  if (
    expectedMembershipRevision !== undefined &&
    stored.snapshot.membershipRevision !== expectedMembershipRevision
  ) {
    return { code: 'membership_mismatch', reason: 'Stale membership revision' }
  }
  return null
}

function makeLease(operationId: string, snapshot: ScopeSnapshot, nowMs: number): ScopeLease {
  return {
    leaseId: stableFixtureId('lease', operationId),
    token: randomUUID().replace(/-/g, ''),
    scopeId: snapshot.scopeId,
    lifecycleEpoch: snapshot.lifecycleEpoch,
    membershipRevision: snapshot.membershipRevision,
    restricted: snapshot.restricted,
    expiresAt: nowMs + 30 * 60_000
  }
}

export function handleScopeAcquire(
  ctx: LeaseStoreContext,
  projectKey: string,
  rawInput: unknown
): ScopeAcquireResult {
  const req = scopeAcquireParams.parse(rawInput)
  const key = `acquire:${projectKey}:${req.operationId}`
  const prior = ctx.receipts.get(key)
  if (prior) {
    return scopeAcquireResult.parse(prior)
  }

  let lease: ScopeLease
  let snapshot: ScopeSnapshot
  if (req.mode === 'attach') {
    const stored = ctx.scopes.get(req.scopeId)
    if (!stored) {
      return refuseReceipt(ctx.receipts, key, req.operationId, 'not_found', 'Scope does not exist')
    }
    if (stored.snapshot.projectKey !== projectKey) {
      return refuseReceipt(ctx.receipts, key, req.operationId, 'scope_denied', 'Project mismatch')
    }
    if (!stored.snapshot.active) {
      return refuseReceipt(ctx.receipts, key, req.operationId, 'scope_inactive', 'Scope inactive')
    }
    if (stored.snapshot.lifecycleEpoch !== req.expectedEpoch) {
      return refuseReceipt(ctx.receipts, key, req.operationId, 'epoch_mismatch', 'Stale epoch')
    }
    if (stored.snapshot.membershipRevision !== req.expectedMembershipRevision) {
      return refuseReceipt(
        ctx.receipts,
        key,
        req.operationId,
        'membership_mismatch',
        'Stale membership revision'
      )
    }
    if (stored.lease) {
      return refuseReceipt(ctx.receipts, key, req.operationId, 'already_leased', 'Already leased')
    }
    lease = makeLease(req.operationId, stored.snapshot, ctx.nowMs())
    stored.lease = lease
    snapshot = stored.snapshot
  } else {
    for (const existing of ctx.scopes.values()) {
      if (
        existing.snapshot.active &&
        existing.snapshot.members.some((m) => m.workspaceId === req.workspaceId)
      ) {
        const code = existing.snapshot.restricted ? 'already_leased' : 'workspace_in_other_scope'
        return refuseReceipt(ctx.receipts, key, req.operationId, code, 'Workspace already held')
      }
    }
    const scopeId = stableFixtureId('oneoff', `${projectKey}:${req.operationId}`)
    snapshot = {
      scopeId,
      owner: 'owner',
      projectKey,
      active: true,
      restricted: true,
      listedInWorkstreams: false,
      lifecycleEpoch: 1,
      membershipRevision: 1,
      orchestratorSessionId: stableFixtureId('orch', scopeId),
      members: [
        {
          memberKey: 'primary',
          workspaceId: req.workspaceId,
          hostId: req.hostId,
          repoId: null,
          label: req.workspaceLabel,
          kind: req.workspaceId.startsWith('folder:') ? 'folder' : 'git',
          ownership: 'attached',
          remote: req.hostId !== 'local'
        }
      ],
      capabilities: {
        canExpandMembers: false,
        canUseLiaison: false,
        canReopen: false,
        workerLimit: req.workerLimit,
        supportsRemoteWorkers: true
      }
    }
    lease = makeLease(req.operationId, snapshot, ctx.nowMs())
    ctx.scopes.set(scopeId, { snapshot, lease, activeWorkers: new Set(), decisions: new Map() })
  }

  const response: ScopeAcquireResult = {
    status: 'acquired',
    operationId: req.operationId,
    lease,
    snapshot: structuredClone(snapshot)
  }
  ctx.receipts.set(key, response)
  if (ctx.shouldTimeoutAcquire()) {
    throw new Error('simulated_timeout_after_commit')
  }
  return scopeAcquireResult.parse(response)
}

export function handleScopeRelease(
  ctx: LeaseStoreContext,
  projectKey: string,
  rawInput: unknown
): ScopeReleaseResult {
  const req = scopeReleaseParams.parse(rawInput)
  const key = `release:${projectKey}:${req.operationId}`
  const prior = ctx.receipts.get(key)
  if (prior) {
    return scopeReleaseResult.parse(prior)
  }
  const stored = ctx.scopes.get(req.scopeId)
  if (!stored || stored.snapshot.projectKey !== projectKey) {
    return refuseReceipt(ctx.receipts, key, req.operationId, 'scope_denied', 'Unknown scope')
  }
  if (!stored.lease) {
    const already: ScopeReleaseResult = {
      status: 'already_released',
      operationId: req.operationId,
      workspacePreserved: true
    }
    ctx.receipts.set(key, already)
    return already
  }
  if (stored.lease.leaseId !== req.leaseId || stored.lease.token !== req.token) {
    return refuseReceipt(ctx.receipts, key, req.operationId, 'epoch_mismatch', 'Lease mismatch')
  }
  stored.lease = null
  stored.activeWorkers.clear()
  if (stored.snapshot.restricted) {
    stored.snapshot = {
      ...stored.snapshot,
      active: false,
      lifecycleEpoch: stored.snapshot.lifecycleEpoch + 1
    }
  }
  const released: ScopeReleaseResult = {
    status: 'released',
    operationId: req.operationId,
    workspacePreserved: true
  }
  ctx.receipts.set(key, released)
  return released
}
