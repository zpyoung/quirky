import { z } from 'zod'

export const PIPELINES_EXPORTS_CONTRACT_VERSION = 1 as const

export const pipelineToken = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
export const pipelineMemberKey = z
  .string()
  .regex(/^[A-Za-z0-9][^\0\r\n]*$/)
  .max(4200)
export const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/)

export const pinnedDefinitionRefSchema = z.strictObject({
  id: pipelineToken,
  revision: z.number().int().positive(),
  digest: sha256Hex
})

/** Matches plugins/issues/src/work-intents.ts (`definitions.list`). */
export const definitionsListParams = z.strictObject({
  cursor: pipelineToken.optional(),
  limit: z.number().int().min(1).max(100).default(25)
})

export const definitionsListResult = z.strictObject({
  items: z.array(pinnedDefinitionRefSchema.extend({ title: z.string().max(300) })).max(100),
  cursor: pipelineToken.nullable()
})

/** Matches plugins/issues/src/work-intents.ts (`runs.start` & `operations.get`). */
export const runsStartParams = z.strictObject({
  operationId: pipelineToken,
  workspace: z.string().min(1).max(4110),
  brief: z.string().min(1).max(4000),
  tracker: z.looseObject({
    namespace: pipelineToken,
    id: z.string().min(1).max(256),
    uid: z.string().min(1).max(256).optional(),
    kind: z.string().max(64).optional(),
    title: z.string().max(500).optional()
  }),
  approval: z.strictObject({
    subject: z.string().min(1).max(512),
    digest: sha256Hex,
    expiresAt: z.number().int().positive()
  }),
  definition: pinnedDefinitionRefSchema.optional()
})

export const operationsGetParams = z.strictObject({
  operationId: pipelineToken
})

export const operationOutcomeResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('committed'),
    operationId: pipelineToken,
    reference: z.strictObject({
      kind: z.literal('pipeline-run'),
      runId: pipelineToken,
      scopeId: pipelineToken.optional()
    })
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: pipelineToken,
    reason: z.string().max(512).optional()
  }),
  z.strictObject({
    status: z.literal('pending'),
    operationId: pipelineToken
  }),
  z.strictObject({
    status: z.literal('missing'),
    operationId: pipelineToken
  })
])

/** Matches plugins/issues/src/workflows/workflow-providers.ts (`workflows.*`). */
export const workflowCatalogItemSchema = z.strictObject({
  id: pipelineToken,
  valid: z.boolean(),
  definition: z
    .looseObject({
      id: pipelineToken,
      name: z.string(),
      description: z.string(),
      defaultFor: z.array(z.string()),
      stages: z.array(
        z.looseObject({
          id: pipelineToken,
          gate: z.looseObject({ kind: pipelineToken, check: z.string().optional() })
        })
      )
    })
    .nullable()
})

export const workflowsCatalogResult = z.strictObject({
  items: z.array(workflowCatalogItemSchema)
})

export const workflowResourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workstream'),
    workstreamId: pipelineToken,
    label: z.string().max(300)
  }),
  z.strictObject({
    kind: z.literal('one-off'),
    workstreamId: pipelineToken,
    label: z.string().max(300)
  }),
  z.strictObject({
    kind: z.literal('todo'),
    todoId: pipelineToken,
    label: z.string().max(300)
  }),
  z.strictObject({
    kind: z.literal('bot-item'),
    itemId: pipelineToken,
    label: z.string().max(300)
  })
])

export const workflowStatusResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('running'), attention: z.string().nullable() }),
  z.strictObject({ state: z.literal('done'), prUrl: z.string().nullable() }),
  z.strictObject({ state: z.literal('failed'), reason: z.string() }),
  z.strictObject({ state: z.literal('gone') })
])

export const workflowsFindParams = z.strictObject({ stepKey: pipelineToken })

export const workflowsFindResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({
    state: z.literal('incomplete'),
    resource: workflowResourceSchema,
    attempt: z.number().int().positive()
  }),
  z.strictObject({
    state: z.literal('live'),
    resource: workflowResourceSchema,
    attempt: z.number().int().positive()
  }),
  z.strictObject({
    state: z.literal('ended'),
    resource: workflowResourceSchema,
    attempt: z.number().int().positive(),
    status: workflowStatusResult
  }),
  z.strictObject({ state: z.literal('unknown'), reason: z.string() })
])

export const workflowsLaunchResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('started'), resource: workflowResourceSchema }),
  z.strictObject({
    status: z.literal('refused'),
    code: pipelineToken,
    reason: z.string().max(512)
  })
])

export const workflowsStatusParams = z.strictObject({ resource: workflowResourceSchema })

