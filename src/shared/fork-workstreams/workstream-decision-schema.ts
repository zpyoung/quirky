import { z } from 'zod'
import { floorReviewDetailsSchema } from '../needs-you/needs-you-floor-details'
import { openEnum } from '../zod-salvage'
import { stageDecisionMetaSchema } from './workstream-pipeline-schema'
import type {
  Decision,
  DecisionOption,
  DecisionSettlement,
  LiaisonEnvelope,
  StandingRule,
  WorkstreamLiaison
} from './workstream-decision-types'

export const LIAISON_STATE_VALUES = ['starting', 'running', 'restarting', 'stopped'] as const
export const DECISION_STATE_VALUES = ['awaiting-liaison', 'waiting-on-you', 'settled'] as const
export const DECISION_FLOOR_VALUES = ['scope-change', 'irreversible', 'required-stage'] as const
export const DECISION_SETTLER_VALUES = ['user', 'liaison'] as const
export const DECISION_SOURCE_KIND_VALUES = [
  'orchestrator',
  'worker-escalation',
  'pipeline'
] as const
export const STANDING_RULE_AUTHOR_VALUES = ['user', 'liaison'] as const

const isoTimestampSchema = z.string()

export const decisionOptionSchema: z.ZodType<DecisionOption, unknown> = z.looseObject({
  id: z.string(),
  label: z.string(),
  description: z.string().optional()
})

const decisionRefsSchema = z.looseObject({
  todoIds: z.array(z.string()),
  workerSessionIds: z.array(z.string())
})

export const workstreamLiaisonSchema: z.ZodType<WorkstreamLiaison, unknown> = z.looseObject({
  agent: z.string(),
  model: z.string().nullable(),
  agentSessionId: z.string().nullable(),
  providerSessionId: z.string().nullable(),
  runId: z.string(),
  state: openEnum(LIAISON_STATE_VALUES, 'stopped'),
  restarts: z.array(isoTimestampSchema)
})

export const decisionSettlementSchema: z.ZodType<DecisionSettlement, unknown> = z.looseObject({
  by: openEnum(DECISION_SETTLER_VALUES, 'liaison'),
  optionId: z.string().nullable(),
  text: z.string().nullable(),
  precedentId: z.string().nullable(),
  reopened: z.boolean(),
  at: isoTimestampSchema,
  withdrawn: z.boolean().default(false)
})

export const decisionSchema: z.ZodType<Decision, unknown> = z.looseObject({
  id: z.string(),
  number: z.number().int(),
  question: z.string(),
  options: z.array(decisionOptionSchema),
  presented: z
    .looseObject({ question: z.string(), options: z.array(decisionOptionSchema) })
    .nullable(),
  refs: decisionRefsSchema,
  floor: openEnum(DECISION_FLOOR_VALUES, 'irreversible').nullable(),
  floorDetails: floorReviewDetailsSchema.optional().catch(undefined),
  source: z.looseObject({
    kind: openEnum(DECISION_SOURCE_KIND_VALUES, 'orchestrator'),
    workerSessionId: z.string().nullable(),
    requestId: z.string().nullable()
  }),
  state: openEnum(DECISION_STATE_VALUES, 'waiting-on-you'),
  askId: z.string().nullable(),
  batchId: z.string().nullable(),
  sentAt: isoTimestampSchema.nullable(),
  settlement: decisionSettlementSchema.nullable(),
  history: z.array(decisionSettlementSchema),
  retired: z.boolean(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  stage: stageDecisionMetaSchema.nullable().default(null)
})

export const standingRuleSchema: z.ZodType<StandingRule, unknown> = z.looseObject({
  id: z.string(),
  text: z.string(),
  createdBy: openEnum(STANDING_RULE_AUTHOR_VALUES, 'user'),
  fromDecisionId: z.string().nullable(),
  createdAt: isoTimestampSchema,
  removedAt: isoTimestampSchema.nullable()
})

export const liaisonEnvelopeSchema: z.ZodType<LiaisonEnvelope, unknown> = z.looseObject({
  kind: z.string(),
  threadId: z.string().nullable(),
  refs: z.looseObject({
    todoIds: z.array(z.string()),
    workerSessionIds: z.array(z.string()),
    decisionIds: z.array(z.string())
  }),
  body: z.string()
})
