import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, type Actor, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { planAnalysis } from './analysis-job'
import {
  ANALYSIS_KIND,
  ANALYSIS_PLAN_DOCUMENT,
  analysisCatalog,
  analysisPlanSchema,
  analysisSettingsSchema,
  analysisStateSchema,
  patternReportSchema,
  putFindings,
  putSnapshot,
  REPORT_DOCUMENT,
  SNAPSHOT_DOCUMENT,
  toStoredFinding,
  type AnalysisPlanDocument,
  type AnalysisSettings,
  type PatternReportDocument,
  type StoredFinding
} from './analysis-record'
import type { SpendUsage } from './authorized-spend'
import { findConfounders } from './confounders'
import { analyzePattern } from './pattern-cohorts'
import { assessPatternSupport } from './pattern-support'
import { catalogEntries, putCatalogEntry } from './record-catalog'
import {
  analysisSnapshotSchema,
  snapshotDigest,
  windowSnapshot,
  withoutSealedRuns,
  type AnalysisSnapshot,
  type ObservationWindow,
  type PatternRef
} from './run-observation'
import { TRACE_PATTERNS } from './trace-observations'

export type AnalysisStart = {
  projectKey: string
  trigger: 'manual' | 'scheduled'
  schedule: { enabled: boolean }
  requestedBy: Actor
  window: ObservationWindow
  patterns: readonly PatternRef[]
  settings: AnalysisSettings
  budget: SpendUsage | null
}

type StartedAnalysis =
  | { ok: true; key: StateKey; isNew: boolean }
  | { ok: false; reasons: DecisionReason[] }

const analysisKey = (projectKey: string, stateId: string): StateKey => ({
  projectKey,
  kind: ANALYSIS_KIND,
  stateId
})

/** What a scheduled job may look at once: a repeat until something is `supported` proves nothing. */
const scopeOf = ({
  window,
  patterns,
  settings
}: Pick<AnalysisPlanDocument, 'window' | 'patterns' | 'settings'>): string =>
  canonicalDigest('analysis-scope', [window, patterns.map(canonicalJson).sort(), settings])

/**
 * Pins the snapshot and settings, so later steps see the same runs. The caller leaves out runs that
 * aren't deliveries, above all the trials this plugin started itself.
 */
export function startAnalysis(
  records: EvaluationRecords,
  start: AnalysisStart,
  observed: AnalysisSnapshot,
  now: number
): StartedAnalysis {
  const { projectKey, trigger, schedule, requestedBy, window, budget } = start
  const patterns = [
    ...new Map(start.patterns.map((entry) => [canonicalJson(entry), entry])).values()
  ]
  const refuse = (code: string, subject: string | null = null): StartedAnalysis => ({
    ok: false,
    reasons: [decisionReason(code, subject)]
  })
  if (observed.observations.some(({ cohort }) => cohort.projectKey !== projectKey)) {
    return refuse('snapshot_of_other_project')
  }
  if (observed.asOf < window.to) {
    return refuse('snapshot_before_window_end')
  }
  const settings = analysisSettingsSchema.parse(start.settings)
  const snapshot = windowSnapshot(withoutSealedRuns(observed), window)
  const digest = snapshotDigest(snapshot)
  const plan = (running: string[], completed: string[]) =>
    planAnalysis({
      trigger,
      schedule,
      window,
      patterns,
      budget,
      now,
      running,
      completed,
      snapshotDigest: digest,
      settingsDigest: canonicalDigest('analysis-settings', settings)
    })
  const planned = plan([], [])
  const { analysisId } = planned
  if (analysisId === null) {
    return refuse(planned.kind === 'skip' ? planned.reason : 'analysis_unplanned')
  }
  const key = analysisKey(projectKey, analysisId)
  const document = analysisPlanSchema.parse({
    version: 1,
    analysisId,
    snapshotDigest: digest,
    window,
    patterns,
    settings
  })
  return records.transaction(() => {
    if (records.state(key) !== null) {
      return { ok: true, key, isNew: false }
    }
    if (planned.kind === 'skip') {
      return refuse(planned.reason, analysisId)
    }
    const scope = scopeOf(document)
    const earlier = catalogEntries(records, projectKey, analysisCatalog).find(
      (entry) => entry.trigger === 'scheduled' && entry.scope === scope
    )
    if (trigger === 'scheduled' && earlier !== undefined) {
      return refuse('window_already_analyzed', earlier.id)
    }
    putSnapshot(records, projectKey, snapshot, now)
    const documentDigest = canonicalDigest(ANALYSIS_PLAN_DOCUMENT, document)
    records.putDocument(projectKey, ANALYSIS_PLAN_DOCUMENT, documentDigest, document, now)
    records.openState(key, {
      documentDigest,
      state: { version: 1, trigger, requestedBy, reports: [] },
      at: now
    })
    const entry = { id: analysisId, trigger, scope, window, startedAt: now, finishedAt: null }
    putCatalogEntry(records, projectKey, analysisCatalog, entry, now)
    return { ok: true, key, isNew: true }
  })
}

