import { z } from 'zod'

export const WORK_START_CONTRACT_VERSION = 1 as const

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const projectKeySchema = z.string().regex(/^(project|folder):[^\0\r\n]+$/)
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/)

export const trackerRefSchema = z.strictObject({
  namespace: z.string().min(1).max(128),
  projectKey: projectKeySchema,
  uid: z.string().min(1).max(256),
  id: z.string().min(1).max(128),
  revision: z.number().int().positive()
})

export const workApprovalSchema = z.strictObject({
  subject: z.string().min(1).max(256),
  digest: sha256Hex,
  expiresAt: z.number().int().positive()
})

export const workCreateParamsSchema = z.strictObject({
  operationId: token,
  workspace: z.string().min(1).max(4096),
  brief: z.string().min(1).max(300),
  tracker: trackerRefSchema,
  approval: workApprovalSchema.optional()
})

export const workOperationOutcomeSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('committed'),
    operationId: token,
    reference: z.string().min(1).max(512)
  }),
  z.strictObject({
    status: z.enum(['pending', 'missing', 'refused']),
    operationId: token
  })
])

export const operationsGetParamsSchema = z.strictObject({
  operationId: token
})

export const workflowsCatalogParamsSchema = z.strictObject({})

export const workflowsCatalogResultSchema = z.strictObject({
  workstreams: z.array(
    z.strictObject({
      id: z.string().min(1).max(128),
      name: z.string().min(1).max(256),
      archived: z.boolean()
    })
  ),
  repos: z.array(
    z.strictObject({
      id: z.string().min(1).max(256),
      label: z.string().min(1).max(256),
      baseRef: z.string().min(1).max(256).nullable()
    })
  ),
  agent: z.string().min(1).max(64).nullable(),
  model: z.string().min(1).max(128).nullable(),
  branchPrefix: z.string().min(1).max(64).nullable()
})

export const stepResourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workstream'),
    workstreamId: z.string().min(1).max(128),
    label: z.string().min(1).max(256)
  }),
  z.strictObject({
    kind: z.literal('todo'),
    workstreamId: z.string().min(1).max(128),
    todoId: z.string().min(1).max(128),
    label: z.string().min(1).max(256)
  })
])

export const stepStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('running'),
    attention: z.string().max(500).nullable().optional()
  }),
  z.strictObject({
    state: z.literal('done'),
    prUrl: z.string().max(2048).nullable().optional()
  }),
  z.strictObject({
    state: z.literal('failed'),
    reason: z.string().min(1).max(1000)
  }),
  z.strictObject({
    state: z.literal('gone')
  })
])

export const workflowsFindParamsSchema = z.strictObject({
  stepKey: z.string().min(1).max(256)
})

export const workflowsFindResultSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('unknown'), reason: z.string().min(1).max(500) }),
  z.strictObject({
    state: z.enum(['incomplete', 'live', 'ended']),
    attempt: z.number().int().positive(),
    resource: stepResourceSchema,
    status: stepStatusSchema.optional()
  })
])

export const workflowOriginSchema = z.strictObject({
  stepKey: z.string().min(1).max(256),
  attempt: z.number().int().positive(),
  lineage: z.strictObject({
    runId: z.string().min(1).max(128),
    stepId: z.string().min(1).max(128),
    depth: z.number().int().nonnegative()
  })
})

export const workflowPlanSchema = z.object({
  action: z.enum(['new_workstream', 'feed_workstream']),
  workstreamId: z.string().min(1).max(128).nullable().optional(),
  orchestratorAgent: z.string().min(1).max(64).nullable().optional(),
  orchestratorModel: z.string().min(1).max(128).nullable().optional(),
  repoId: z.string().min(1).max(256).nullable().optional(),
  baseRef: z.string().min(1).max(256).nullable().optional()
})

export const workflowsLaunchParamsSchema = z.strictObject({
  operationId: token,
  origin: workflowOriginSchema,
  plan: workflowPlanSchema,
  // Earlier Issues releases add worktree names, titles over the limit, nulls and a definition.
  intent: z.object({
    title: z
      .string()
      .min(1)
      .transform((title) => title.slice(0, 180)),
    description: z.string().max(4000).optional()
  }),
  brief: z.string().min(1).max(4000),
  tracker: trackerRefSchema,
  definition: z.unknown().optional()
})

export const workflowsResumeParamsSchema = z.strictObject({
  operationId: token,
  origin: workflowOriginSchema,
  plan: workflowPlanSchema,
  resource: stepResourceSchema
})

export const workflowsLaunchResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('started'),
    resource: stepResourceSchema
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.string().min(1).max(64),
    reason: z.string().min(1).max(1000)
  })
])

export const workflowsStatusParamsSchema = z.strictObject({
  resource: stepResourceSchema
})

export type TrackerRef = z.infer<typeof trackerRefSchema>
export type WorkCreateParams = z.infer<typeof workCreateParamsSchema>
export type WorkOperationOutcome = z.infer<typeof workOperationOutcomeSchema>
export type WorkflowsCatalogResult = z.infer<typeof workflowsCatalogResultSchema>
export type StepResource = z.infer<typeof stepResourceSchema>
export type StepStatus = z.infer<typeof stepStatusSchema>
export type WorkflowsFindResult = z.infer<typeof workflowsFindResultSchema>
export type WorkflowsLaunchParams = z.infer<typeof workflowsLaunchParamsSchema>
export type WorkflowsResumeParams = z.infer<typeof workflowsResumeParamsSchema>
export type WorkflowsLaunchResult = z.infer<typeof workflowsLaunchResultSchema>
