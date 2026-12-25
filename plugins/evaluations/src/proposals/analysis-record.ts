import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { measuredEffectSchema } from '../evidence/evaluation-verdict'
import {
  actorSchema,
  decisionReasonSchema,
  epochMsSchema,
  metricDefinitionSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema
} from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import { confounderSchema } from './confounders'
import type { PatternSupport } from './pattern-support'
import { proposalSourceSchema } from './proposal-record'
import type { RecordCatalog } from './record-catalog'
import {
  GROUP_DIMENSIONS,
  patternRefSchema,
  snapshotDigest,
  withoutSealedRuns,
  type AnalysisSnapshot
} from './run-observation'
import { patternContrastSchema } from './task-units'

export const ANALYSIS_KIND = 'analysis'
export const ANALYSIS_PLAN_DOCUMENT = 'analysis-plan'
export const SNAPSHOT_DOCUMENT = 'analysis-snapshot'
export const REPORT_DOCUMENT = 'pattern-report'
const FINDING_DOCUMENT = 'pattern-finding'
const GROUP_RUNS_DOCUMENT = 'pattern-group-runs'
/** All that an analysis stores, so deleting the runs it read deletes these too. */
export const ANALYSIS_DOCUMENTS = [
  ANALYSIS_PLAN_DOCUMENT,
  SNAPSHOT_DOCUMENT,
  REPORT_DOCUMENT,
  FINDING_DOCUMENT,
  GROUP_RUNS_DOCUMENT
]

const count = z.number().int().nonnegative()
const share = z.number().min(0).max(1)
const triggerSchema = z.enum(['manual', 'scheduled'])
const supportStatusSchema = z.enum(['supported', 'observation'])

export const analysisSettingsSchema = z.strictObject({
  groupBy: z.array(z.enum(GROUP_DIMENSIONS)).max(GROUP_DIMENSIONS.length),
  contrasts: z.array(patternContrastSchema).min(1).max(8),
  metrics: z.array(metricDefinitionSchema).min(1).max(8),
  minimumTasks: z.number().int().positive(),
  minimumCoverage: share,
  confidence: z.number().min(0.8).max(0.999),
  /** Smallest difference between the two sides that is listed as a confounder. */
  confounderShareGap: share
})

export const analysisPlanSchema = z.strictObject({
  version: z.literal(1),
  analysisId: tokenSchema,
  snapshotDigest: sha256Schema,
  window: z.strictObject({ from: epochMsSchema, to: epochMsSchema }),
  patterns: z.array(patternRefSchema).min(1).max(64),
  settings: analysisSettingsSchema
})

export const analysisStateSchema = z.strictObject({
  version: z.literal(1),
  trigger: triggerSchema,
  requestedBy: actorSchema,
  /** One per finished step, in plan order. The next step follows from how many there are. */
  reports: z.array(sha256Schema)
})

const intervalSchema = z.strictObject({
  estimate: z.number().nullable(),
  low: z.number().nullable(),
  high: z.number().nullable(),
  units: count,
  exactUnits: count,
  method: z.literal('student-t')
})
const exposureCountsSchema = z.strictObject({ present: count, absent: count, unknown: count })

/** One pattern under one contrast. Every metric judges the same groups. */
export const patternReportSchema = z.strictObject({
  version: z.literal(1),
  analysisId: tokenSchema,
  pattern: patternRefSchema,
  contrast: patternContrastSchema,
  isComplete: z.boolean(),
  groupsExamined: count,
  groups: z.array(
    z.strictObject({
      exposures: exposureCountsSchema,
      outside: count,
      droppedSignals: z.strictObject({ later_event: count, undated_signal: count }),
      afterSignal: z.strictObject({
        costMicros: intervalSchema,
        timeMs: intervalSchema,
        unmeasured: count
      }),
      findings: z.array(z.strictObject({ id: sha256Schema, status: supportStatusSchema }))
    })
  ),
  ungrouped: z.strictObject({ runs: count, tasks: count }),
  excluded: z.record(tokenSchema, count)
})

