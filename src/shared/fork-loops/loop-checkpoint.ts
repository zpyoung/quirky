import { z } from 'zod'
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
    /** `kept` is someone else's work the restore leaves alone; `blocked` can never be selected. */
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

export type LoopCheckpointList = {
  checkpoints: LoopCheckpointView[]
  restores: LoopRestoreRecord[]
  effects: LoopExternalEffect[]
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
