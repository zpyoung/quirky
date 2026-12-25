import { z } from 'zod'
import { pipelineMemberKey, pipelineToken, runCostSchema } from './pipelines-exports-v1'
import { pipelineStageId } from './replay-records-v2'

/**
 * What a stage's `recheck` policy did, beside the unchanged run exports. An older Pipelines answers
 * `incompatible`, and then nothing is known about rechecks. Every `checkKey` is a `check` record of
 * `runs.evidence`.
 */

const timestamp = z.string().max(64)
const count = z.number().int().nonnegative()
const commit = z.string().max(64).nullable()
/** Null when nobody timed it. Never read it as zero. */
const milliseconds = z.number().nonnegative().nullable()
const member = z.strictObject({ key: pipelineMemberKey, host: z.string().min(1).max(256) })
const criteria = z.array(pipelineToken).max(100)

export const recheckRecordSchema = z.strictObject({
  record: z.literal('recheck'),
  key: pipelineToken,
  stageId: pipelineStageId,
  member,
  /** The attempt that could not pass without this proof. */
  neededBy: z.strictObject({
    stageId: pipelineStageId,
    attempt: z.number().int().positive(),
    round: count
  }),
  /** Reason codes of `assessCheckResult` for the proof it replaces. */
  reasons: z.array(pipelineToken).max(32),
  from: commit,
  to: commit,
  /** Attempts that changed the workspace since that proof, oldest first. */
  repairs: z.array(pipelineToken).max(64),
  /** What the last of them inherited, `continue` for a kept session, or `untracked`. */
  strategy: pipelineToken,
  requirements: z.strictObject({ revision: pipelineToken, criteria }).nullable(),
  /** `reused` ran nothing: the workspace was back at a commit whose check still counts. */
  outcome: z.enum([
    'running',
    'passed',
    'failed',
    'unavailable',
    'discarded',
    'interrupted',
    'reused'
  ]),
  checkKey: pipelineToken.nullable(),
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
  elapsedMs: milliseconds,
  /** Time the host spent running commands. A check starts no agent, so nothing else is charged. */
  runnerMs: milliseconds
})

export const requirementProofSchema = z.strictObject({
  stageId: pipelineStageId,
  member,
  /** `unverified` covers an owner's approval, which is not a pass. */
  result: z.enum(['passed', 'failed', 'unverified']),
  applicability: z.enum(['applies', 'stale', 'unavailable', 'not-certifying']).nullable(),
  reasons: z.array(pipelineToken).max(32),
  commit,
  checkKey: pipelineToken.nullable()
})

/** An approved requirement as its stages' checks show it now. The ID is the snapshot's own. */
export const requirementRecordSchema = z.strictObject({
  record: z.literal('requirement'),
  source: pipelineToken,
  snapshot: z.strictObject({ id: z.string().max(256), revision: pipelineToken }),
  id: pipelineToken,
  state: z.enum(['met', 'partial', 'missing', 'unverified']),
  proofs: z.array(requirementProofSchema).max(64),
  /** Set when a requirement has more proofs than a record can list. Its state counts them all. */
  moreProofs: z.boolean()
})

/** Each time a check found, resolved or reopened a failure. Nothing here is ever removed. */
export const recheckFindingSchema = z.strictObject({
  record: z.literal('finding'),
  event: z.enum(['opened', 'resolved', 'reopened']),
  stageId: pipelineStageId,
  member,
  requirements: criteria,
  commit,
  checkKey: pipelineToken,
  at: timestamp
})

export const recheckExportRecordSchema = z.discriminatedUnion('record', [
  recheckRecordSchema,
  requirementRecordSchema,
  recheckFindingSchema
])

export const runsRechecksParams = z.strictObject({
  runId: pipelineToken,
  cursor: pipelineToken.optional()
})
/** A running recheck changes as it ends, so a cursor expires when anything in the list does. */
export const runsRechecksResult = z.strictObject({
  runId: pipelineToken,
  /** False when the definition asks for none; the list is then empty. */
  enabled: z.boolean(),
  records: z.array(recheckExportRecordSchema),
  cursor: pipelineToken.nullable()
})

const strategyReportSchema = z.strictObject({
  strategy: pipelineToken,
  /** Checks that ran again after a repair, in their own stage or for a later one. */
  checks: z.strictObject({
    count,
    passed: count,
    failed: count,
    runnerMs: z.number().nonnegative(),
    untimed: count
  }),
  /** The part of them a recheck policy asked for, with what it ended without a result. */
  rechecks: z.strictObject({
    passed: count,
    failed: count,
    unavailable: count,
    discarded: count,
    interrupted: count,
    /** Results that still counted, so nothing ran. */
    reused: count
  }),
  /** Reviews repeated after a repair, which are what a repair costs beyond its own session. */
  reviews: z.strictObject({ count, passed: count, failed: count, cost: runCostSchema })
})

const policyReportSchema = z.strictObject({
  runs: count,
  /** Cards that asked the owner about proof that no longer matched. */
  ownerQuestions: count,
  /** Of those, the ones approved without another check. */
  acceptedUnchecked: count,
  /** Failures that only running an accepted check again could show. */
  regressionsFound: count
})

export const rechecksReportParams = z.strictObject({
  /** The newest 100 runs when left out. */
  runIds: z.array(pipelineToken).min(1).max(100).optional()
})
export const rechecksReportResult = z.strictObject({
  strategies: z.array(strategyReportSchema).max(32),
  /** Runs without the policy are the baseline to compare the others with. */
  policy: z.strictObject({ on: policyReportSchema, off: policyReportSchema }),
  /** `partial` when there are runs, or records of a run, that this doesn't count. */
  coverage: z.enum(['complete', 'partial'])
})

export type RecheckRecord = z.infer<typeof recheckRecordSchema>
export type RequirementRecord = z.infer<typeof requirementRecordSchema>
export type RequirementProof = z.infer<typeof requirementProofSchema>
export type RecheckFinding = z.infer<typeof recheckFindingSchema>
export type RecheckExportRecord = z.infer<typeof recheckExportRecordSchema>
export type RunsRechecksResult = z.infer<typeof runsRechecksResult>
export type RechecksReportResult = z.infer<typeof rechecksReportResult>
