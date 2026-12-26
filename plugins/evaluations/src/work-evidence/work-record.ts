import type {
  WorkAttempt,
  WorkClaim,
  WorkConfiguration,
  WorkEvidenceRecord,
  WorkInput,
  WorkPullRequest,
  WorkSpend,
  WorkTrace
} from '@quirky/plugin-sdk'
import type { VerificationStatus } from '@quirky/plugin-sdk/check-results'
import type { Known } from '@quirky/plugin-sdk/trajectory'
import { z } from 'zod'

const text = z.string().max(2048)
const time = z.number().int().nonnegative()
const count = z.number().int().nonnegative()
const unknown = z.object({ unknown: text })
const known = <Value>(value: z.ZodType<Value>): z.ZodType<Known<Value>> => z.union([value, unknown])

export function isKnown<Value extends string | number | object | null>(
  value: Known<Value>
): value is Value {
  return typeof value !== 'object' || value === null || !('unknown' in value)
}

const input: z.ZodType<WorkInput> = z.object({ kind: text, id: text.nullable() })
const status: z.ZodType<VerificationStatus> = z.enum([
  'passed',
  'failed',
  'pending',
  'skipped',
  'unavailable',
  'stale',
  'canceled',
  'unverified'
])
const claim: z.ZodType<WorkClaim> = z.object({
  id: text,
  at: time,
  input,
  requirementRevision: text.nullable(),
  standings: z.array(z.object({ check: text, status, reason: text.nullable() })),
  updates: z.array(
    z.object({ check: text, status, reason: text.nullable(), at: time, input: known(input) })
  )
})
const spend: z.ZodType<WorkSpend> = z.object({
  prices: z.array(
    z.object({
      currency: text,
      micros: count,
      basis: z.enum(['charge', 'estimate']),
      table: text.nullable()
    })
  ),
  requests: count,
  unpriced: count
})
export const workTrace: z.ZodType<WorkTrace> = z.union([
  z.object({
    state: z.enum(['recorded', 'partial']),
    collection: text,
    run: text,
    attempt: text,
    events: count,
    lost: count,
    retainUntil: time,
    spend,
    interventions: known(count),
    facts: z
      .object({
        signals: z.array(
          z.object({
            pattern: z.object({ id: text, version: count }),
            presence: z.enum(['present', 'absent', 'unknown']),
            actionableAt: time.nullable(),
            costAfterMicros: count.nullable(),
            timeAfterMs: count.nullable(),
            intervention: text.nullable()
          })
        ),
        failureIds: z.array(text),
        outcome: z.object({
          status: z.enum(['succeeded', 'failed', 'unknown']),
          at: time.nullable()
        }),
        startedAt: time,
        endedAt: time.nullable(),
        durationMs: count.nullable(),
        model: text.nullable(),
        modelAmbiguous: z.boolean(),
        cost: z.object({
          micros: count.nullable(),
          quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
        }),
        isComplete: z.boolean()
      })
      .optional()
  }),
  z.object({ state: z.enum(['off', 'not-shared', 'missing', 'expired', 'unavailable']) })
])
const attempt: z.ZodType<WorkAttempt> = z.object({
  id: text,
  agent: text,
  startedAt: known(time),
  origin: z.enum(['new', 'adopted', 'fork', 'replacement', 'unknown']),
  parent: text.nullable(),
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
  configuration: known(text),
  trace: workTrace,
  spend: known(spend)
})
const configuration: z.ZodType<WorkConfiguration> = z.object({
  id: text,
  harness: text,
  version: text.nullable(),
  engineVersion: text.nullable(),
  platform: text.nullable(),
  modules: z.array(text)
})
const pullRequest: z.ZodType<WorkPullRequest> = z.object({
  provider: z.enum(['github', 'gitlab']),
  url: text,
  checks: z.array(z.object({ commit: text, verdict: z.enum(['passed', 'failed', 'cancelled']) }))
})
export const workRun: z.ZodType<WorkEvidenceRecord['run']> = z.object({
  sessionId: text.nullable(),
  workspaceId: z.string().max(8192).nullable(),
  workspaceKind: z.enum(['git-worktree', 'folder']).nullable(),
  createdAt: known(time),
  continues: text.nullable(),
  askedBy: text.nullable(),
  delegatedBy: text.nullable(),
  startedFreshFrom: text.nullable()
})
export const workPullRequests = known(z.array(pullRequest))

/** What a newer host adds is left out. A value that isn't known here makes a record unreadable. */
export const workRecord: z.ZodType<WorkEvidenceRecord> = z.object({
  version: z.literal(1),
  id: text.min(1),
  source: z.enum(['chat', 'benchmark']),
  run: workRun,
  task: z.object({ set: text, arm: text, id: text, repetition: count }).nullable(),
  rules: z.record(text, text),
  configurations: z.array(configuration),
  attempts: z.array(attempt),
  claims: z.object({
    count: known(count),
    first: known(claim.nullable()),
    newest: known(claim.nullable())
  }),
  corrections: known(z.array(z.object({ id: text, state: text }))),
  interventions: known(count),
  elapsedMs: known(count),
  pullRequests: workPullRequests
})

/** What an `import` of benchmark tries reads. `config/scripts/harness-benchmark` writes it. */
export const workEvidenceFile = z.object({
  format: z.literal('quirky-work-evidence'),
  version: z.literal(1),
  records: z.array(workRecord).min(1).max(5000)
})
