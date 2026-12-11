import { z } from 'zod'
import { ISSUE_KINDS } from '../issues/issue-types'
import { openEnum, salvagingArray } from '../zod-salvage'
import {
  isoTimestampSchema,
  obj,
  persistedTuiAgentSchema,
  strictTuiAgentSchema
} from './pipeline-schema-primitives'
import {
  MODEL_FAMILY_VALUES,
  CAST_RULE_VALUES,
  EVIDENCE_GATE_CHECK_VALUES,
  PIPELINE_RUN_STATUS_VALUES,
  STAGE_STATUS_VALUES,
  STAGE_SESSION_ROLE_VALUES,
  STAGE_PASSED_BY_VALUES,
  STAGE_SKIPPED_BY_VALUES,
  STAGE_DECISION_KIND_VALUES,
  STAGE_DECISION_DEGRADED_REASON_VALUES,
  MEMBER_GATE_CHECK_STATUS_VALUES,
  MEMBER_GATE_CHECK_REASON_VALUES,
  PIPELINE_VALIDATION_TAB_VALUES
} from './pipeline-schema-enum-values'
import {
  buildStageKindDefinitionSchemas,
  gateCacheEntrySchema,
  reviewRunStateSchema,
  taskGraphRunStateSchema
} from './pipeline-stage-kinds-schema'
import type {
  AuthorRecord,
  CastOverride,
  CastSelector,
  GateRunIntent,
  LockedTest,
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PeerMemberState,
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineRun,
  PipelineStage,
  PipelineValidationIssue,
  RoundSide,
  StageCast,
  StageDecisionMeta,
  StageGate,
  StageLimits,
  StageRoundRecord,
  StageRounds,
  StageRunState,
  StageSessionBinding,
  StageSkipCondition,
  StageVerdict,
  StageView,
  TierCandidate
} from './workstream-pipeline-types'

export {
  CHECKPOINT_STATUS_VALUES,
  CI_PROVIDER_VALUES,
  FINDING_CONFIDENCE_VALUES,
  GATE_CACHE_STATUS_VALUES,
  GATE_RECORD_KIND_VALUES,
  GATE_RECORD_RESULT_VALUES,
  GATE_VIA_VALUES,
  LEDGER_ORIGIN_VALUES,
  LENS_REPORT_STATUS_VALUES,
  LENS_ROUND_LENS_STATUS_VALUES,
  LENS_ROUND_MODE_VALUES,
  REWORK_RULING_BY_VALUES,
  REWORK_RULING_VALUES,
  RULING_DECISION_VALUES,
  SEVERITY_VALUES,
  STAGE_KIND_VALUES,
  TASK_DEGRADED_VALUES,
  TASK_GRAPH_APPROVAL_VALUES,
  TASK_STATUS_VALUES
} from './pipeline-stage-kinds-types'
export {
  MODEL_FAMILY_VALUES,
  CAST_RULE_VALUES,
  EVIDENCE_GATE_CHECK_VALUES,
  PIPELINE_RUN_STATUS_VALUES,
  STAGE_STATUS_VALUES,
  STAGE_SESSION_ROLE_VALUES,
  STAGE_PASSED_BY_VALUES,
  STAGE_SKIPPED_BY_VALUES,
  STAGE_DECISION_KIND_VALUES,
  STAGE_DECISION_DEGRADED_REASON_VALUES,
  MEMBER_GATE_CHECK_STATUS_VALUES,
  MEMBER_GATE_CHECK_REASON_VALUES,
  PIPELINE_VALIDATION_TAB_VALUES,
  PIPELINE_STARTER_VALUES
} from './pipeline-schema-enum-values'
export {
  PIPELINE_ACTIVITY_KIND_VALUES,
  PIPELINE_LIAISON_SIGNAL_KIND_VALUES,
  PIPELINE_SIGNAL_KIND_VALUES
} from './pipeline-signal-kind-values'
export {
  gateCacheEntrySchema,
  taskSpecSchema,
  taskRunRecordSchema,
  gateRecordSchema,
  findingSchema,
  lensReportSchema,
  rulingSchema,
  ledgerEntrySchema,
  lensRoundRecordSchema,
  checkpointRecordSchema,
  taskGraphRunStateSchema,
  reviewRunStateSchema
} from './pipeline-stage-kinds-schema'

