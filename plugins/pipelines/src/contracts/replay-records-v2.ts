import type { CheckResult } from '@quirky/plugin-sdk/check-results'
import { isTrajectoryUnknown, type TrajectoryUnknown } from '@quirky/plugin-sdk/trajectory'
import { z } from 'zod'
import { handoffManifestSchema } from './handoff-manifest-v1'
import { pipelineMemberKey, pipelineToken, sha256Hex } from './pipelines-exports-v1'

const timestamp = z.string().max(64)
const count = z.number().int().nonnegative()
const milliseconds = z.number().nonnegative()
const label = z.string().min(1).max(256)
/** Any ID a pipeline can hold; the editor allows spaces and other characters a token can't have. */
export const pipelineStageId = z.string().min(1).max(64)
const gitOid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)

/** A fact nobody recorded, with a reason code. Never read it as zero, none or a pass. */
const unknownSchema = z.strictObject({
  unknown: pipelineToken
}) satisfies z.ZodType<TrajectoryUnknown>

function known<T extends z.ZodType>(value: T) {
  return z.union([value, unknownSchema])
}

export function knownValue<T>(value: T | TrajectoryUnknown): T | null {
  return isTrajectoryUnknown(value) ? null : value
}

/**
 * Points at a body `artifacts.get` may still refuse. `digest` covers the redacted body, and is null
 * until a diff has been read. `audit` artifacts never belong in a worker's context.
 */
export const artifactRefSchema = z.strictObject({
  id: pipelineToken,
  kind: pipelineToken,
  audience: z.enum(['worker', 'audit']),
  digest: sha256Hex.nullable(),
  bytes: count.nullable(),
  redacted: z.boolean().nullable()
})
const workerArtifactRefSchema = artifactRefSchema.extend({ audience: z.literal('worker') })

export const parentAttemptSchema = z.strictObject({ stageId: pipelineStageId, attempt: count })

export const runLineageSchema = z.strictObject({
  purpose: z.string().min(1).max(64).nullable(),
  parentRunId: pipelineToken.nullable(),
  parentAttempt: parentAttemptSchema.nullable()
})

/** Opaque to Pipelines: `source` owns what the IDs mean and who may read the snapshot. */
export const requirementsRefSchema = z.strictObject({
  source: pipelineToken,
  id: label,
  revision: pipelineToken,
  digest: sha256Hex,
  snapshot: z.strictObject({ id: label, digest: sha256Hex.nullable() }).nullable(),
  /** `stages` names the stages that cover the criterion; empty covers the whole run. */
  criteria: z
    .array(z.strictObject({ id: pipelineToken, stages: z.array(pipelineStageId).max(32) }))
    .max(100)
})

export const mechanismRefSchema = z.strictObject({
  source: pipelineToken,
  id: label,
  revision: pipelineToken,
  digest: sha256Hex.nullable()
})

/** One selected input a worker was given, at the revision it was given. */
export const resourceInputSchema = z.strictObject({
  source: z.strictObject({ provider: pipelineToken, id: label }),
  role: pipelineToken,
  revision: label,
  range: z.string().min(1).max(256).nullable(),
  manifestDigest: sha256Hex.nullable(),
  content: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('retained'), artifact: workerArtifactRefSchema }),
    z.strictObject({
      state: z.literal('held-by-provider'),
      id: label,
      digest: sha256Hex.nullable()
    }),
    z.strictObject({ state: z.literal('not-supplied') })
  ])
})

export const launchMemberSchema = z.strictObject({
  key: pipelineMemberKey,
  host: z.string().min(1).max(256),
  kind: z.enum(['git', 'folder']),
  repoId: z.string().max(256).nullable(),
  ownership: z.string().max(64),
  remote: z.boolean(),
  baseCommit: known(gitOid)
})