/** Public Run History & Run Observation v1 exports (replaces ctx.pipelines.runs & pipeline.run.changed). */
export const runCostSchema = z.strictObject({
  currency: z.string().min(1).max(16).nullable(),
  micros: z
    .string()
    .regex(/^-?\d+$/)
    .max(32)
    .nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

export const exportedRunSummarySchema = z.strictObject({
  runId: pipelineToken,
  scopeId: pipelineToken,
  pipelineId: pipelineToken,
  pipelineName: z.string().max(256),
  oneOff: z.boolean(),
  status: z.enum(['running', 'completed', 'stopped']),
  currentStageId: pipelineToken.nullable(),
  definition: z.strictObject({
    kind: z.enum(['snapshot', 'revision']),
    id: pipelineToken,
    revision: z.number().int().positive(),
    digest: sha256Hex
  }),
  revision: z.number().int().positive(),
  startedAt: z.string().max(64),
  updatedAt: z.string().max(64),
  finishedAt: z.string().max(64).nullable(),
  archivedAt: z.string().max(64).nullable(),
  coverage: z.enum(['complete', 'partial']),
  cost: runCostSchema
})

export const exportedStageDetailSchema = z.strictObject({
  stageId: pipelineToken,
  name: z.string().max(256),
  status: z.string().max(64),
  attempts: z.number().int().nonnegative(),
  round: z.number().int().nonnegative(),
  openedAt: z.string().max(64).nullable(),
  finishedAt: z.string().max(64).nullable(),
  cost: runCostSchema,
  gates: z.array(z.string().max(64)).max(100),
  moreGates: z.boolean(),
  checks: z
    .array(
      z.strictObject({
        memberKey: pipelineMemberKey,
        outcome: z.enum(['verified', 'failed', 'skipped', 'waived', 'unavailable', 'check-error']),
        attempt: z.number().int().nonnegative(),
        round: z.number().int().nonnegative(),
        at: z.string().max(64),
        diagnostic: z.string().max(1024)
      })
    )
    .max(50),
  sessions: z
    .array(
      z.strictObject({
        sessionId: pipelineToken,
        memberKey: pipelineMemberKey.nullable(),
        role: z.enum(['work', 'fix', 'check']),
        attempt: z.number().int().nonnegative().nullable(),
        round: z.number().int().nonnegative().nullable(),
        agent: z.string().max(128),
        model: z.string().max(256).nullable(),
        startedAt: z.string().max(64),
        endedAt: z.string().max(64).nullable(),
        outcome: z.string().max(64),
        cost: runCostSchema
      })
    )
    .max(50),
  decisions: z
    .array(
      z.strictObject({
        id: pipelineToken,
        kind: z.string().max(64),
        state: z.string().max(64),
        by: z.string().max(256).nullable(),
        at: z.string().max(64),
        round: z.number().int().nonnegative().nullable(),
        optionId: z.string().max(128).nullable()
      })
    )
    .max(50)
})

export const runsListParams = z.strictObject({
  status: z.enum(['running', 'completed', 'stopped']).optional(),
  scopeId: pipelineToken.optional(),
  oneOffOnly: z.boolean().optional(),
  cursor: pipelineToken.optional(),
  limit: z.number().int().min(1).max(100).default(50)
})

export const runsListResult = z.strictObject({
  runs: z.array(exportedRunSummarySchema).max(100),
  cursor: pipelineToken.nullable(),
  coverage: z.enum(['complete', 'partial', 'degraded'])
})

export const runsGetParams = z.strictObject({
  runId: pipelineToken,
  cursor: pipelineToken.optional()
})

export const runsGetResult = z.strictObject({
  run: exportedRunSummarySchema,
  stages: z.array(exportedStageDetailSchema).max(50),
  cursor: pipelineToken.nullable()
})

export const runsChangesParams = z.strictObject({
  cursor: pipelineToken.optional(),
  limit: z.number().int().min(1).max(100).default(50)
})

export const runsChangesResult = z.strictObject({
  events: z
    .array(
      z.strictObject({
        eventId: pipelineToken,
        cursor: pipelineToken,
        runId: pipelineToken,
        revision: z.number().int().positive(),
        status: z.enum(['running', 'completed', 'stopped']),
        at: z.string().max(64)
      })
    )
    .max(100),
  cursor: pipelineToken.nullable()
})

export type PinnedDefinitionRef = z.infer<typeof pinnedDefinitionRefSchema>
export type ExportedRunSummary = z.infer<typeof exportedRunSummarySchema>
export type ExportedStageDetail = z.infer<typeof exportedStageDetailSchema>
export type RunsGetResult = z.infer<typeof runsGetResult>
export type OperationOutcome = z.infer<typeof operationOutcomeResult>
export type RunCost = z.infer<typeof runCostSchema>
