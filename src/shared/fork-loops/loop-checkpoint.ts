import { z } from 'zod'
import type {
  CandidateStanding,
  ComparisonReason
} from '../../packages/plugin-sdk/objective-comparison'
import { UnmetItemSchema } from './adaptive-observation'

const TimestampMsSchema = z.number().int().nonnegative()
const SeqSchema = z.number().int().min(1)

export const LoopAttemptSchema = z
  .object({ n: z.number().int().nonnegative(), attempt: z.number().int().nonnegative() })
  .strict()
export type LoopAttempt = z.infer<typeof LoopAttemptSchema>

export function attemptName({ n, attempt }: LoopAttempt): string {
  return `${n}.${attempt}`
}

/**
 * Names one checkpoint exactly, for a handoff or a restore that acts on it later. It stops matching
 * when the checkpoint is withdrawn or judged under another objective, or files are restored.
 */
export const LoopCheckpointReferenceSchema = z
  .object({
    version: z.literal(1),
    loopId: z.string().min(1),
    checkpoint: SeqSchema,
    objectiveRevision: z.number().int().min(1),
    scope: z.string().min(1),
    /** The iteration that produced the files; null for the state before the first one. */
    attempt: LoopAttemptSchema.nullable(),
    /** Identity of the workspace state the evidence describes. */
    input: z.string().nullable(),
    /** Digest over the saved copies of the outputs git does not hold. */
    outputs: z.string().nullable(),
    /** Restores of this loop so far. A result measured under a lower number is stale. */
    epoch: z.number().int().nonnegative()
  })
  .strict()
export type LoopCheckpointReference = z.infer<typeof LoopCheckpointReferenceSchema>

export const CheckpointMetricsSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('reading'),
      value: z.number(),
      unit: z.string(),
      readings: z.number().int().min(1)
    })
    .strict(),
  z
    .object({
      kind: z.literal('signals'),
      passing: z.number().int().nonnegative(),
      required: z.number().int().nonnegative()
    })
    .strict()
])
export type CheckpointMetrics = z.infer<typeof CheckpointMetricsSchema>

/** How the result compares with the best one before it; `unknown` proves nothing either way. */
export const CheckpointStandingSchema = z.enum(['better', 'same', 'worse', 'unknown'])
export type CheckpointStanding = z.infer<typeof CheckpointStandingSchema>

export const CheckpointCostSchema = z
  .object({
    iterationsCompleted: z.number().int().nonnegative(),
    activeMs: z.number().nonnegative(),
    costUsd: z.number().nullable()
  })
  .strict()
export type CheckpointCost = z.infer<typeof CheckpointCostSchema>

/** What a comparison needs from a checkpoint after its observations are pruned. */
export const CheckpointMeasuresSchema = z
  .object({
    version: z.literal(1),
    /** Null when it wasn't recorded or the readings come from more than one machine. */
    environment: z.string().nullable(),
    doubts: z.array(z.enum(['workspace-unknown', 'protected-paths', 'attempt-unfinished'])),
    /** One entry per number that was tried, so a missing key means nobody tried it. */
    metrics: z.record(
      z.string(),
      z
        .object({
          unit: z.string(),
          readings: z.array(z.number()),
          /** Why there is none, redacted; null when there is one. */
          reason: z.string().nullable(),
          evidence: z.array(z.number().int())
        })
        .strict()
    ),
    /** The checkpoint this one was restored from, when its files were proven the same. */
    sameFilesAs: SeqSchema.nullable(),
    /** False means the spending beside it is a lower bound. */
    spendingIsKnown: z.boolean()
  })
  .strict()
export type CheckpointMeasures = z.infer<typeof CheckpointMeasuresSchema>

export const LoopCheckpointViewSchema = z
  .object({
    reference: LoopCheckpointReferenceSchema,
    at: TimestampMsSchema,
    roles: z.array(z.enum(['baseline', 'best', 'latest'])),
    /** The checkpoint this work started from; null for the first. */
    parent: z.object({ checkpoint: SeqSchema, attempt: LoopAttemptSchema.nullable() }).nullable(),
    restoredFrom: SeqSchema.nullable(),
    metrics: CheckpointMetricsSchema.nullable(),
    standing: CheckpointStandingSchema,
    /** Observations the judgement rests on, by `seq`. */
    evidence: z.array(z.number().int()),
    unmet: z.array(UnmetItemSchema),
    eligible: z.boolean(),
    ineligibleReason: z.string().nullable(),
    withdrawnReason: z.string().nullable(),
    /** Spending of the whole loop up to here; a restore never takes any of it back. */
    cost: CheckpointCostSchema,
    recovery: z
      .object({ state: z.enum(['full', 'partial', 'none']), reasons: z.array(z.string()) })
      .strict()
  })
  .strict()
export type LoopCheckpointView = z.infer<typeof LoopCheckpointViewSchema>

/** Something that left the workspace. Restoring files never undoes it. */
export const LoopExternalEffectSchema = z
  .object({
    seq: SeqSchema,
    at: TimestampMsSchema,
    iteration: LoopAttemptSchema.nullable(),
    kind: z.enum(['commit', 'reported']),
    description: z.string()
  })
  .strict()
export type LoopExternalEffect = z.infer<typeof LoopExternalEffectSchema>

