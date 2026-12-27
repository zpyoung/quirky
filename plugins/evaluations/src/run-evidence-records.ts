import { z } from 'zod'

/** What Pipelines version 2 records about a run, as far as this plugin reads it. */
export const token = z.string().min(1).max(128)
export const timestamp = z.string().max(64)

const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const unknownFact = z.object({ unknown: token })
/** Null when Pipelines never recorded it, which is also how this plugin stores that. */
const known = <T extends z.ZodType>(value: T) =>
  z.union([value, unknownFact.transform(() => null), z.null()])
const artifactSchema = z.object({
  id: token,
  kind: token,
  audience: z.enum(['worker', 'audit']),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
})
export const snapshotSchema = z.object({
  runId: token,
  snapshot: known(
    z.object({
      brief: artifactSchema.nullable(),
      acceptanceCriteria: artifactSchema.nullable(),
      /** The issue the run was started for. */
      tracker: z
        .object({
          namespace: token,
          id: z.string().min(1).max(256),
          uid: z.string().max(256).nullable()
        })
        .nullish(),
      definition: z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) }),
      members: z.array(
        z.object({
          key: z.string(),
          host: z.string(),
          kind: z.enum(['git', 'folder']),
          repoId: z.string().nullable()
        })
      )
    })
  ),
  members: z
    .array(
      z.object({
        key: z.string(),
        finalCommit: known(oid),
        review: z
          .object({
            provider: z.enum(['github', 'gitlab']),
            repo: z.string().max(512),
            number: z.number().int().positive()
          })
          .nullable()
      })
    )
    .optional(),
  replay: z.object({
    exact: z.boolean(),
    missing: z.array(z.object({ part: z.string(), reason: z.string() }))
  })
})
const outputSchema = z.object({
  record: z.literal('output'),
  key: token,
  at: timestamp,
  stageId: z.string().max(64),
  attempt: known(z.number().int().nonnegative()),
  member: z.object({ key: z.string(), host: z.string() }),
  from: known(oid),
  head: known(oid),
  /** Null when nothing was committed. */
  diff: z.union([artifactSchema, unknownFact, z.null()])
})
/** Null stands for a stored record that Pipelines can no longer show. */
const readable = <T extends z.ZodType>(record: T) =>
  z.object({
    records: z.array(
      z.union([record, z.object({ record: z.literal('unreadable') }).transform(() => null)])
    ),
    cursor: token.nullable()
  })
