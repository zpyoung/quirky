import { z } from 'zod'
import { ISSUE_KINDS } from '../issues/issue-types'
import type { TuiAgent } from '../tui-agent'
import { isTuiAgent } from '../tui-agent-config'
import { hostUnionArms, openEnum, salvagingArray } from '../zod-salvage'
import {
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
import type {
  CheckpointRecord,
  CiGateSpec,
  CiProvider,
  Finding,
  FixPacketRecord,
  GateCacheEntry,
  GateCommandSpec,
  GateRecord,
  LedgerEntry,
  LensReport,
  LensRoundRecord,
  LensSpec,
  ReviewRunState,
  ReviewStageConfig,
  Ruling,
  Severity,
  StageKind,
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskRunRecord,
  TaskSpec
} from './pipeline-stage-kinds-types'
import type {
  AuthorRecord,
  CastOverride,
  CastSelector,
  GateRunIntent,
  LockedTest,
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PeerMemberState,
  PipelineActivityKind,
  PipelineDefinition,
  PipelineLiaisonSignalKind,
  PipelineLibraryEntry,
  PipelineRun,
  PipelineSignalKind,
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
}

export const PIPELINE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/

export const DEFAULT_STAGE_LIMITS: StageLimits = {
  softMinutes: 30,
  hardMinutes: 60,
  idleMinutes: 10,
  noProgressMinutes: 20,
  relaunches: 2
}

export const MODEL_FAMILY_VALUES = [
  'claude',
  'openai',
  'gemini',
  'grok',
  'deepseek',
  'qwen',
  'mistral',
  'kimi',
  'unknown'
] as const

export const CAST_RULE_VALUES = ['different-family', 'cheap-tier', 'strong-tier', 'any'] as const
export const EVIDENCE_GATE_CHECK_VALUES = [
  'test-fails-now',
  'fails-at-base-passes-now',
  'tests-pass',
  'draft-pr-open',
  'shell'
] as const
export const PIPELINE_RUN_STATUS_VALUES = ['running', 'completed', 'stopped'] as const
export const STAGE_STATUS_VALUES = [
  'waiting',
  'open',
  'in-round',
  'checking-gate',
  'waiting-on-you',
  'passed',
  'skipped'
] as const
export const STAGE_SESSION_ROLE_VALUES = ['work', 'check', 'fix'] as const
export const STAGE_PASSED_BY_VALUES = ['gate', 'approved', 'accepted'] as const
export const STAGE_SKIPPED_BY_VALUES = ['condition', 'liaison', 'user'] as const
export const STAGE_DECISION_KIND_VALUES = [
  'stage-approval',
  'handoff-approval',
  'round-cap',
  'attempts-exhausted',
  'check-errors',
  'relaunches-exhausted',
  'stage-skip',
  'cast-fallback',
  'missing-skill',
  'stuck-hard-limit',
  'unanswered-question',
  'graph-approval',
  'stage-stalled'
] as const
export const STAGE_DECISION_DEGRADED_REASON_VALUES = [
  'folder',
  'remote-host-unsupported',
  'remote-check'
] as const
export const MEMBER_GATE_CHECK_STATUS_VALUES = [
  'passed',
  'failed',
  'check-error',
  'commit-first',
  'member-busy',
  'not-applicable'
] as const
export const MEMBER_GATE_CHECK_REASON_VALUES = [
  'member-changed',
  'interrupted-by-restart',
  'peer-unreachable',
  'test-too-large',
  'locked-test-corrupt',
  'folder-workspace',
  'remote-host-unsupported'
] as const
export const PIPELINE_VALIDATION_TAB_VALUES = [
  'instructions',
  'gate',
  'rounds',
  'io',
  'handoff',
  'skip',
  'limits',
  'meta',
  'tasks',
  'checkpoints',
  'lenses',
  'exit'
] as const
export const PIPELINE_STARTER_VALUES = ['feature', 'bug-fix', 'blank'] as const

export const PIPELINE_ACTIVITY_KIND_VALUES = hostUnionArms<PipelineActivityKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'stage-opened': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-gate-failed': true,
  'stage-verdict-refused': true,
  'stage-stuck': true,
  'pipeline-completed': true,
  'stage-task-merged': true,
  'stage-task-stopped': true,
  'stage-checkpoint-closed': true,
  'stage-review-round-closed': true
})

