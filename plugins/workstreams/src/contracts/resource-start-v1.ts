import { z } from 'zod'
import { workApprovalSchema, workCreateParamsSchema } from './work-start-v1'

const token = workCreateParamsSchema.shape.operationId
/** The host caps a session title at 200 characters, and the coordinator's adds a suffix. */
const MAX_TITLE = 180

/** Starts a Workstream from saved resources a person reviewed, so there is no tracker to name. */
export const createFromResourcesParamsSchema = z
  .strictObject({
    operationId: token,
    title: z.string().min(1).max(MAX_TITLE),
    prompt: z.string().min(1).max(32_768),
    coordinator: z.strictObject({
      agent: z.string().min(1).max(64),
      permissionMode: z.enum(['plan', 'ask', 'accept-edits', 'auto', 'full-access', 'own-settings'])
    }),
    // refused above what a Workstream allows, because lowering it would change what was reviewed.
    workerLimit: z.number().int().min(1).max(32).default(4),
    source: z.strictObject({
      namespace: z.literal('quirky.project-resources'),
      startId: token,
      digest: workApprovalSchema.shape.digest,
      resources: z.array(token).min(1).max(20)
    }),
    approval: workApprovalSchema
  })
  .refine(
    ({ operationId, source, approval }) =>
      source.digest === approval.digest && operationId === `start:${approval.digest}`,
    { message: 'The operation, source and approval must name the same draft.' }
  )

export const coordinatorLaunchSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('confirmed'),
    sessionId: z.string().min(1),
    promptDelivered: z.boolean()
  }),
  /** `reason` is a code, never text from the host. */
  z.strictObject({ state: z.literal('refused'), reason: z.string().min(1).max(64) }),
  /** `unknown` also covers a launch that failed without an answer: an agent may be open. */
  z.strictObject({ state: z.enum(['pending', 'unknown']) })
])

/** Answers both `work.createFromResources` 1 and `operations.get` 2. */
export const resourceStartOutcomeSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['missing', 'pending', 'unknown', 'refused']) }),
  z.strictObject({
    state: z.literal('committed'),
    workstreamId: z.string().min(1).max(128),
    name: z.string().min(1).max(256),
    launch: coordinatorLaunchSchema
  })
])

export type CreateFromResourcesParams = z.infer<typeof createFromResourcesParamsSchema>
export type CoordinatorLaunch = z.infer<typeof coordinatorLaunchSchema>
export type ResourceStartOutcome = z.infer<typeof resourceStartOutcomeSchema>