export const outputsSchema = readable(outputSchema)
const milliseconds = z.number().int().nonnegative()
const position = {
  key: token,
  at: timestamp,
  stageId: z.string().max(64),
  attempt: known(z.number().int().positive()),
  round: known(z.number().int().nonnegative()),
  member: z.object({ key: z.string(), host: z.string() })
}
const visit = {
  detector: z.object({
    id: z.string().max(256),
    revision: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable()
  }),
  /** Approved criteria this stage covers; empty when the run has none. */
  criteria: z.array(token),
  elapsedMs: known(milliseconds),
  retryOf: token.nullable(),
  /** Work and fix attempts since the same detector's visit before this one. */
  repairs: z.array(token)
}
const reviewSchema = z.object({
  record: z.literal('review'),
  ...position,
  ...visit,
  sessionId: z.string().max(256),
  outcome: z.enum(['passed', 'failed']),
  /** `unchecked` when the reviewer could have been the author. */
  independence: z.enum(['checked', 'unchecked']),
  /** Someone else passed the verdict on, so Pipelines doesn't take it as a pass either. */
  relayed: z.boolean(),
  commit: known(oid),
  findings: known(z.array(token))
})
const checkSchema = z.object({
  record: z.literal('check'),
  ...position,
  ...visit,
  outcome: z.enum([
    'passed',
    'failed',
    'skipped',
    'canceled',
    'unavailable',
    'timed-out',
    'stale',
    'pending'
  ]),
  /** What it ran on. A commit alone doesn't say whether the workspace held other changes. */
  result: z.object({
    input: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('git-worktree'), head: oid, changes: z.string().max(64) }),
      z.object({ kind: z.literal('folder-manifest'), manifest: z.string().max(64) }),
      z.object({ kind: z.literal('unsaved-buffer') }),
      z.object({ kind: z.literal('unavailable'), reason: token })
    ])
  }),
  runnerMs: known(milliseconds)
})
const findingSchema = z.object({
  record: z.literal('finding'),
  ...position,
  review: token,
  findingId: token,
  criterion: token.nullable(),
  commit: known(oid),
  detail: artifactSchema
})
const resolutionSchema = z.object({
  record: z.literal('resolution'),
  ...position,
  finding: token,
  outcome: z.enum(['review-passed', 'not-repeated', 'overridden']),
  by: token
})
const launchSchema = z.object({
  record: z.literal('launch'),
  ...position,
  attemptKey: token.nullable(),
  sessionId: token.nullable(),
  chargeId: token.nullable()
})
export const verificationRecordSchema = z.discriminatedUnion('record', [
  reviewSchema,
  checkSchema,
  findingSchema,
  resolutionSchema,
  launchSchema
])
export const VERIFICATION_RECORDS = ['check', 'finding', 'resolution', 'launch'] as const
export const reviewsSchema = readable(reviewSchema)
export const verificationSchema = readable(verificationRecordSchema)
export const artifactPageSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('available'),
    artifact: artifactSchema,
    offset: z.number().int().nonnegative(),
    base64: z.base64(),
    nextOffset: z.number().int().positive().nullable()
  }),
  z.object({ state: z.literal('unavailable'), reason: z.string().max(128) })
])

export type RunSnapshot = z.infer<typeof snapshotSchema>
export type RunOutput = z.infer<typeof outputSchema>
export type RunReview = z.infer<typeof reviewSchema>
export type VerificationRecord = z.infer<typeof verificationRecordSchema>
export type ArtifactPointer = z.infer<typeof artifactSchema>
const correlatedVisitSchema = z.object({
  key: token,
  outcome: z.string().max(64),
  standing: z.enum(['current', 'invalidated', 'unverified-input', 'unknown']),
  testedDigest: z.string().max(128).nullable()
})
export const correlatedAttemptSchema = z.object({
  runId: token,
  stageId: z.string().max(64),
  memberKey: z.string().min(1).max(4200),
  memberHost: z.string().min(1).max(256),
  attempt: z.number().int().nonnegative().nullable(),
  parentAttemptKey: token.nullable(),
  resetReason: token.nullable(),
  testedDigest: z.string().max(128).nullable(),
  coverage: z.enum(['complete', 'partial', 'unknown']),
  checks: z.array(correlatedVisitSchema).max(512),
  reviews: z.array(correlatedVisitSchema).max(512),
  findingIds: z.array(token).max(512)
})
export const correlationSchema = z.object({
  attempts: z.array(correlatedAttemptSchema).max(2048),
  unreadableKeys: z.array(token).max(2048),
  truncated: z.boolean()
})

export type CorrelatedVisit = {
  key: string
  outcome: string
  standing: 'current' | 'invalidated' | 'unverified-input' | 'unknown'
  testedDigest: string | null
}
export type CorrelatedAttempt = {
  runId: string
  stageId: string
  memberKey: string
  memberHost: string
  attempt: number | null
  parentAttemptKey: string | null
  resetReason: string | null
  testedDigest: string | null
  coverage: 'complete' | 'partial' | 'unknown'
  checks: CorrelatedVisit[]
  reviews: CorrelatedVisit[]
  findingIds: string[]
}
export type RunCorrelation = {
  attempts: CorrelatedAttempt[]
  unreadableKeys: string[]
  truncated: boolean
}
export type ArtifactText = { text: string; digest: string } | { unavailable: string }