export const PIPELINE_LIAISON_SIGNAL_KIND_VALUES = hostUnionArms<PipelineLiaisonSignalKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-orchestrator-unresponsive': true
})

export const PIPELINE_SIGNAL_KIND_VALUES = hostUnionArms<PipelineSignalKind>({
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-opened': true,
  'stage-skipped': true,
  'stage-passed': true,
  'stage-session-launched': true,
  'stage-session-launch-failed': true,
  'stage-round-finished': true,
  'stage-rounds-ended': true,
  'stage-gate-passed': true,
  'stage-gate-failed': true,
  'stage-decision-settled': true,
  'stage-decision-reopened': true,
  'stage-session-idle': true,
  'stage-session-no-progress': true,
  'stage-session-over-budget': true,
  'stage-session-ended-early': true,
  'stage-question-unanswered': true,
  'stage-orchestrator-unresponsive': true,
  'stage-rewake': true,
  'stage-graph-accepted': true,
  'stage-graph-rejected': true,
  'stage-task-returned': true,
  'stage-task-stopped': true,
  'stage-task-superseded': true,
  'stage-merge-gate': true,
  'stage-checkpoint-opened': true,
  'stage-checkpoint-closed': true,
  'stage-lens-reported': true,
  'stage-lens-blocked': true,
  'stage-round-ready-for-rulings': true,
  'stage-finding-recurring': true,
  'stage-fix-packet-merged': true,
  'stage-slot-wait': true,
  'stage-main-tree-paused': true
})

const isoTimestampSchema = z.string()
const modelFamilySchema = openEnum(MODEL_FAMILY_VALUES, 'unknown')
const stageSessionRoleSchema = openEnum(STAGE_SESSION_ROLE_VALUES, 'work')
const pipelineRunStatusSchema = openEnum(PIPELINE_RUN_STATUS_VALUES, 'running')
const stageStatusSchema = openEnum(STAGE_STATUS_VALUES, 'open')
const stagePassedBySchema = openEnum(STAGE_PASSED_BY_VALUES, 'gate')
const stageSkippedBySchema = openEnum(STAGE_SKIPPED_BY_VALUES, 'user')

// Persisted records accept any non-empty agent id so older builds never quarantine newer agents.
const persistedTuiAgentSchema = z.custom<TuiAgent>(
  (value): value is TuiAgent => typeof value === 'string' && value.length > 0,
  { message: 'invalid agent id' }
)
const strictTuiAgentSchema = z.custom<TuiAgent>((value) => isTuiAgent(value), {
  message: 'Unknown agent'
})

function obj<T extends z.ZodRawShape>(strict: boolean, shape: T) {
  return strict ? z.strictObject(shape) : z.looseObject(shape)
}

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
  const severity: z.ZodType<Severity, unknown> = strict
    ? z.enum(SEVERITY_VALUES)
    : openEnum(SEVERITY_VALUES, 'LOW')
  const stageKind: z.ZodType<StageKind, unknown> = strict
    ? z.enum(STAGE_KIND_VALUES)
    : openEnum(STAGE_KIND_VALUES, 'standard')
  const ciProvider: z.ZodType<CiProvider, unknown> = strict
    ? z.enum(CI_PROVIDER_VALUES)
    : openEnum(CI_PROVIDER_VALUES, 'github')
  const lensSpec: z.ZodType<LensSpec, unknown> = obj(strict, {
    id: z.string(),
    name: z.string(),
    skill: z.string().nullable().default(null),
    prompt: z.string().nullable().default(null),
    cast: stageCast.nullable().default(null),
    idPrefix: z.string()
  })
  const ciGateSpec: z.ZodType<CiGateSpec, unknown> = obj(strict, {
    provider: ciProvider,
    workflow: z.string(),
    inputs: z.record(z.string(), z.string()).default({})
  })
  const gateCommandSpec: z.ZodType<GateCommandSpec, unknown> = obj(strict, {
    command: z.string().nullable().default(null),
    ci: ciGateSpec.nullable().default(null),
    timeoutSeconds: z.number().default(600)
  })
  const checkpointsConfig: z.ZodType<TaskGraphStageConfig['checkpoints'], unknown> = obj(strict, {
    enabled: z.boolean().default(true),
    maxOpen: z.number().default(2),
    lenses: z.array(lensSpec).default([])
  })
  const fixersConfig: z.ZodType<ReviewStageConfig['fixers'], unknown> = obj(strict, {
    cast: stageCast.nullable().default(null),
    width: z.number().default(4)
  })
  const taskGraphStageConfig: z.ZodType<TaskGraphStageConfig, unknown> = obj(strict, {
    width: z.number().default(4),
    requireGraphApproval: z.boolean().default(false),
    implementerCast: stageCast.nullable().default(null),
    gate: obj(strict, {
      build: z.string().nullable().default(null),
      targetedTest: z.string().nullable().default(null),
      testGlob: z.string().nullable().default(null),
      fullSuite: gateCommandSpec,
      mergeGateCi: ciGateSpec.nullable().default(null),
      timeoutSeconds: z.number().default(600)
    }),
    checkpoints: checkpointsConfig.default(() => ({ enabled: true, maxOpen: 2, lenses: [] }))
  })
  const reviewStageConfig: z.ZodType<ReviewStageConfig, unknown> = obj(strict, {
    lenses: z.array(lensSpec),
    threshold: severity.default('LOW'),
    roundCap: z.number().default(5),
    closureRounds: z.boolean().default(true),
    entryGate: gateCommandSpec,
    fixers: fixersConfig.default(() => ({ cast: null, width: 4 }))
  })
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