type Step = { pattern: PatternRef; contrast: AnalysisSettings['contrasts'][number] }

const TRACE_IDS = new Set(TRACE_PATTERNS.map(({ id }) => id))

/** Only trace signals record how a failure was answered, so only they can compare two answers. */
function stepsOf({
  patterns,
  settings
}: Pick<AnalysisPlanDocument, 'patterns' | 'settings'>): Step[] {
  return patterns.flatMap((pattern) =>
    settings.contrasts
      .filter((contrast) => contrast.kind === 'presence' || TRACE_IDS.has(pattern.id))
      .map((contrast) => ({ pattern, contrast }))
  )
}

/** Pure, so a step that was computed twice stores the same documents. */
function runStep(
  { analysisId, window, settings, patterns }: AnalysisPlanDocument,
  { pattern, contrast }: Step,
  snapshot: AnalysisSnapshot
): { report: PatternReportDocument; findings: StoredFinding[] } {
  const { groupBy, metrics, confounderShareGap } = settings
  const { minimumTasks, minimumCoverage, confidence } = settings
  const patternsExamined = stepsOf({ patterns, settings }).length * metrics.length
  const { basis, groups, ungrouped, excluded } = analyzePattern({
    snapshot,
    pattern,
    window,
    groupBy,
    contrast
  })
  const judged = groups.map((group) => {
    const confounders = findConfounders(group, confounderShareGap)
    const policy = { minimumTasks, minimumCoverage, confidence, patternsExamined }
    return metrics.map((metric) =>
      toStoredFinding(assessPatternSupport(group, confounders, { ...policy, metric }))
    )
  })
  return {
    findings: judged.flat(),
    report: patternReportSchema.parse({
      version: 1,
      analysisId,
      pattern,
      contrast,
      isComplete: basis.isComplete,
      groupsExamined: basis.groupsExamined,
      groups: groups.map(({ exposures, outside, droppedSignals, afterSignal }, index) => ({
        exposures,
        outside,
        droppedSignals,
        afterSignal,
        findings: judged[index].map(({ id, finding }) => ({ id, status: finding.status }))
      })),
      ungrouped,
      excluded
    })
  }
}

/** Runs the steps that are left until the deadline. Each one is saved, so a crash repeats one. */
export function advanceAnalysis(
  records: EvaluationRecords,
  key: StateKey,
  clock: { now(): number; deadline: number }
): 'waiting' | 'finished' {
  const { projectKey } = key
  const stored = records.state(key)
  if (stored === null) {
    throw new Error('analysis_unknown')
  }
  if (!stored.isOpen) {
    return 'finished'
  }
  const plan = analysisPlanSchema.parse(
    records.document(projectKey, ANALYSIS_PLAN_DOCUMENT, stored.documentDigest ?? '')
  )
  const snapshot = analysisSnapshotSchema.parse(
    records.document(projectKey, SNAPSHOT_DOCUMENT, plan.snapshotDigest)
  )
  const steps = stepsOf(plan)
  let done = analysisStateSchema.parse(stored.state).reports.length
  while (done < steps.length && clock.now() < clock.deadline) {
    const { report, findings } = runStep(plan, steps[done], snapshot)
    const now = clock.now()
    done = records.transaction(() => {
      const current = records.state(key)
      if (current === null) {
        throw new Error('analysis_unknown')
      }
      const state = analysisStateSchema.parse(current.state)
      if (state.reports.length !== done) {
        return state.reports.length
      }
      putFindings(records, projectKey, findings, now)
      const digest = canonicalDigest(REPORT_DOCUMENT, report)
      records.putDocument(projectKey, REPORT_DOCUMENT, digest, report, now)
      const reports = [...state.reports, digest]
      const isOpen = reports.length < steps.length
      records.saveState(key, current.revision, { state: { ...state, reports }, isOpen, at: now })
      if (!isOpen) {
        const entry = {
          id: key.stateId,
          trigger: state.trigger,
          scope: scopeOf(plan),
          window: plan.window,
          startedAt: current.createdAt,
          finishedAt: now
        }
        putCatalogEntry(records, projectKey, analysisCatalog, entry, now)
      }
      return reports.length
    })
  }
  return done < steps.length ? 'waiting' : 'finished'
}
