import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import { isoTimestampSchema, obj } from './pipeline-schema-primitives'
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
import type { StageCast } from './workstream-pipeline-types'

export function buildStageKindDefinitionSchemas(
  strict: boolean,
  stageCast: z.ZodType<StageCast, unknown>
) {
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
  return {
    stageKind,
    lensSpec,
    ciGateSpec,
    gateCommandSpec,
    taskGraphStageConfig,
    reviewStageConfig
  }
}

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
  fixPackets: z.array(fixPacketRecordSchema).default([]),
  launch: z
    .looseObject({
      criteria: z.string(),
      depth: openEnum(['standard', 'deep'] as const, 'standard'),
      memberKey: z.string(),
      memberPath: z.string(),
      extraMembers: z
        .array(
          z.looseObject({
            memberKey: z.string(),
            memberPath: z.string(),
            rangeBase: z.string(),
            rangeHead: z.string()
          })
        )
        .optional()
    })
    .nullish()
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