export const PIPELINE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/

export const DEFAULT_STAGE_LIMITS: StageLimits = {
  softMinutes: 30,
  hardMinutes: 60,
  idleMinutes: 10,
  noProgressMinutes: 20,
  relaunches: 2
}

const modelFamilySchema = openEnum(MODEL_FAMILY_VALUES, 'unknown')
const stageSessionRoleSchema = openEnum(STAGE_SESSION_ROLE_VALUES, 'work')
const pipelineRunStatusSchema = openEnum(PIPELINE_RUN_STATUS_VALUES, 'running')
const stageStatusSchema = openEnum(STAGE_STATUS_VALUES, 'open')
const stagePassedBySchema = openEnum(STAGE_PASSED_BY_VALUES, 'gate')
const stageSkippedBySchema = openEnum(STAGE_SKIPPED_BY_VALUES, 'user')

export const tierCandidateSchema: z.ZodType<TierCandidate, unknown> = z.looseObject({
  agent: persistedTuiAgentSchema,
  model: z.string().optional(),
  effort: z.string().optional()
})

export const tierCandidateInputSchema: z.ZodType<TierCandidate, unknown> = z.strictObject({
  agent: strictTuiAgentSchema,
  model: z.string().trim().min(1).max(512).optional(),
  effort: z.string().trim().min(1).max(128).optional()
})

function buildDefinitionSchemas(strict: boolean) {
  const agentSchema = strict ? strictTuiAgentSchema : persistedTuiAgentSchema
  const castSelector: z.ZodType<CastSelector, unknown> = z.discriminatedUnion('kind', [
    obj(strict, {
      kind: z.literal('agent'),
      agent: agentSchema,
      model: z.string().optional(),
      effort: z.string().optional()
    }),
    obj(strict, {
      kind: z.literal('rule'),
      rule: strict ? z.enum(CAST_RULE_VALUES) : openEnum(CAST_RULE_VALUES, 'any')
    })
  ])
  const stageCast: z.ZodType<StageCast, unknown> = obj(strict, {
    primary: castSelector,
    fallbacks: z.array(castSelector).default([])
  })
  const stageGate: z.ZodType<StageGate, unknown> = z.discriminatedUnion('kind', [
    obj(strict, {
      kind: z.literal('evidence'),
      check: strict
        ? z.enum(EVIDENCE_GATE_CHECK_VALUES)
        : openEnum(EVIDENCE_GATE_CHECK_VALUES, 'shell'),
      command: z.string().optional(),
      timeoutSeconds: z.number().int().min(1).default(600),
      attempts: z.number().int().min(1).default(3),
      failedTestPattern: z.string().optional()
    }),
    obj(strict, { kind: z.literal('approval') }),
    obj(strict, { kind: z.literal('reviewer') }),
    obj(strict, { kind: z.literal('orchestrator') })
  ])
  const roundSide: z.ZodType<RoundSide, unknown> = obj(strict, {
    cast: stageCast.nullable(),
    skill: z.string().nullable(),
    prompt: z.string().nullable()
  })
  const fixSide = obj(strict, {
    cast: stageCast.nullable(),
    skill: z.string().nullable(),
    prompt: z.string().nullable(),
    continueSession: z.boolean().optional()
  })
  const stageRounds: z.ZodType<StageRounds, unknown> = obj(strict, {
    mode: strict
      ? z.enum(['check-then-fix', 'single-agent'])
      : openEnum(['check-then-fix', 'single-agent'], 'check-then-fix'),
    max: z.number().int().min(1).default(3),
    stopOnNoProgress: z.boolean().default(true),
    check: roundSide.optional(),
    fix: fixSide.optional(),
    agent: roundSide.optional()
  })
  const stageSkipCondition: z.ZodType<StageSkipCondition, unknown> = z.discriminatedUnion('kind', [
    obj(strict, { kind: z.literal('diff-lines-lt'), lines: z.number() }),
    obj(strict, { kind: z.literal('changed-files-match'), glob: z.string() }),
    obj(strict, { kind: z.literal('workspace-kind'), value: z.literal('folder') }),
    obj(strict, { kind: z.literal('shell'), command: z.string() })
  ])
  const stageLimits: z.ZodType<StageLimits, unknown> = obj(strict, {
    softMinutes: z.number().int().min(1).default(DEFAULT_STAGE_LIMITS.softMinutes),
    hardMinutes: z.number().int().min(1).default(DEFAULT_STAGE_LIMITS.hardMinutes),
    idleMinutes: z.number().int().min(1).default(DEFAULT_STAGE_LIMITS.idleMinutes),
    noProgressMinutes: z.number().int().min(1).default(DEFAULT_STAGE_LIMITS.noProgressMinutes),
    relaunches: z.number().int().min(0).default(DEFAULT_STAGE_LIMITS.relaunches)
  })
  const {
    stageKind,
    lensSpec,
    ciGateSpec,
    gateCommandSpec,
    taskGraphStageConfig,
    reviewStageConfig
  } = buildStageKindDefinitionSchemas(strict, stageCast)
  const pipelineStage: z.ZodType<PipelineStage, unknown> = obj(strict, {
    id: z.string(),
    name: z.string(),
    skill: z.string().nullable(),
    prompt: z.string().nullable(),
    interactive: z.boolean().default(false),
    cast: stageCast.nullable(),
    continueSession: z.boolean().default(false),
    gate: stageGate,
    rounds: stageRounds.nullable(),
    inputs: z.array(obj(strict, { stageId: z.string(), output: z.string() })).default([]),
    outputs: z.array(obj(strict, { key: z.string(), path: z.string() })).default([]),
    handoffTemplate: z.string().nullable().default(null),
    handoffApproval: z.boolean().default(false),
    skipConditions: z.array(stageSkipCondition).default([]),
    required: z.boolean().default(false),
    limits: stageLimits.default(() => ({ ...DEFAULT_STAGE_LIMITS })),
    kind: stageKind.optional(),
    taskGraph: taskGraphStageConfig.nullable().optional(),
    review: reviewStageConfig.nullable().optional()
  })
  const pipelineDefinition: z.ZodType<PipelineDefinition, unknown> = obj(strict, {
    id: z.string(),
    name: z.string(),
    description: strict ? z.string() : z.string().default(''),
    defaultFor: strict
      ? z.array(z.enum(ISSUE_KINDS))
      : salvagingArray(z.enum(ISSUE_KINDS)).default([]),
    stages: z.array(pipelineStage)
  })
  return {
    castSelector,
    stageCast,
    stageGate,
    roundSide,
    stageRounds,
    stageSkipCondition,
    stageLimits,
    lensSpec,
    ciGateSpec,
    gateCommandSpec,
    taskGraphStageConfig,
    reviewStageConfig,
    pipelineStage,
    pipelineDefinition
  }
}

