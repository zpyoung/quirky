import { z } from 'zod'
import { decideEffect, type EffectIdentity } from '../../packages/plugin-sdk/effect-receipts'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type Database from '../sqlite/sync-database'

export type JobEffectRequest = {
  kind: 'agents.start' | 'agents.message' | 'projectAlerts.send'
  operationId: string
  digest: string
}

// A row written before identities, or by a release this one can't read, is never resent.
const storedIdentity = z.object({
  v: z.literal(1),
  kind: z.string(),
  operationId: z.string(),
  hostId: z.string(),
  workspaceId: z.string().nullable(),
  taskId: z.string().nullable(),
  attempt: z.number().nullable(),
  inputDigest: z.string(),
  observedRevision: z.string().nullable(),
  authorizedBy: z.object({
    kind: z.enum(['job-lease', 'scope-lease', 'owner']),
    id: z.string(),
    epoch: z.number().nullable()
  }),
  policy: z.enum(['never', 'after-failure', 'same-operation'])
})

function parseIdentity(payload: unknown): EffectIdentity | null {
  try {
    return storedIdentity.parse(JSON.parse(z.string().parse(payload)))
  } catch {
    return null
  }
}

/**
 * Saves the intent for a job's effect. Returns null when the caller must now perform it, and the
 * recorded result when it already happened.
 */
export function authorizeJobEffect(
  db: Database,
  scope: string,
  request: JobEffectRequest,
  job: { jobId: string; attempts: number },
  launchLimit: number
): unknown {
  const { kind, operationId, digest } = request
  const current: EffectIdentity = {
    v: 1,
    kind,
    operationId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceId: null,
    taskId: null,
    attempt: job.attempts,
    inputDigest: digest,
    observedRevision: null,
    authorizedBy: { kind: 'job-lease', id: job.jobId, epoch: null },
    // Neither agent sessions nor alerts refuse a repeated operation ID here.
    policy: 'after-failure'
  }
  const row = db
    .prepare(
      'SELECT digest,status,payload,result FROM receipts WHERE scope=? AND kind=? AND operation=?'
    )
    .get(scope, kind, operationId)
  const state =
    row?.status === 'applied' ? 'succeeded' : row?.status === 'failed' ? 'failed' : 'unknown'
  const decision = decideEffect({
    stored: row
      ? {
          identity: parseIdentity(row.payload) ?? {
            ...current,
            inputDigest: z.string().parse(row.digest),
            policy: 'never'
          },
          state
        }
      : null,
    current,
    // The host can't look an effect up.
    observed: 'unsupported'
  })
  if (decision === 'conflict') {
    throw new Error('revision_conflict')
  }
  if (decision === 'replay' && state === 'succeeded') {
    return JSON.parse(z.string().parse(row?.result))
  }
  if (decision !== 'execute') {
    throw new Error('outcome_unknown')
  }
  if (kind === 'agents.start') {
    const count = db
      .prepare(
        "SELECT count(*) AS n FROM receipts WHERE scope=? AND kind='agents.start' AND status<>'failed'"
      )
      .get(scope)
    if (Number(count?.n) >= launchLimit) {
      throw new Error('quota_exceeded')
    }
  }
  db.prepare(
    `INSERT INTO receipts(scope,kind,operation,digest,status,payload,result) VALUES(?,?,?,?,'uncertain',?,NULL)
    ON CONFLICT(scope,kind,operation) DO UPDATE SET status='uncertain',payload=excluded.payload`
  ).run(scope, kind, operationId, digest, JSON.stringify(current))
  return null
}

/** Records what happened to an effect still open. No lease: an observed fact is not an effect. */
export function settleJobEffect(
  db: Database,
  scope: string,
  { kind, operationId, digest }: JobEffectRequest,
  outcome: { status: 'applied'; result: unknown } | { status: 'failed' }
): void {
  db.prepare(
    "UPDATE receipts SET status=?,result=? WHERE scope=? AND kind=? AND operation=? AND digest=? AND status='uncertain'"
  ).run(
    outcome.status,
    outcome.status === 'applied' ? JSON.stringify(outcome.result) : null,
    scope,
    kind,
    operationId,
    digest
  )
}