const taskStatusSchema = openEnum(TASK_STATUS_VALUES, 'stopped')
const gateViaSchema = openEnum(GATE_VIA_VALUES, 'local')
// an unknown severity from a newer build counts as blocking rather than passing a gate silently
const runSeveritySchema = openEnum(SEVERITY_VALUES, 'HIGH')

export const gateCacheEntrySchema: z.ZodType<GateCacheEntry, unknown> = z.looseObject({
  status: openEnum(GATE_CACHE_STATUS_VALUES, 'failed'),
  exitCode: z.number().int().nullable().default(null),
  ranAt: isoTimestampSchema,
  via: gateViaSchema,
  ciRunUrl: z.string().nullable().default(null),
  outputTail: z.string().nullable().default(null)
})

export const taskSpecSchema: z.ZodType<TaskSpec, unknown> = z.looseObject({
  id: z.string(),
  title: z.string(),
  contract: z.string(),
  acceptance: z.array(z.string()).default([]),
  scopeFiles: z.array(z.string()).default([]),
  memberKey: z.string(),
  dependsOn: z.array(z.string()).default([]),
  orderAfter: z.array(z.string()).default([])
})

export const taskRunRecordSchema: z.ZodType<TaskRunRecord, unknown> = z.looseObject({
  status: taskStatusSchema,
  attempt: z.number().int().min(0).default(0),
  base: z.string().nullable().default(null),
  headAtDispatch: z.string().nullable().default(null),
  worktreePath: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  sessionId: z.string().nullable().default(null),
  treeHash: z.string().nullable().default(null),
  commit: z.string().nullable().default(null),
  mergeCommit: z.string().nullable().default(null),
  heldBy: z.array(z.string()).default([]),
  stopReason: z.string().nullable().default(null),
  reworkRulings: z
    .array(
      z.looseObject({
        checkpointId: z.string(),
        ruling: openEnum(REWORK_RULING_VALUES, 'supersede'),
        reason: z.string(),
        by: openEnum(REWORK_RULING_BY_VALUES, 'orchestrator')
      })
    )
    .default([]),
  waitingForSlotSince: isoTimestampSchema.nullable().default(null),
  degraded: z.enum(TASK_DEGRADED_VALUES).nullable().catch(null)
})

export const gateRecordSchema: z.ZodType<GateRecord, unknown> = z.looseObject({
  id: z.string(),
  kind: openEnum(GATE_RECORD_KIND_VALUES, 'merge'),
  memberKey: z.string(),
  base: z.string(),
  head: z.string(),
  commands: z.array(z.string()).default([]),
  result: openEnum(GATE_RECORD_RESULT_VALUES, 'check-error'),
  via: gateViaSchema,
  ciRunUrl: z.string().nullable().default(null),
  failedCommand: z.string().nullable().default(null),
  outputTail: z.string().nullable().default(null),
  at: isoTimestampSchema
})

export const findingSchema: z.ZodType<Finding, unknown> = z.looseObject({
  id: z.string(),
  lensId: z.string(),
  title: z.string(),
  detail: z.string().default(''),
  severity: runSeveritySchema,
  confidence: openEnum(FINDING_CONFIDENCE_VALUES, 'LOW'),
  category: z.string().default(''),
  location: z.string().nullable().default(null),
  evidence: z.array(z.string()).default([])
})