/** What the run was launched with. Written once with the run and never again. */
export const launchSnapshotSchema = z.strictObject({
  capturedAt: timestamp,
  lineage: runLineageSchema,
  /** Null when the launch supplied none. */
  brief: artifactRefSchema.nullable(),
  acceptanceCriteria: artifactRefSchema.nullable(),
  tracker: z
    .strictObject({
      namespace: pipelineToken,
      id: label,
      uid: label.nullable(),
      kind: z.string().max(64).nullable()
    })
    .nullable(),
  definition: z.strictObject({
    id: pipelineToken,
    revision: z.number().int().positive(),
    digest: sha256Hex,
    artifact: artifactRefSchema
  }),
  members: z.array(launchMemberSchema).max(64),
  requirements: requirementsRefSchema.nullable(),
  mechanism: mechanismRefSchema.nullable()
})

const memberRef = z.strictObject({
  key: pipelineMemberKey,
  host: z.string().min(1).max(256)
})
const position = {
  key: pipelineToken,
  at: timestamp,
  stageId: pipelineStageId,
  attempt: known(z.number().int().positive()),
  round: known(count)
}
const memberPosition = { ...position, member: memberRef }

/** Written before the worker is asked to start; one with no `launch` was interrupted. */
export const attemptRecordSchema = z.strictObject({
  record: z.literal('attempt'),
  ...memberPosition,
  role: z.enum(['work', 'check', 'fix']),
  /** The member's attempt before this one, in any stage. */
  parent: pipelineToken.nullable(),
  /** Why a new session starts, such as `review-rejected`. */
  resetReason: pipelineToken,
  policy: z.strictObject({
    requested: pipelineToken,
    effective: pipelineToken,
    reason: pipelineToken.nullable(),
    revision: z.number().int().positive()
  }),
  /** What a stage with a handoff policy passed on, left out and why. Absent on every other start. */
  handoff: handoffManifestSchema.optional(),
  checkpoint: known(z.strictObject({ commit: gitOid, changes: z.enum(['clean', 'uncommitted']) })),
  agent: z.string().max(128),
  model: known(z.string().min(1).max(256)),
  provider: known(z.string().min(1).max(128)),
  modelFamily: z.string().max(64).nullable(),
  /** Null leaves it to the agent's own default. */
  effort: z.string().max(64).nullable(),
  runtime: known(z.string().min(1).max(256)),
  tools: known(z.array(z.strictObject({ name: label, version: label })).max(64)),
  skill: z
    .strictObject({ id: z.string().min(1).max(256), revision: known(z.string().min(1).max(256)) })
    .nullable(),
  instructions: workerArtifactRefSchema,
  resources: z.array(resourceInputSchema).max(32),
  /** Every retained body this worker may see. Anything else in the run is for audit only. */
  allowedArtifacts: z.array(workerArtifactRefSchema).max(40),
  /** Earlier attempts of this member, newest last. Their notes and transcripts were not passed on. */
  previousAttempts: z.array(pipelineToken).max(64)
})

export const launchRecordSchema = z.strictObject({
  record: z.literal('launch'),
  ...memberPosition,
  attemptKey: pipelineToken.nullable(),
  outcome: z.enum(['started', 'refused']),
  reason: pipelineToken.nullable(),
  sessionId: pipelineToken.nullable(),
  model: known(z.string().min(1).max(256)),
  chargeId: pipelineToken.nullable()
})

/** What a member held when a stage was handed over. `diff` covers `from` to `head`. */
export const outputRecordSchema = z.strictObject({
  record: z.literal('output'),
  ...memberPosition,
  base: known(gitOid),
  /** The member's last known commit before this one, or `base`. */
  from: known(gitOid),
  head: known(gitOid),
  changes: known(z.enum(['clean', 'uncommitted'])),
  /** Null when the commits are the same. Uncommitted changes are never in it. */
  diff: known(artifactRefSchema.nullable()),
  handoffNote: artifactRefSchema.nullable()
})

const checkInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('git-worktree'),
    base: gitOid.nullable(),
    head: gitOid,
    changes: z.union([z.literal('clean'), sha256Hex])
  }),
  z.strictObject({ kind: z.literal('folder-manifest'), manifest: sha256Hex }),
  z.strictObject({ kind: z.literal('unsaved-buffer'), buffer: sha256Hex }),
  z.strictObject({ kind: z.literal('unavailable'), reason: pipelineToken })
])

/** The SDK's portable check result, so `assessCheckResult` reads it as received. */
export const checkResultSchema = z.strictObject({
  version: z.literal(1),
  checkId: z.string().max(4096),
  member: memberRef,
  input: checkInputSchema,
  testDigest: sha256Hex.nullable(),
  configDigest: sha256Hex.nullable(),
  environment: pipelineToken.nullable(),
  requirementRevision: pipelineToken.nullable(),
  grant: z.strictObject({ id: pipelineToken, revision: pipelineToken }).nullable(),
  attempt: z.number().int().positive(),
  status: z.enum(['passed', 'failed', 'pending', 'canceled', 'skipped', 'unavailable', 'stale']),
  reason: pipelineToken.nullable(),
  observedAt: timestamp,
  evidence: z.array(z.strictObject({ id: pipelineToken, digest: sha256Hex.nullable() })).max(16)
}) satisfies z.ZodType<CheckResult>

const detectorSchema = z.strictObject({ id: z.string().max(256), revision: sha256Hex.nullable() })

const visit = {
  detector: detectorSchema,
  /** Approved criteria this stage covers; empty when the run has none. */
  criteria: z.array(pipelineToken).max(100),
  elapsedMs: known(milliseconds),
  /** The same detector's visit before this one, for the same member. Null for an overlapping reviewer. */
  retryOf: pipelineToken.nullable(),
  /** Work and fix attempts that started since that visit. */
  repairs: z.array(pipelineToken).max(64),
  /** Matches `chargeId` on sessions, so visits that share a session share its cost once. */
  chargeIds: known(z.array(pipelineToken).max(16))
}

/** One time a gate read one member. Repeating it adds a record with its own key. */
export const checkRecordSchema = z.strictObject({
  record: z.literal('check'),
  ...memberPosition,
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
  result: checkResultSchema,
  /** The commit checked out for it. Trust it as the whole input only if `result.input` says so. */
  commit: known(gitOid),
  /** Time the host spent running commands, without queueing. */
  runnerMs: known(milliseconds),
  review: z
    .strictObject({
      provider: z.enum(['github', 'gitlab']),
      repo: z.string().max(512),
      number: z.number().int().positive()
    })
    .nullable(),
  output: artifactRefSchema
})

/** One reviewer's verdict on one member. */
export const reviewRecordSchema = z.strictObject({
  record: z.literal('review'),
  ...memberPosition,
  ...visit,
  outcome: z.enum(['passed', 'failed']),
  /** `tool:<caller>` when it named no launch, `unresolved:<reason>` when what it named is none here. */
  sessionId: z.string().max(256),
  relayed: z.boolean(),
  /** `unchecked` when the reviewer could have been the author. */
  independence: z.enum(['checked', 'unchecked']),
  commit: known(gitOid),
  findings: known(z.array(pipelineToken).max(500)),
  summary: artifactRefSchema
})

/** The JSON body of a `finding` artifact. A null field was not reported. */
export const findingDetailSchema = z.strictObject({
  title: z.string().max(512).nullable(),
  expected: z.string().max(8192).nullable(),
  observed: z.string().max(8192).nullable(),
  reproduction: z.string().max(8192).nullable(),
  evidence: z.string().max(8192).nullable()
})

export const findingRecordSchema = z.strictObject({
  record: z.literal('finding'),
  ...memberPosition,
  review: pipelineToken,
  /** The reviewer's own ID, or one made from the finding's name. */
  findingId: pipelineToken,
  criterion: pipelineToken.nullable(),
  commit: known(gitOid),
  /** The first record in this run with the same finding and member, when it isn't this one. */
  firstReported: pipelineToken.nullable(),
  detail: artifactRefSchema
})

