import { z } from 'zod'
import {
  OBJECTIVE_PATH_MAX_LENGTH,
  OBJECTIVE_TERRITORY_MAX_ENTRIES,
  ObjectiveTerritoryGlobSchema,
  ObjectiveWorkspacePathSchema
} from './contract-types'
import { OBJECTIVE_PLAN_MAX_TASKS, OBJECTIVE_REPORT_MAX_FILES, TaskKeySchema } from './plan-schema'

export const OBJECTIVE_CONFLICT_PATHS_MAX = 32

export const ObjectiveConflictSchedulingModeSchema = z.enum(['off', 'shadow', 'enforce'])
export type ObjectiveConflictSchedulingMode = z.infer<typeof ObjectiveConflictSchedulingModeSchema>

/** `hold` waits for the writer; `prefer-later` only ranks the task behind unaffected ones. */
export const ObjectiveConflictStrengthSchema = z.enum(['hold', 'prefer-later'])

export const ObjectiveConflictConstraintSchema = z
  .object({
    taskKey: TaskKeySchema,
    writerTaskKey: TaskKeySchema,
    writerAttemptFingerprint: z.string().min(1).max(1_024),
    strength: ObjectiveConflictStrengthSchema,
    /** Whether the writer's side comes from its plan entry or from its validated report. */
    writerPathSource: z.enum(['planned', 'reported']),
    /** Bounded to the first overlaps; a constraint always has at least one. */
    paths: z
      .array(z.string().min(1).max(OBJECTIVE_PATH_MAX_LENGTH))
      .min(1)
      .max(OBJECTIVE_CONFLICT_PATHS_MAX)
  })
  .strict()
export type ObjectiveConflictConstraint = z.infer<typeof ObjectiveConflictConstraintSchema>

export const ObjectiveConflictReleaseReasonSchema = z.enum([
  'writer-applied',
  'writer-failed',
  'writer-cancelled',
  'writer-replaced',
  'task-dispatched',
  'prediction-withdrawn',
  'plan-replaced',
  'scheduling-off'
])
export type ObjectiveConflictReleaseReason = z.infer<typeof ObjectiveConflictReleaseReasonSchema>

const TimestampSchema = z.number().int().nonnegative()

/** One predicted wait, kept apart from the plan's own dependencies. */
export const ObjectiveConflictRecordSchema = ObjectiveConflictConstraintSchema.extend({
  revisionId: z.string().min(1).max(1_024),
  mode: ObjectiveConflictSchedulingModeSchema.exclude(['off']),
  sinceMs: TimestampSchema,
  releasedAtMs: TimestampSchema.nullable(),
  releaseReason: ObjectiveConflictReleaseReasonSchema.nullable(),
  /** Host-validated changed paths; null until that side has reported. */
  taskChangedPaths: z.array(ObjectiveWorkspacePathSchema).nullable(),
  writerChangedPaths: z.array(ObjectiveWorkspacePathSchema).nullable()
}).strict()
export type ObjectiveConflictRecord = z.infer<typeof ObjectiveConflictRecordSchema>

export const ObjectiveConflictPlanTaskSchema = z
  .object({
    taskKey: TaskKeySchema,
    declaredPaths: z.array(ObjectiveWorkspacePathSchema).max(OBJECTIVE_REPORT_MAX_FILES).optional(),
    territory: z.array(ObjectiveTerritoryGlobSchema).max(OBJECTIVE_TERRITORY_MAX_ENTRIES).optional()
  })
  .strict()
export type ObjectiveConflictPlanTask = z.infer<typeof ObjectiveConflictPlanTaskSchema>

/** Host-side scheduling input, re-read from the approved revision on every snapshot. */
export const ObjectiveConflictSchedulingSchema = z
  .object({
    mode: ObjectiveConflictSchedulingModeSchema,
    problem: z.string().min(1).nullable(),
    tasks: z.array(ObjectiveConflictPlanTaskSchema).max(OBJECTIVE_PLAN_MAX_TASKS),
    records: z.array(ObjectiveConflictRecordSchema)
  })
  .strict()
export type ObjectiveConflictScheduling = z.infer<typeof ObjectiveConflictSchedulingSchema>
