import { z } from 'zod'
import {
  OBJECTIVE_RUNTIME_DEPENDENCIES_VERSION,
  ObjectiveWorkspacePathSchema,
  type ObjectiveEnrollmentPayload
} from './contract-types'
import { IdSchema } from './objective-action-base'
import { TaskKeySchema } from './plan-schema'

/** Past this a task needs a person's decision, so it cannot suspend itself forever. */
export const OBJECTIVE_DEPENDENCY_REQUESTS_MAX = 3
export const OBJECTIVE_DEPENDENCY_PATHS_MAX = 16
/** How long a suspended worker may stay unproven as stopped before a person is asked. */
export const OBJECTIVE_SUSPENDED_WORKER_STOP_MS = 15 * 60_000
export const OBJECTIVE_DEPENDENCY_TEXT_MAX = 1_000
export const OBJECTIVE_DEPENDENCY_CHECKPOINT_MAX = 8_000

export function acceptsDependencyRequests({
  runtimeDependencies
}: Pick<ObjectiveEnrollmentPayload, 'runtimeDependencies'>): boolean {
  return runtimeDependencies?.version === OBJECTIVE_RUNTIME_DEPENDENCIES_VERSION
}

/**
 * What a worker writes beside its v1 report when it can go no further. It names only the need: the
 * host binds the task, run, revision, attempt and operation from the dispatch that sent it.
 */
export const ObjectiveDependencyRequestSchema = z
  .object({
    version: z.literal(OBJECTIVE_RUNTIME_DEPENDENCIES_VERSION),
    provider: TaskKeySchema,
    requires: z
      .object({
        paths: z.array(ObjectiveWorkspacePathSchema).min(1).max(OBJECTIVE_DEPENDENCY_PATHS_MAX),
        contract: z.string().trim().min(1).max(OBJECTIVE_DEPENDENCY_TEXT_MAX).optional()
      })
      .strict(),
    reason: z.string().trim().min(1).max(OBJECTIVE_DEPENDENCY_TEXT_MAX),
    checkpoint: z.string().trim().min(1).max(OBJECTIVE_DEPENDENCY_CHECKPOINT_MAX)
  })
  .strict()
export type ObjectiveDependencyRequest = z.infer<typeof ObjectiveDependencyRequestSchema>

/** Each of these needs a decision, because waiting longer cannot settle it. */
export const ObjectiveDependencyProblemSchema = z.enum([
  'provider-removed',
  'dependency-cycle',
  'request-limit',
  'provider-output-missing',
  'base-superseded',
  'isolation-unavailable',
  'worker-not-stopped'
])
export type ObjectiveDependencyProblem = z.infer<typeof ObjectiveDependencyProblemSchema>

export const ObjectiveDependencyCancellationSchema = z.enum([
  'plan-replaced',
  'task-removed',
  'task-amended',
  'edits-lost'
])
export type ObjectiveDependencyCancellation = z.infer<typeof ObjectiveDependencyCancellationSchema>

/** `resumed` and `cancelled` are final; the other three still own the task's partial work. */
export const ObjectiveDependencyWaitStateSchema = z.enum([
  'waiting',
  'blocked',
  'woken',
  'resumed',
  'cancelled'
])
export type ObjectiveDependencyWaitState = z.infer<typeof ObjectiveDependencyWaitStateSchema>

export const ObjectiveDependencyWaitSchema = z
  .object({
    /** Also the evidence key of the one dispatch that may resume the task. */
    operationId: IdSchema,
    revisionId: IdSchema,
    taskKey: TaskKeySchema,
    ordinal: z.number().int().min(1),
    providerTaskKey: TaskKeySchema,
    requiredPaths: ObjectiveDependencyRequestSchema.shape.requires.shape.paths,
    requestReason: ObjectiveDependencyRequestSchema.shape.reason,
    /** The dispatch that asked, and the approved attempt it belongs to. */
    dispatchId: IdSchema,
    rootEvidenceKey: IdSchema,
    state: ObjectiveDependencyWaitStateSchema,
    /** On a woken wait, the problem the user accepted. */
    reason: z
      .union([ObjectiveDependencyProblemSchema, ObjectiveDependencyCancellationSchema])
      .nullable(),
    /** False means the edits sit in the enrolled workspace, so nothing else may write there. */
    isolated: z.boolean(),
    workerStoppedAtMs: z.number().int().nonnegative().nullable(),
    createdAtMs: z.number().int().nonnegative()
  })
  .strict()
export type ObjectiveDependencyWait = z.infer<typeof ObjectiveDependencyWaitSchema>

export function dependencyWaitIsOpen({ state }: Pick<ObjectiveDependencyWait, 'state'>): boolean {
  return state === 'waiting' || state === 'blocked' || state === 'woken'
}

/** Trace fields; absent for a run with no suspended task. */
export function summarizeDependencyWaits(waits: readonly ObjectiveDependencyWait[] | undefined): {
  dependencyWaits?: unknown
} {
  return waits && waits.length > 0
    ? {
        dependencyWaits: waits.map((wait) => ({
          operation: wait.operationId,
          task: wait.taskKey,
          provider: wait.providerTaskKey,
          requires: wait.requiredPaths,
          state: wait.state,
          reason: wait.reason,
          workerStopped: wait.workerStoppedAtMs !== null,
          sinceMs: wait.createdAtMs
        }))
      }
    : {}
}
