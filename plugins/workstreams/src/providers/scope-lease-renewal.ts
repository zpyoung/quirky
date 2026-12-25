import type { Context } from '@quirky/plugin-sdk'
import {
  scopeAcquireResult,
  scopeRenewParams,
  scopeRenewResult,
  type ScopeLease,
  type ScopeRefusalCode,
  type ScopeRenewResult
} from '../contracts/scope-v1'
import type { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { ScopeLeaseRecord, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { renewHostLease } from './scope-lease-ops'

type HeldLease =
  | { ok: true; lease: ScopeLeaseRecord; ws: WorkstreamRecord }
  | { ok: false; code: ScopeRefusalCode; reason: string }

/** Tells the host whether a consumer still holds its lease, and restarts the hour of both copies. */
export async function renewLeaseForHost(
  db: WorkstreamsDb,
  lifecycle: WorkstreamLifecycle,
  executionLeases: Context['executionLeases'] | undefined,
  /** Checks the presented token against the epoch and membership the run was granted. */
  validate: (scopeId: string, token: string, granted: ScopeLease) => HeldLease,
  projectKey: string,
  consumerPluginKey: string,
  rawInput: unknown
): Promise<ScopeRenewResult> {
  const params = scopeRenewParams.parse(rawInput)
  const refuse = (code: ScopeRefusalCode, reason: string) =>
    scopeRenewResult.parse({ status: 'refused', code, reason })
  const held = db.getLease(params.leaseId)
  if (held?.consumerPluginKey !== consumerPluginKey) {
    return refuse('scope_denied', 'Scope lease is not held by this plugin.')
  }
  const grant = scopeAcquireResult.safeParse(
    db.getReceipt(projectKey, `scope.acquire:${held.operationId}`)?.result
  )
  if (!grant.success || grant.data.status !== 'acquired') {
    return refuse('scope_denied', 'Scope lease was not granted in this project.')
  }
  const granted = grant.data.lease
  const check = validate(params.scopeId, params.token, granted)
  if (!check.ok) {
    return refuse(check.code, check.reason)
  }
  const host =
    executionLeases && check.ws.members.length > 0
      ? await renewHostLease(db, executionLeases, check.ws, check.lease)
      : null
  // the run can be stopped, or the scope changed, while the host answers.
  const ws = db.getWorkstream(projectKey, params.scopeId)
  if (!ws || db.getLease(params.leaseId)?.releasedAt !== null) {
    return refuse('scope_inactive', 'Scope lease has been released.')
  }
  if (host?.ok === false) {
    return refuse('scope_denied', host.reason)
  }
  return scopeRenewResult.parse({
    status: 'renewed',
    lease: { ...granted, expiresAt: check.lease.expiresAt },
    snapshot: lifecycle.toScopeSnapshot(ws)
  })
}