export const resolutionRecordSchema = z.strictObject({
  record: z.literal('resolution'),
  ...memberPosition,
  finding: pipelineToken,
  /** `not-repeated` only means a later failing review left it out. */
  outcome: z.enum(['review-passed', 'not-repeated', 'overridden']),
  by: pipelineToken,
  commit: known(gitOid)
})

export const decisionRecordSchema = z.strictObject({
  record: z.literal('decision'),
  ...position,
  kind: z.string().max(64),
  optionId: z.string().max(128).nullable(),
  by: z.string().max(256).nullable(),
  /** The visits it let the run go past without a pass. */
  overrides: z.array(pipelineToken).max(64)
})

/** A stored record that can't be shown: `altered` no longer matches its digest. */
const unreadableRecordSchema = z.strictObject({
  record: z.literal('unreadable'),
  key: pipelineToken,
  reason: z.enum(['altered', 'unsupported'])
})

export const evidenceRecordSchema = z.discriminatedUnion('record', [
  attemptRecordSchema,
  launchRecordSchema,
  outputRecordSchema,
  checkRecordSchema,
  reviewRecordSchema,
  findingRecordSchema,
  resolutionRecordSchema,
  decisionRecordSchema,
  unreadableRecordSchema
])

/** Whether a check or review still stands against its stage and member's newest output. */
export const checkStandingSchema = z.enum(['current', 'invalidated', 'unverified-input', 'unknown'])

/** One check or review tied to the digest it tested; standing is derived, never gated on. */
export const correlatedCheckSchema = z.strictObject({
  key: pipelineToken,
  outcome: z.string().max(64),
  standing: checkStandingSchema,
  testedDigest: z.string().max(128).nullable()
})
export const correlatedReviewSchema = correlatedCheckSchema

/** One stage attempt's correlation across checks, reviews and findings, all digests and keys. */
export const stageAttemptCorrelationSchema = z.strictObject({
  runId: pipelineToken,
  stageId: pipelineStageId,
  memberKey: pipelineMemberKey,
  memberHost: z.string().min(1).max(256),
  attempt: count.nullable(),
  parentAttemptKey: pipelineToken.nullable(),
  resetReason: pipelineToken.nullable(),
  testedDigest: z.string().max(128).nullable(),
  coverage: z.enum(['complete', 'partial', 'unknown']),
  checks: z.array(correlatedCheckSchema).max(512),
  reviews: z.array(correlatedReviewSchema).max(512),
  findingIds: z.array(pipelineToken).max(512)
})

export type CheckStanding = z.infer<typeof checkStandingSchema>
export type CorrelatedCheck = z.infer<typeof correlatedCheckSchema>
export type CorrelatedReview = z.infer<typeof correlatedReviewSchema>
export type StageAttemptCorrelation = z.infer<typeof stageAttemptCorrelationSchema>

export type ArtifactRef = z.infer<typeof artifactRefSchema>
export type WorkerArtifactRef = z.infer<typeof workerArtifactRefSchema>
export type RunLineage = z.infer<typeof runLineageSchema>
export type RequirementsRef = z.infer<typeof requirementsRefSchema>
export type MechanismRef = z.infer<typeof mechanismRefSchema>
export type ResourceInput = z.infer<typeof resourceInputSchema>
export type FindingDetail = z.infer<typeof findingDetailSchema>
export type LaunchSnapshot = z.infer<typeof launchSnapshotSchema>
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>
export type AttemptRecord = z.infer<typeof attemptRecordSchema>
export type OutputRecord = z.infer<typeof outputRecordSchema>
export type CheckRecord = z.infer<typeof checkRecordSchema>
export type ReviewRecord = z.infer<typeof reviewRecordSchema>
export type FindingRecord = z.infer<typeof findingRecordSchema>
