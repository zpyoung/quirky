import { z } from 'zod'
import {
  exportedRunSummarySchema,
  exportedStageDetailSchema,
  operationOutcomeResult,
  pipelineMemberKey,
  pipelineToken,
  runsGetParams,
  runsListParams,
  runsStartParams
} from './pipelines-exports-v1'
import {
  artifactRefSchema,
  checkRecordSchema,
  evidenceRecordSchema,
  stageAttemptCorrelationSchema,
  launchSnapshotSchema,
  mechanismRefSchema,
  outputRecordSchema,
  parentAttemptSchema,
  pipelineStageId,
  requirementsRefSchema,
  runLineageSchema
} from './replay-records-v2'

/**
 * Version 2 of the run exports, beside an unchanged version 1. A consumer asks for version 2 and
 * falls back when the host answers `incompatible`. `runs.changes` exists only in version 1 and
 * covers both.
 */

const unknownSchema = z.strictObject({ unknown: pipelineToken })

export const runsStartParamsV2 = runsStartParams.extend({
  /** The full instructions the owner reviewed, given to each agent in place of `brief`. */
  prompt: z.string().min(1).max(24_000).optional(),
  /** Recorded with the run, not added to any agent's instructions. */
  acceptanceCriteria: z.string().min(1).max(16_000).optional(),
  lineage: z
    .strictObject({
      purpose: z.string().min(1).max(64).optional(),
      parentRunId: pipelineToken.optional(),
      parentAttempt: parentAttemptSchema.optional()
    })
    .optional(),
  requirements: requirementsRefSchema.optional(),
  mechanism: mechanismRefSchema.optional()
})

export const exportedRunSummaryV2 = exportedRunSummarySchema.extend({
  ...runLineageSchema.shape,
  currentStageId: pipelineStageId.nullable()
})

export const runsListParamsV2 = runsListParams
export const runsListResultV2 = z.strictObject({
  runs: z.array(exportedRunSummaryV2).max(100),
  cursor: pipelineToken.nullable(),
  coverage: z.enum(['complete', 'partial', 'degraded'])
})

const { checks, sessions, decisions } = exportedStageDetailSchema.shape
export const exportedStageDetailV2 = exportedStageDetailSchema.extend({
  stageId: pipelineStageId,
  /** True when this repeats the last stage of the page before with its next records. */
  continued: z.boolean(),
  checks: z.array(checks.element),
  sessions: z.array(sessions.element.extend({ chargeId: pipelineToken })),
  decisions: z.array(decisions.element)
})

/** Every record, paged by size. Start again when `run.revision` changes between pages. */
export const runsGetParamsV2 = runsGetParams
export const runsGetResultV2 = z.strictObject({
  run: exportedRunSummaryV2,
  stages: z.array(exportedStageDetailV2),
  cursor: pipelineToken.nullable()
})

export const runsSnapshotParams = z.strictObject({ runId: pipelineToken })
export const runsSnapshotResult = z.strictObject({
  runId: pipelineToken,
  /** Unknown for runs launched before Pipelines recorded it. */
  snapshot: z.union([launchSnapshotSchema, unknownSchema]),
  members: z
    .array(
      z.strictObject({
        key: pipelineMemberKey,
        finalCommit: outputRecordSchema.shape.head,
        review: checkRecordSchema.shape.review
      })
    )
    .max(64),
  replay: z.strictObject({
    exact: z.boolean(),
    /** Why the run can't be repeated exactly. */
    missing: z
      .array(z.strictObject({ part: pipelineToken, reason: pipelineToken, count: z.number() }))
      .max(100)
  })
})

export const runsEvidenceParams = z.strictObject({
  runId: pipelineToken,
  /** Opt in to derived per-attempt correlation over the whole run; records are unchanged. */
  correlation: z.boolean().optional(),
  stageId: pipelineStageId.optional(),
  record: z
    .enum(['attempt', 'launch', 'output', 'check', 'review', 'finding', 'resolution', 'decision'])
    .optional(),
  cursor: pipelineToken.optional(),
  limit: z.number().int().min(1).max(200).default(100)
})
/** Records in the order they were made. They never change, so a cursor stays valid. */
export const runsEvidenceResult = z.strictObject({
  runId: pipelineToken,
  records: z.array(evidenceRecordSchema).max(200),
  cursor: pipelineToken.nullable(),
  /** Derived only when asked; absent on every existing answer, v1 and v2 alike. */
  correlation: z
    .strictObject({
      attempts: z.array(stageAttemptCorrelationSchema).max(2048),
      /** Record keys that could not be read, named so absence is never silent. */
      unreadableKeys: z.array(pipelineToken).max(2048),
      truncated: z.boolean()
    })
    .optional()
})

export const artifactsGetParams = z.strictObject({
  artifactId: pipelineToken,
  /** Position in the UTF-8 body, in bytes. */
  offset: z.number().int().nonnegative().default(0)
})
export const artifactsGetResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('available'),
    artifact: artifactRefSchema,
    expiresAt: z.string().max(64),
    offset: z.number().int().nonnegative(),
    base64: z.string().max(48_000),
    nextOffset: z.number().int().positive().nullable()
  }),
  z.strictObject({
    state: z.literal('unavailable'),
    artifact: artifactRefSchema,
    /** `not_captured`, `pending`, `expired`, `deleted`, `altered`, `too_large` or a host reason. */
    reason: pipelineToken
  })
])

/** What is known about the current stage's agent. Only `confirmed` says one is bound. */
export const launchStateSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('saved'), reason: z.string().max(512).optional() }),
  z.strictObject({
    state: z.literal('pending'),
    stageId: pipelineStageId,
    attempt: z.number().int().positive()
  }),
  z.strictObject({
    state: z.literal('confirmed'),
    stageId: pipelineStageId,
    attempt: z.number().int().positive(),
    sessionId: z.string().min(1),
    hostId: z.string().min(1),
    workspaceId: z.string().min(1)
  }),
  z.strictObject({ state: z.literal('refused'), reason: z.string().max(512) }),
  z.strictObject({ state: z.literal('unknown'), reason: z.string().max(512) })
])

export type LaunchState = z.infer<typeof launchStateSchema>

const [committed, refused, pending, missing] = operationOutcomeResult.options

/** `operations.get` version 2: version 1 plus `launch` once a run is committed. */
export const operationOutcomeResultV2 = z.discriminatedUnion('status', [
  committed.extend({ launch: launchStateSchema }),
  refused,
  pending,
  missing
])

export type RunsStartParamsV2 = z.infer<typeof runsStartParamsV2>
export type ExportedRunSummaryV2 = z.infer<typeof exportedRunSummaryV2>
export type ExportedStageDetailV2 = z.infer<typeof exportedStageDetailV2>
export type RunsGetResultV2 = z.infer<typeof runsGetResultV2>
export type RunsSnapshotResult = z.infer<typeof runsSnapshotResult>
export type RunsEvidenceResult = z.infer<typeof runsEvidenceResult>
export type ArtifactsGetResult = z.infer<typeof artifactsGetResult>