/** Its runs are stored once for the group, because each metric judges the same ones. */
const findingSchema = proposalSourceSchema
  .pick({
    pattern: true,
    contrast: true,
    group: true,
    window: true,
    snapshotDigest: true,
    tasks: true,
    outcomes: true,
    coverage: true,
    metricId: true,
    contraryRunIds: true
  })
  .extend({
    status: supportStatusSchema,
    cohort: taskCohortSchema,
    inputRevision: sha256Schema.nullable(),
    effect: measuredEffectSchema.nullable(),
    confounders: z.array(confounderSchema),
    supportingRunIds: z.array(tokenSchema),
    /** Without the evidence, which each of them would repeat in full. */
    reasons: z.array(decisionReasonSchema),
    groupRuns: sha256Schema
  })

const groupRunsSchema = proposalSourceSchema.pick({ runBases: true, evidenceIds: true })

export const analysisCatalog = {
  name: 'analyses',
  entry: z.strictObject({
    id: tokenSchema,
    trigger: triggerSchema,
    /** Digest of its window, patterns and settings. */
    scope: sha256Schema,
    window: analysisPlanSchema.shape.window,
    startedAt: epochMsSchema,
    /** Null while it still runs. */
    finishedAt: epochMsSchema.nullable()
  })
} satisfies RecordCatalog<{ id: string }>

export type AnalysisSettings = z.infer<typeof analysisSettingsSchema>
export type AnalysisPlanDocument = z.infer<typeof analysisPlanSchema>
export type PatternReportDocument = z.infer<typeof patternReportSchema>

export type Finding = z.infer<typeof findingSchema>
export type StoredFinding = {
  id: string
  finding: Finding
  runs: z.infer<typeof groupRunsSchema>
}

export function toStoredFinding(support: PatternSupport): StoredFinding {
  const { runBases, evidenceIds, reasons, ...rest } = support
  const runs = { runBases, evidenceIds }
  const finding = {
    ...rest,
    reasons: reasons.map((reason) => ({ ...reason, evidenceIds: [] })),
    groupRuns: canonicalDigest(GROUP_RUNS_DOCUMENT, runs)
  }
  return { id: canonicalDigest(FINDING_DOCUMENT, finding), finding, runs }
}

export function putFindings(
  records: EvaluationRecords,
  projectKey: string,
  findings: readonly StoredFinding[],
  at: number
): void {
  const groups = new Map(findings.map(({ finding, runs }) => [finding.groupRuns, runs]))
  for (const [digest, runs] of groups) {
    records.putDocument(projectKey, GROUP_RUNS_DOCUMENT, digest, runs, at)
  }
  for (const { id, finding } of findings) {
    records.putDocument(projectKey, FINDING_DOCUMENT, id, finding, at)
  }
}

export function readFinding(
  records: EvaluationRecords,
  projectKey: string,
  findingId: string
): Finding | null {
  const stored = records.document(projectKey, FINDING_DOCUMENT, findingId)
  return stored === null ? null : findingSchema.parse(stored)
}

/** What the analysis itself concluded. A draft names it, and can't state its own evidence. */
export function readSupport(
  records: EvaluationRecords,
  projectKey: string,
  findingId: string
): PatternSupport | null {
  const stored = readFinding(records, projectKey, findingId)
  if (stored === null) {
    return null
  }
  const { groupRuns, ...finding } = stored
  const runs = records.document(projectKey, GROUP_RUNS_DOCUMENT, groupRuns)
  return { ...finding, ...groupRunsSchema.parse(runs) }
}

/** Its digest leaves out the read time, so an equal one may be there with another. */
export function putSnapshot(
  records: EvaluationRecords,
  projectKey: string,
  snapshot: AnalysisSnapshot,
  at: number
): string {
  const digest = snapshotDigest(snapshot)
  if (records.document(projectKey, SNAPSHOT_DOCUMENT, digest) === null) {
    const visible = withoutSealedRuns(snapshot)
    records.putDocument(projectKey, SNAPSHOT_DOCUMENT, digest, visible, at)
  }
  return digest
}