export const {
  castSelector: castSelectorSchema,
  stageCast: stageCastSchema,
  stageGate: stageGateSchema,
  roundSide: roundSideSchema,
  stageRounds: stageRoundsSchema,
  stageSkipCondition: stageSkipConditionSchema,
  stageLimits: stageLimitsSchema,
  lensSpec: lensSpecSchema,
  ciGateSpec: ciGateSpecSchema,
  gateCommandSpec: gateCommandSpecSchema,
  taskGraphStageConfig: taskGraphStageConfigSchema,
  reviewStageConfig: reviewStageConfigSchema,
  pipelineStage: pipelineStageSchema,
  pipelineDefinition: pipelineDefinitionSchema
} = buildDefinitionSchemas(false)

export const { pipelineDefinition: pipelineDefinitionInputSchema } = buildDefinitionSchemas(true)

export const stageSessionBindingSchema: z.ZodType<StageSessionBinding, unknown> = z.looseObject({
  sessionId: z.string(),
  role: stageSessionRoleSchema,
  memberKey: z.string().nullable(),
  hostId: z.string(),
  surface: openEnum(['chat', 'terminal'], 'chat'),
  agent: z.string(),
  model: z.string().nullable(),
  family: modelFamilySchema.nullable(),
  castReason: z.string(),
  round: z.number().int().nullable(),
  relaunchOf: z.string().nullable(),
  taintedAsAuthor: z.boolean().default(false),
  startedAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.nullable()
})

export const stageRoundRecordSchema: z.ZodType<StageRoundRecord, unknown> = z.looseObject({
  round: z.number().int(),
  startedAt: isoTimestampSchema,
  treeFingerprintByMember: z.record(z.string(), z.string()),
  findingsSignature: z.string().nullable(),
  sessionIds: z.array(z.string())
})