export const lensReportSchema: z.ZodType<LensReport, unknown> = z.looseObject({
  lensId: z.string(),
  sessionId: z.string(),
  status: openEnum(LENS_REPORT_STATUS_VALUES, 'not-reviewable'),
  findings: z.array(findingSchema).default([]),
  suppressedCount: z.number().int().min(0).default(0),
  contestedCount: z.number().int().min(0).default(0),
  advisoryCount: z.number().int().min(0).default(0)
})

export const rulingSchema: z.ZodType<Ruling, unknown> = z.looseObject({
  findingId: z.string(),
  decision: openEnum(RULING_DECISION_VALUES, 'accept'),
  effectiveSeverity: runSeveritySchema.nullable().default(null),
  reason: z.string(),
  by: z.string(),
  at: isoTimestampSchema
})

export const ledgerEntrySchema: z.ZodType<LedgerEntry, unknown> = z.looseObject({
  finding: findingSchema,
  ruling: rulingSchema.nullable().default(null),
  stageId: z.string(),
  origin: openEnum(LEDGER_ORIGIN_VALUES, 'review'),
  firstRound: z.number().int().min(0),
  lastSeenRound: z.number().int().min(0),
  seenInRounds: z.array(z.number().int().min(0)).default([]),
  vetoedAt: isoTimestampSchema.nullable().default(null)
})

const fixPacketRecordSchema: z.ZodType<FixPacketRecord, unknown> = z.looseObject({
  id: z.string(),
  findingIds: z.array(z.string()).default([]),
  scopeFiles: z.array(z.string()).default([]),
  acceptance: z.array(z.string()).default([]),
  brief: z.string().default(''),
  memberKey: z.string(),
  record: taskRunRecordSchema
})

export const lensRoundRecordSchema: z.ZodType<LensRoundRecord, unknown> = z.looseObject({
  round: z.number().int().min(0),
  mode: openEnum(LENS_ROUND_MODE_VALUES, 'full'),
  rangeBase: z.string(),
  rangeHead: z.string(),
  lenses: z
    .record(
      z.string(),
      z.looseObject({
        sessionId: z.string().nullable().default(null),
        status: openEnum(LENS_ROUND_LENS_STATUS_VALUES, 'blocked'),
        relaunches: z.number().int().min(0).default(0),
        report: lensReportSchema.nullable().default(null)
      })
    )
    .default({}),
  rulingsComplete: z.boolean().default(false),
  fixPackets: z.array(fixPacketRecordSchema).default([])
})

export const checkpointRecordSchema: z.ZodType<CheckpointRecord, unknown> = z.looseObject({
  id: z.string(),
  base: z.string(),
  head: z.string(),
  covers: z.array(z.string()).default([]),
  holds: z.array(z.string()).default([]),
  status: openEnum(CHECKPOINT_STATUS_VALUES, 'blocked'),
  round: lensRoundRecordSchema.nullable().default(null)
})

const stringRecordSchema = z.record(z.string(), z.string()).default({})

export const taskGraphRunStateSchema: z.ZodType<TaskGraphRunState, unknown> = z.looseObject({
  tasks: z.array(taskSpecSchema).default([]),
  revision: z.number().int().min(0).default(0),
  amendments: z
    .array(z.looseObject({ at: isoTimestampSchema, by: z.string(), summary: z.string() }))
    .default([]),
  records: z.record(z.string(), taskRunRecordSchema).default({}),
  greenByMember: stringRecordSchema,
  integrationHeadByMember: stringRecordSchema,
  gates: z.array(gateRecordSchema).default([]),
  checkpoints: z.array(checkpointRecordSchema).default([]),
  approval: openEnum(TASK_GRAPH_APPROVAL_VALUES, 'pending'),
  mainTreePaused: z.boolean().default(false)
})

export const reviewRunStateSchema: z.ZodType<ReviewRunState, unknown> = z.looseObject({
  entryGate: gateRecordSchema.nullable().default(null),
  rounds: z.array(lensRoundRecordSchema).default([]),
  gates: z.array(gateRecordSchema).default([]),
  greenByMember: stringRecordSchema,
  integrationHeadByMember: stringRecordSchema,
  stageStartByMember: stringRecordSchema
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
