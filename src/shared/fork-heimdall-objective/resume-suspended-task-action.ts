import { z } from 'zod'
import {
  ObjectiveDependencyProblemSchema,
  ObjectiveDependencyWaitSchema
} from './dependency-wait-types'
import { ActionBase, IdSchema, ReplaySafeSchema } from './objective-action-base'
import { TaskKeySchema } from './plan-schema'

/** Lets one suspended task continue despite one exact problem. Never automatic. */
export const ResumeSuspendedTaskActionSchema = z
  .object({
    ...ActionBase,
    kind: z.literal('resume-suspended-task'),
    capability: z.literal('implement'),
    recovery: ReplaySafeSchema,
    revisionId: IdSchema,
    taskKey: TaskKeySchema,
    operationId: IdSchema,
    providerTaskKey: TaskKeySchema,
    problem: ObjectiveDependencyProblemSchema,
    requiredPaths: ObjectiveDependencyWaitSchema.shape.requiredPaths,
    requestReason: ObjectiveDependencyWaitSchema.shape.requestReason,
    approvalRequired: z.literal(true)
  })
  .strict()
export type ResumeSuspendedTaskAction = z.infer<typeof ResumeSuspendedTaskActionSchema>
