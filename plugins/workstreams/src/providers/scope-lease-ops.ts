import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import {
  scopeAcquireParams,
  scopeAcquireResult,
  scopeReleaseParams,
  scopeReleaseResult,
  type ScopeAcquireResult,
  type ScopeReleaseResult
} from '../contracts/scope-v1'
import type { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { ScopeLeaseRecord, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { ScopeProviderPorts } from './scope-provider'
import {
  liveWorkerIds,
  markWorkersStopped,
  oweWorkerStop,
  stopWorkerSession
} from './scope-worker-stop'

const LEASE_TTL_MS = 60 * 60 * 1000

function acquireHostLease(
  executionLeases: Context['executionLeases'],
  ws: WorkstreamRecord,
  lease: ScopeLeaseRecord
) {
  return executionLeases.acquire({
    operationId: `host-lease:${lease.operationId}`,
    projectKey: lease.projectKey,
    leaseId: lease.leaseId,
    allowedWorkspaceIds: ws.members.map((m) => m.workspaceId),
    maxConcurrentWorkers: ws.workerCap,
    ttlMs: LEASE_TTL_MS,
    allowExpansion: !ws.restricted
  })
}

/**
 * Restarts the lease's hour each time its holder uses it, so only an abandoned lease frees its scope.
 * An expired lease comes back unless it was released or a newer lease took the scope.
 */
export function renewScopeLease(
  db: WorkstreamsDb,
  leaseId: string,
  now: number
): ScopeLeaseRecord | null {
  return db.transaction(() => {
    const lease = db.getLease(leaseId)
    if (
      !lease ||
      lease.releasedAt !== null ||
      (lease.expiresAt <= now && db.hasNewerUnreleasedLease(lease.scopeId, leaseId))
    ) {
      return null
    }
    lease.expiresAt = now + LEASE_TTL_MS
    db.saveLease(lease)
    return lease
  })
}

/** Renews the host's copy of a lease, or takes it again if it expired or a restart dropped it. */
export async function renewHostLease(
  db: WorkstreamsDb,
  executionLeases: Context['executionLeases'],
  ws: WorkstreamRecord,
  lease: ScopeLeaseRecord
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const updated = await executionLeases.update({
    projectKey: lease.projectKey,
    leaseId: lease.leaseId,
    allowedWorkspaceIds: ws.members.map((m) => m.workspaceId),
    maxConcurrentWorkers: ws.workerCap,
    ttlMs: LEASE_TTL_MS
  })
  if (updated.status === 'updated') {
    return { ok: true }
  }
  if (updated.code !== 'not_found') {
    return { ok: false, reason: updated.reason }
  }
  const acquired = await acquireHostLease(executionLeases, ws, lease)
  if (acquired.status !== 'acquired') {
    return { ok: false, reason: acquired.reason }
  }
  // a run stopped meanwhile already released the host lease, so this one would outlive it.
  if (db.getLease(lease.leaseId)?.releasedAt !== null) {
    await executionLeases.release({ projectKey: lease.projectKey, leaseId: lease.leaseId })
    return { ok: false, reason: 'Scope lease has been released.' }
  }
  return { ok: true }
}

export async function acquireScopeLease(
  db: WorkstreamsDb,
  lifecycle: WorkstreamLifecycle,
  executionLeases: Context['executionLeases'] | undefined,
  nowMs: () => number,
  projectKey: string,
  consumerPluginKey: string,
  rawInput: unknown
): Promise<ScopeAcquireResult> {
  const params = scopeAcquireParams.parse(rawInput)
  const prior = db.getReceipt(projectKey, `scope.acquire:${params.operationId}`)
  if (prior) {
    return scopeAcquireResult.parse(prior.result)
  }
  const now = nowMs()
  let ws: WorkstreamRecord | null = null
  if (params.mode === 'attach') {
    ws = db.getWorkstream(projectKey, params.scopeId)
    if (!ws) {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'not_found',
        reason: `Scope ${params.scopeId} not found.`
      })
    }
    if (ws.status !== 'active') {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'scope_inactive',
        reason: `Scope ${params.scopeId} is ${ws.status}.`
      })
    }
    if (ws.lifecycleEpoch !== params.expectedEpoch) {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'epoch_mismatch',
        reason: 'Expected epoch does not match active scope.'
      })
    }
    if (ws.membershipRevision !== params.expectedMembershipRevision) {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'membership_mismatch',
        reason: 'Expected membership revision does not match active scope.'
      })
    }
    const existingLease = db.getActiveLeaseForScope(ws.id, now)
    if (existingLease) {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'already_leased',
        reason: `Scope ${ws.id} already has an active lease (${existingLease.leaseId}).`
      })
    }
  } else {
    const created = lifecycle.createRestrictedScope({
      operationId: `ro:${params.operationId}`,
      projectKey,
      workspaceId: params.workspaceId,
      hostId: params.hostId,
      workspaceLabel: params.workspaceLabel,
      goal: params.goal,
      workerLimit: params.workerLimit
    })
    if (created.status !== 'created') {
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'workspace_in_other_scope',
        reason: created.reason
      })
    }
    ws = created.workstream
  }

  const leaseId = `ls_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const token = `tok_${randomUUID().replace(/-/g, '').slice(0, 20)}`
  const expiresAt = now + LEASE_TTL_MS
  const leaseRecord: ScopeLeaseRecord = {
    leaseId,
    token,
    scopeId: ws.id,
    projectKey,
    consumerPluginKey,
    operationId: params.operationId,
    restricted: ws.restricted,
    lifecycleEpoch: ws.lifecycleEpoch,
    acquiredAt: now,
    expiresAt,
    releasedAt: null
  }
  if (executionLeases && ws.members.length > 0) {
    const hostLease = await acquireHostLease(executionLeases, ws, leaseRecord)
    if (hostLease.status !== 'acquired') {
      if (ws.restricted) {
        db.releaseAllClaimsForWorkstream(ws.id)
      }
      return scopeAcquireResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code: 'workspace_in_other_scope',
        reason: hostLease.reason
      })
    }
  }
  const expectedMembershipRevision = ws.membershipRevision
  let result: ScopeAcquireResult
  let refusal: string | null
  try {
    // validate the reply before saving, so a lease never outlives a start that failed to hear of it.
    result = scopeAcquireResult.parse({
      status: 'acquired',
      operationId: params.operationId,
      lease: {
        leaseId,
        token,
        scopeId: ws.id,
        lifecycleEpoch: ws.lifecycleEpoch,
        membershipRevision: ws.membershipRevision,
        restricted: ws.restricted,
        expiresAt
      },
      snapshot: lifecycle.toScopeSnapshot(ws)
    })
    refusal = db.transaction(() => {
      const current = db.getWorkstream(projectKey, leaseRecord.scopeId)
      const code =
        current?.status !== 'active'
          ? 'scope_inactive'
          : current.lifecycleEpoch !== leaseRecord.lifecycleEpoch
            ? 'epoch_mismatch'
            : current.membershipRevision !== expectedMembershipRevision
              ? 'membership_mismatch'
              : db.getActiveLeaseForScope(current.id, nowMs())
                ? 'already_leased'
                : null
      if (code) {
        return code
      }
      db.saveLease(leaseRecord)
      db.saveReceipt(
        projectKey,
        `scope.acquire:${params.operationId}`,
        'scope.acquire',
        result,
        now
      )
      return null
    })
  } catch (error) {
    await executionLeases?.release({ projectKey, leaseId })
    throw error
  }
  if (refusal) {
    await executionLeases?.release({ projectKey, leaseId })
    return scopeAcquireResult.parse({
      status: 'refused',
      operationId: params.operationId,
      code: refusal,
      reason: 'Scope changed while acquiring its execution lease.'
    })
  }
  return result
}

export async function releaseScopeLease(
  db: WorkstreamsDb,
  { sessions, executionLeases }: ScopeProviderPorts,
  nowMs: () => number,
  projectKey: string,
  rawInput: unknown
): Promise<ScopeReleaseResult> {
  const params = scopeReleaseParams.parse(rawInput)
  const answer = (status: 'released' | 'already_released'): ScopeReleaseResult =>
    scopeReleaseResult.parse({
      status,
      operationId: params.operationId,
      workspacePreserved: true
    })
  const lease = db.getLease(params.leaseId)
  if (
    !lease ||
    lease.token !== params.token ||
    lease.scopeId !== params.scopeId ||
    lease.projectKey !== projectKey
  ) {
    return scopeReleaseResult.parse({
      status: 'refused',
      operationId: params.operationId,
      code: 'scope_denied',
      reason: 'Invalid lease or token.'
    })
  }
  if (lease.releasedAt !== null) {
    return answer('already_released')
  }
  /** The one-off this release ends, unless it was reopened or a newer lease has it. */
  const endedScope = () => {
    const ws = lease.restricted ? db.getWorkstream(projectKey, lease.scopeId) : null
    return ws &&
      ws.status !== 'archived' &&
      ws.lifecycleEpoch === lease.lifecycleEpoch &&
      !db.hasNewerUnreleasedLease(ws.id, lease.leaseId)
      ? ws
      : null
  }
  const stopsAgents = params.outcome === 'stopped' || params.outcome === 'worktree-removed'
  // a removed workspace leaves its claim nothing to protect, so a failed stop is owed instead.
  const waitsForStop = params.outcome === 'stopped'
  const stillRunning = () => {
    const ws = stopsAgents && sessions ? endedScope() : null
    return ws ? liveWorkerIds(ws) : []
  }
  const unconfirmed = () =>
    scopeReleaseResult.parse({
      status: 'refused',
      operationId: params.operationId,
      code: 'peer_unreachable',
      reason: 'Quirky could not confirm the agent stopped, so the workspace is still held.'
    })
  const live = stillRunning()
  if (sessions && live.length > 0) {
    const stopped = new Set<string>()
    await Promise.all(
      live.map(async (sessionId) => {
        const operationId = `scope-release-stop:${sessionId}`.slice(0, 128)
        if (await stopWorkerSession(sessions, projectKey, sessionId, operationId)) {
          stopped.add(sessionId)
        }
      })
    )
    if (stopped.size > 0) {
      markWorkersStopped(db, projectKey, lease.scopeId, stopped, nowMs())
    }
    if (waitsForStop && stopped.size < live.length) {
      return unconfirmed()
    }
  }
  if (executionLeases) {
    await executionLeases.release({ projectKey, leaseId: lease.leaseId })
  }
  const now = nowMs()
  const closed = db.transaction(() => {
    // read again: an agent may have been recorded while the others were stopping.
    const late = stillRunning()
    if (waitsForStop && late.length > 0) {
      return false
    }
    for (const sessionId of late) {
      oweWorkerStop(db, projectKey, sessionId, now)
    }
    const ws = endedScope()
    lease.releasedAt = now
    db.saveLease(lease)
    if (ws) {
      const prevRev = ws.revision
      db.releaseAllClaimsForWorkstream(ws.id)
      ws.status = 'archived'
      ws.archivedAt = now
      ws.revision += 1
      ws.updatedAt = now
      db.updateWorkstreamCas(ws, prevRev)
      db.appendScopeEvent(
        projectKey,
        ws.id,
        {
          eventId: `ev_${randomUUID().slice(0, 10)}`,
          scopeId: ws.id,
          lifecycleEpoch: ws.lifecycleEpoch,
          membershipRevision: ws.membershipRevision,
          at: new Date(now).toISOString(),
          kind: 'scope.closed',
          reason: `restricted_scope_${params.outcome}`
        },
        now
      )
    }
    return true
  })
  return closed ? answer('released') : unconfirmed()
}
