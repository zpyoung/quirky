import { z } from 'zod'
import type { WorkEvidenceRecord } from '../../packages/plugin-sdk/work-evidence'
import { snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'

export const WORK_EVIDENCE_LIMITS = {
  /** Records in one read. */
  read: 10,
  /** Chats on one page of a list. */
  page: 200,
  /** UTF-8 bytes of one read. A single record is far smaller. */
  bytes: 512 * 1024,
  /** Updates of one claim, the newest ones. */
  updates: 100
} as const

const id = z.string().min(1).max(200)
const digest = z.string().regex(/^[0-9a-f]{8,64}$/)
const cursor = z.string().min(1).max(200)
const name = z.string().min(1).max(256)
const time = z.number().int().nonnegative()
const count = z.number().int().nonnegative()
const unknown = z.strictObject({ unknown: name })
const known = <Value extends z.ZodType>(value: Value) => z.union([value, unknown])

const input = z.strictObject({ kind: name, id: name.nullable() })
const status = z.enum([
  'passed',
  'failed',
  'pending',
  'skipped',
  'unavailable',
  'stale',
  'canceled',
  'unverified'
])
const claim = z.strictObject({
  id,
  at: time,
  input,
  requirementRevision: name.nullable(),
  standings: z.array(z.strictObject({ check: name, status, reason: name.nullable() })).max(64),
  updates: z
    .array(
      z.strictObject({
        check: name,
        status,
        reason: name.nullable(),
        at: time,
        input: known(input)
      })
    )
    .max(WORK_EVIDENCE_LIMITS.updates)
})
const spend = z.strictObject({
  prices: z.array(
    z.strictObject({
      currency: name,
      micros: count,
      basis: z.enum(['charge', 'estimate']),
      table: name.nullable()
    })
  ),
  requests: count,
  unpriced: count
})
/** Host-derived recurring-pattern facts: closed vocabularies and counts only, never event ids or raw output. */
const traceFacts = z.strictObject({
  signals: z
    .array(
      z.strictObject({
        pattern: z.strictObject({ id: name, version: z.number().int().positive() }),
        presence: z.enum(['present', 'absent', 'unknown']),
        actionableAt: time.nullable(),
        costAfterMicros: count.nullable(),
        timeAfterMs: count.nullable(),
        intervention: name.nullable()
      })
    )
    .max(16),
  outcome: z.strictObject({
    status: z.enum(['succeeded', 'failed', 'unknown']),
    at: time.nullable()
  }),
  startedAt: time,
  endedAt: time.nullable(),
  durationMs: count.nullable(),
  model: name.nullable(),
  modelAmbiguous: z.boolean(),
  cost: z.strictObject({
    micros: count.nullable(),
    quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
  }),
  isComplete: z.boolean()
})
const trace = z.union([
  z.strictObject({
    state: z.enum(['recorded', 'partial']),
    collection: id,
    run: name,
    attempt: name,
    events: count,
    lost: count,
    retainUntil: time,
    spend,
    interventions: known(count),
    facts: traceFacts.optional()
  }),
  z.strictObject({ state: z.enum(['off', 'not-shared', 'missing', 'expired', 'unavailable']) })
])

/** A strict object, so nothing a host adds later leaves without being named here. */
export const workEvidenceRecord = z.strictObject({
  version: z.literal(1),
  id,
  source: z.enum(['chat', 'benchmark']),
  run: z.strictObject({
    sessionId: id.nullable(),
    workspaceId: snapshotWorkspaceId.nullable(),
    workspaceKind: z.enum(['git-worktree', 'folder']).nullable(),
    createdAt: known(time),
    continues: id.nullable(),
    askedBy: id.nullable(),
    delegatedBy: id.nullable(),
    startedFreshFrom: id.nullable()
  }),
  task: z.strictObject({ set: name, arm: name, id: name, repetition: count }).nullable(),
  rules: z.record(name, name),
  configurations: z.array(
    z.strictObject({
      id,
      harness: name,
      version: name.nullable(),
      engineVersion: name.nullable(),
      platform: name.nullable(),
      modules: z.array(name)
    })
  ),
  attempts: z.array(
    z.strictObject({
      id,
      agent: name,
      startedAt: known(time),
      origin: z.enum(['new', 'adopted', 'fork', 'replacement', 'unknown']),
      parent: id.nullable(),
      end: known(
        z.enum([
          'open',
          'stopped',
          'interrupted',
          'replaced',
          'completed',
          'failed',
          'timed-out',
          'canceled',
          'unavailable'
        ])
      ),
      configuration: known(id),
      trace,
      spend: known(spend)
    })
  ),
  claims: z.strictObject({
    count: known(count),
    first: known(claim.nullable()),
    newest: known(claim.nullable())
  }),
  corrections: known(z.array(z.strictObject({ id, state: name }))),
  interventions: known(count),
  elapsedMs: known(count),
  pullRequests: known(
    z.array(
      z.strictObject({
        provider: z.enum(['github', 'gitlab']),
        url: z.url({ protocol: /^https?$/ }).max(2048),
        checks: z.array(
          z.strictObject({
            commit: digest,
            verdict: z.enum(['passed', 'failed', 'cancelled'])
          })
        )
      })
    )
  )
}) satisfies z.ZodType<WorkEvidenceRecord>

const unavailable = z.strictObject({ state: z.literal('unavailable') })

export const workEvidenceListParams = z.strictObject({
  projectKey: projectScope,
  holding: z.array(id).max(1000),
  cursor: cursor.optional()
})
export const workEvidenceListResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    records: z.array(z.strictObject({ id, revision: digest })).max(WORK_EVIDENCE_LIMITS.page),
    withheld: count,
    drop: z.array(id),
    cursor: cursor.nullable()
  }),
  unavailable
])
export const workEvidenceReadParams = z.strictObject({
  projectKey: projectScope,
  ids: z.array(id).min(1).max(WORK_EVIDENCE_LIMITS.read)
})
export const workEvidenceReadResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    records: z.array(z.strictObject({ revision: digest, record: workEvidenceRecord })),
    gone: z.array(id),
    rest: z.array(id)
  }),
  unavailable
])