export const stageVerdictSchema: z.ZodType<StageVerdict, unknown> = z.looseObject({
  bySessionId: z.string(),
  relayedBy: z.literal('orchestrator').nullable(),
  memberKey: z.string(),
  round: z.number().int(),
  status: openEnum(['pass', 'fail'], 'fail'),
  summary: z.string(),
  findingKeys: z.array(z.string()),
  headByMember: z.record(z.string(), z.string()),
  at: isoTimestampSchema
})

export const gateRunIntentSchema: z.ZodType<GateRunIntent, unknown> = z.looseObject({
  startedAt: isoTimestampSchema,
  priorStatus: stageStatusSchema,
  tempWorktrees: z.array(z.looseObject({ memberKey: z.string(), path: z.string() })),
  overlay: z.looseObject({ memberKey: z.string(), path: z.string() }).nullable()
})

export const lockedTestSchema: z.ZodType<LockedTest, unknown> = z.looseObject({
  memberKey: z.string(),
  hostId: z.string(),
  command: z.string(),
  testFilePath: z.string(),
  commitOid: z.string(),
  contentsSha256: z.string()
})

export const castOverrideSchema: z.ZodType<CastOverride, unknown> = z.looseObject({
  selector: z.union([castSelectorSchema, z.looseObject({ kind: z.literal('relax') })]),
  decisionId: z.string()
})

const checkWrittenPathSchema = z.looseObject({ path: z.string(), sha256: z.string() })

export const memberGateCheckResultSchema: z.ZodType<MemberGateCheckResult, unknown> = z.looseObject(
  {
    memberKey: z.string(),
    hostId: z.string(),
    status: openEnum(MEMBER_GATE_CHECK_STATUS_VALUES, 'check-error'),
    reason: openEnum(MEMBER_GATE_CHECK_REASON_VALUES, undefined).optional(),
    summary: z.string(),
    outputTail: z.string().nullable(),
    reproTestModifiedByFix: z.boolean().optional(),
    lockedContents: z.looseObject({ utf8: z.string(), sha256: z.string() }).optional(),
    newCheckWrittenPaths: z.array(checkWrittenPathSchema).optional()
  }
)

export const peerGateCheckSpecSchema: z.ZodType<PeerGateCheckSpec, unknown> = z.looseObject({
  check: openEnum(EVIDENCE_GATE_CHECK_VALUES, 'shell'),
  command: z.string().optional(),
  testFilePath: z.string().optional(),
  timeoutSeconds: z.number().int().min(1),
  failedTestPattern: z.string().optional(),
  startingCommit: z.string().optional(),
  branch: z.string().optional(),
  locked: z.looseObject({ contentsUtf8: z.string(), contentsSha256: z.string() }).optional(),
  checkWrittenPaths: z.array(checkWrittenPathSchema)
})

export const peerGateCheckSpecInputSchema: z.ZodType<PeerGateCheckSpec, unknown> = z.strictObject({
  check: z.enum(EVIDENCE_GATE_CHECK_VALUES),
  command: z.string().optional(),
  testFilePath: z.string().optional(),
  timeoutSeconds: z.number().int().min(1),
  failedTestPattern: z.string().optional(),
  startingCommit: z.string().optional(),
  branch: z.string().optional(),
  locked: z.strictObject({ contentsUtf8: z.string(), contentsSha256: z.string() }).optional(),
  checkWrittenPaths: z.array(z.strictObject({ path: z.string(), sha256: z.string() }))
})