export const RestoreFileSchema = z
  .object({
    path: z.string(),
    change: z.enum(['replace', 'create', 'remove']).nullable(),
    /** Who changed the file since the checkpoint; `mixed` is the loop and someone else. */
    owner: z.enum(['loop', 'other', 'mixed', 'unknown']),
    /** `kept` is someone else's. A `blocked` file, or one without a `change`, can't be selected. */
    state: z.enum(['ready', 'kept', 'needs-consent', 'blocked']),
    reason: z.string().nullable()
  })
  .strict()
export type RestoreFile = z.infer<typeof RestoreFileSchema>

export const LoopRestorePreviewSchema = z
  .object({
    reference: LoopCheckpointReferenceSchema,
    /** Send back to apply; it stops matching once any listed file or its owner changes. */
    token: z.string(),
    files: z.array(RestoreFileSchema),
    /** From the files as they are to the checkpoint's. */
    diff: z.string(),
    diffTruncated: z.boolean(),
    effects: z.array(LoopExternalEffectSchema),
    recovery: LoopCheckpointViewSchema.shape.recovery
  })
  .strict()
export type LoopRestorePreview = z.infer<typeof LoopRestorePreviewSchema>

export const LoopRestoreRecordSchema = z
  .object({
    seq: SeqSchema,
    checkpoint: SeqSchema,
    trigger: z.enum(['automatic', 'user']),
    state: z.enum(['applying', 'applied', 'rolled-back', 'conflict']),
    at: TimestampMsSchema,
    /** Files written, or the ones that were about to be. */
    files: z.array(z.string()),
    reason: z.string().nullable(),
    /** After a rollback: files someone changed meanwhile, which were left as they are. */
    differs: z.array(z.string()),
    /** Kept with a conflict, because the files may have moved on by the time someone looks. */
    diff: z.string().nullable()
  })
  .strict()
export type LoopRestoreRecord = z.infer<typeof LoopRestoreRecordSchema>

/** Results that trade one goal for another, and no rule that picks between them. */
export const LoopResultQuestionSchema = z
  .object({
    reason: z.enum(['choice_not_authorized', 'choice_no_longer_valid', 'order_unresolved']),
    options: z.number().int().nonnegative()
  })
  .strict()
export type LoopResultQuestion = z.infer<typeof LoopResultQuestionSchema>

export type LoopComparedMeasure = {
  value: number | null
  /** A null end is open: too few readings to say. */
  low: number | null
  high: number | null
  readings: number
  needed: number
  reason: string | null
}

export type LoopComparedResult = {
  checkpoint: number
  /** Earlier measurements of the same files, which this one replaces. */
  replaces: number[]
  standing: CandidateStanding
  selectable: boolean
  /** The SDK's codes, as `code:subject`. */
  reasons: ComparisonReason[]
  dominatedBy: { checkpoint: number; better: string[] }[]
  tiedWith: number[]
  uncertainAgainst: number[]
  measures: Record<string, LoopComparedMeasure>
  spendingIsKnown: boolean
}

/** Whether a result is still in the running, by the rule the SDK picks one with. */
export function isContender({
  standing,
  selectable
}: Pick<LoopComparedResult, 'standing' | 'selectable'>): boolean {
  return selectable && (standing === 'frontier' || standing === 'inconclusive')
}

export type LoopResultComparison = {
  /** The goal's own metric first. */
  metrics: {
    id: string
    label: string | null
    unit: string
    direction: 'increase' | 'decrease'
    minimumChange: number
    limit: number | null
  }[]
  order: string[] | null
  baseline: number | null
  /** Null after a restore, until its files are measured. */
  current: number | null
  results: LoopComparedResult[]
  selection:
    | {
        kind: 'selected'
        checkpoint: number
        reason: 'user_choice' | 'only_candidate' | 'configured_order' | 'equivalent'
      }
    | { kind: 'ask'; reason: LoopResultQuestion['reason']; options: number[] }
    | { kind: 'none'; reason: string }
  choice: { checkpoint: number; at: number } | null
}

export type LoopCheckpointList = {
  checkpoints: LoopCheckpointView[]
  restores: LoopRestoreRecord[]
  effects: LoopExternalEffect[]
  /** Absent for a goal without trade-offs, and from a host that can't compare. */
  comparison?: LoopResultComparison
}

/** Why `reference` may no longer be acted on, or null while it still names the live checkpoint. */
export function staleReferenceReason(
  reference: LoopCheckpointReference,
  live: { reference: LoopCheckpointReference; withdrawnReason: string | null } | null
): string | null {
  if (!live || live.reference.loopId !== reference.loopId) {
    return 'the checkpoint no longer exists'
  }
  if (live.withdrawnReason !== null) {
    return `the checkpoint was withdrawn: ${live.withdrawnReason}`
  }
  const now = live.reference
  const same =
    now.checkpoint === reference.checkpoint &&
    now.objectiveRevision === reference.objectiveRevision &&
    now.scope === reference.scope &&
    now.input === reference.input &&
    now.outputs === reference.outputs &&
    now.attempt?.n === reference.attempt?.n &&
    now.attempt?.attempt === reference.attempt?.attempt
  if (!same) {
    return 'the checkpoint does not match the one that was named'
  }
  return now.epoch === reference.epoch ? null : 'the files were restored since it was named'
}