export const stageRunStateSchema: z.ZodType<StageRunState, unknown> = z.looseObject({
  stageId: z.string(),
  status: stageStatusSchema,
  round: z.number().int().min(0).default(0),
  attempts: z.number().int().min(0).default(0),
  relaunches: z.number().int().min(0).default(0),
  consecutiveCheckErrors: z.number().int().min(0).default(0),
  extraRounds: z.number().int().min(0).default(0),
  extraAttempts: z.number().int().min(0).default(0),
  extraRelaunches: z.number().int().min(0).default(0),
  castOverrides: z
    .looseObject({
      work: castOverrideSchema.optional(),
      check: castOverrideSchema.optional(),
      fix: castOverrideSchema.optional()
    })
    .default({}),
  allowPromptOnly: z.boolean().default(false),
  startingCommitByMember: z.record(z.string(), z.string()).default({}),
  sessions: z.array(stageSessionBindingSchema).default([]),
  rounds: z.array(stageRoundRecordSchema).default([]),
  verdicts: z.array(stageVerdictSchema).default([]),
  gateResults: z.array(memberGateCheckResultSchema).default([]),
  gateRun: gateRunIntentSchema.nullable().default(null),
  checkWrittenPaths: z.record(z.string(), z.array(checkWrittenPathSchema)).default({}),
  declaredTest: z
    .looseObject({ memberKey: z.string(), command: z.string(), testFilePath: z.string() })
    .nullable()
    .default(null),
  lockedTest: lockedTestSchema.nullable().default(null),
  reproTestModifiedByFix: z.boolean().default(false),
  outputs: z.record(z.string(), z.string()).default({}),
  handoffNote: z.string().nullable().default(null),
  passedBy: stagePassedBySchema.nullable().default(null),
  skippedBy: stageSkippedBySchema.nullable().default(null),
  skipReason: z.string().nullable().default(null),
  openedAt: isoTimestampSchema.nullable().default(null),
  finishedAt: isoTimestampSchema.nullable().default(null),
  taskGraph: taskGraphRunStateSchema.nullable().optional(),
  review: reviewRunStateSchema.nullable().optional()
})

export const pipelineRunSchema: z.ZodType<PipelineRun, unknown> = z.looseObject({
  id: z.string(),
  pipelineId: z.string(),
  definition: pipelineDefinitionSchema,
  status: pipelineRunStatusSchema,
  currentStageId: z.string().nullable(),
  stages: z.record(z.string(), stageRunStateSchema),
  orchestratorUnresponsiveSince: isoTimestampSchema.nullable().default(null),
  rewakeSentAt: isoTimestampSchema.nullable().default(null),
  appliedAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  gateCache: z.record(z.string(), gateCacheEntrySchema).optional()
})

export const stageDecisionMetaSchema: z.ZodType<StageDecisionMeta, unknown> = z.looseObject({
  kind: openEnum(STAGE_DECISION_KIND_VALUES, 'stage-approval'),
  pipelineRunId: z.string(),
  stageId: z.string(),
  round: z.number().int().nullable(),
  sessionId: z.string().nullable(),
  skill: z.string().nullable(),
  degradedFrom: salvagingArray(z.enum(STAGE_DECISION_DEGRADED_REASON_VALUES)).default([]),
  memberKeys: z.array(z.string()).default([])
})

export const authorRecordSchema: z.ZodType<AuthorRecord, unknown> = z.looseObject({
  sessionId: z.string(),
  agent: z.string(),
  model: z.string().nullable(),
  family: modelFamilySchema.nullable(),
  attributed: z.boolean(),
  recordedAt: isoTimestampSchema
})

export const pipelineValidationIssueSchema: z.ZodType<PipelineValidationIssue, unknown> =
  z.looseObject({
    stageId: z.string().optional(),
    tab: openEnum(PIPELINE_VALIDATION_TAB_VALUES, undefined).optional(),
    field: z.string().optional(),
    code: z.string(),
    message: z.string()
  })

export const pipelineLibraryEntrySchema: z.ZodType<PipelineLibraryEntry, unknown> = z.looseObject({
  id: z.string(),
  filePath: z.string(),
  rawYaml: z.string(),
  valid: z.boolean(),
  definition: pipelineDefinitionSchema.nullable(),
  issues: z.array(pipelineValidationIssueSchema),
  updatedAt: isoTimestampSchema
})

export const stageViewSchema: z.ZodType<StageView, unknown> = z.looseObject({
  pipelineId: z.string(),
  pipelineName: z.string(),
  stage: pipelineStageSchema,
  state: stageRunStateSchema,
  previousHandoff: z.string().nullable(),
  resolvedInputs: z.record(z.string(), z.string().nullable())
})

export const peerMemberStateSchema: z.ZodType<PeerMemberState, unknown> = z.looseObject({
  head: z.string(),
  treeFingerprint: z.string(),
  diffLines: z.number().int().nullable()
})
