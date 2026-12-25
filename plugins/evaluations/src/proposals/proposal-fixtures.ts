import { diffArtifacts } from '../evidence/artifact-changes'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  configurationDigest,
  type CandidateRef,
  type EvaluationMetric
} from '../evidence/evidence-records'
import type { SearchObjective, ShortlistFreeze } from '../evidence/search-objective'
import { findConfounders } from './confounders'
import { gateDraft, type DraftGateInput } from './draft-gate'
import { analyzePattern, type AnalysisInput, type PatternGroup } from './pattern-cohorts'
import { assessPatternSupport, type PatternSupport, type SupportPolicy } from './pattern-support'
import type { DraftInput, Proposal } from './proposal-record'
import type { AnalysisSnapshot, PatternSignal, RunObservation } from './run-observation'

export const digest = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: digest(character) })

export const AS_OF = 10_000
export const WINDOW = { from: 0, to: 5_000 }
export const COHORT = { projectKey: 'project', taskClass: 'concurrency', risk: 'high' }
export const STALE_COMPLETION = { id: 'missed-stale-completion', version: 1 }
export const ANALYST = { kind: 'agent' as const, id: 'analyst' }
export const OWNER = { kind: 'user' as const, id: 'owner' }
export const EVALUATOR = { kind: 'plugin' as const, id: 'evaluator' }

export const PARENT_ARTIFACT: JsonValue = {
  stages: [{ id: 'review', prompt: 'Review the change.', gate: { kind: 'reviewer' } }]
}
export const CANDIDATE_ARTIFACT: JsonValue = {
  stages: [
    {
      id: 'review',
      prompt: 'Review the change. Check what a late completion overwrites.',
      gate: { kind: 'reviewer' }
    }
  ]
}

export const PARENT: CandidateRef = {
  id: 'feature-r1',
  configuration: { definition: revision('feature', 'a'), contextPolicy: null },
  parentDigest: digest('0'),
  capabilities: ['read-files']
}
export const PARENT_DIGEST = configurationDigest(PARENT.configuration)
export const CANDIDATE: CandidateRef = {
  id: 'feature-late-completions',
  configuration: { definition: revision('feature', 'b'), contextPolicy: null },
  parentDigest: PARENT_DIGEST,
  capabilities: ['read-files']
}

export const STORED_CANDIDATE = {
  artifact: CANDIDATE_ARTIFACT,
  definitionDigest: CANDIDATE.configuration.definition.digest,
  capabilities: CANDIDATE.capabilities
}

export const TASK_SUCCESS: EvaluationMetric = {
  id: 'task-success',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.05,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
export const SUPPORT_POLICY: SupportPolicy = {
  minimumTasks: 10,
  minimumCoverage: 0.8,
  confidence: 0.95,
  patternsExamined: 2,
  metric: TASK_SUCCESS
}

export function signal(
  presence: PatternSignal['presence'],
  changes: Partial<PatternSignal> = {}
): PatternSignal {
  const isPresent = presence === 'present'
  return {
    pattern: STALE_COMPLETION,
    presence,
    actionableAt: isPresent ? 1_050 : null,
    costAfterMicros: isPresent ? 400 : null,
    timeAfterMs: isPresent ? 40 : null,
    intervention: null,
    ...changes
  }
}

export function observation(id: string, changes: Partial<RunObservation> = {}): RunObservation {
  return {
    observationId: `observation-${id}`,
    runId: `run-${id}`,
    taskId: `task-${id}`,
    familyId: `family-${id}`,
    attempt: 1,
    cohort: COHORT,
    inputRevision: PARENT.configuration,
    component: 'runtime',
    complexity: 'medium',
    model: 'model-a',
    toolVersion: 'tool-1',
    harnessRevision: 'harness-1',
    startedAt: 1_000,
    endedAt: 1_100,
    outcome: { status: 'succeeded', observedAt: 1_200 },
    signals: [signal('absent')],
    cost: { micros: 1_000, quality: 'reported' },
    durationMs: 100,
    humanMs: 0,
    coverage: 'complete',
    evidence: {
      id: `evidence-${id}`,
      digest: null,
      quality: 'reported',
      partition: 'live',
      nature: 'measured',
      origin: 'independent',
      observedAt: 1_300
    },
    ...changes
  }
}

export function repeated(
  count: number,
  prefix: string,
  changes: (index: number) => Partial<RunObservation> = () => ({})
): RunObservation[] {
  return Array.from({ length: count }, (_, index) =>
    observation(`${prefix}-${index}`, changes(index))
  )
}

export const failed = { status: 'failed', observedAt: 1_200 } as const

/** Twelve failures with the pattern against forty mostly good runs without it. */
export function harmfulRuns(): RunObservation[] {
  return [
    ...repeated(12, 'missed', () => ({ signals: [signal('present')], outcome: failed })),
    ...repeated(40, 'clean', (index) => (index < 2 ? { outcome: failed } : {}))
  ]
}

export function snapshotOf(
  observations: RunObservation[],
  changes: Partial<AnalysisSnapshot> = {}
): AnalysisSnapshot {
  return {
    version: 1,
    asOf: AS_OF,
    observations,
    sources: [{ id: 'runs', coverage: 'complete' }],
    ...changes
  }
}

export function groupsOf(
  observations: RunObservation[],
  changes: Partial<AnalysisInput> = {}
): PatternGroup[] {
  return analyzePattern({
    snapshot: snapshotOf(observations),
    pattern: STALE_COMPLETION,
    window: WINDOW,
    groupBy: ['taskClass', 'risk'],
    ...changes
  }).groups
}

export function supportOf(
  observations: RunObservation[],
  changes: Partial<AnalysisInput> = {},
  policy: Partial<SupportPolicy> = {}
): PatternSupport {
  const [group, ...others] = groupsOf(observations, changes)
  if (group === undefined || others.length > 0) {
    throw new Error('fixture_needs_one_group')
  }
  return assessPatternSupport(group, findConfounders(group, 0.3), { ...SUPPORT_POLICY, ...policy })
}

export function draft(changes: Partial<DraftInput> = {}): DraftInput {
  return {
    version: 1,
    id: 'proposal-1',
    title: 'Check late completions in review',
    hypothesis: {
      statement: 'A reviewer told to look for late completions finds these defects.',
      metricId: 'recall',
      direction: 'maximize',
      minimumEffect: 0.1,
      falsifiers: ['Recall on late-completion cases does not rise.']
    },
    cohort: COHORT,
    parent: PARENT,
    change: {
      kind: 'direct',
      changeKind: 'reviewer',
      candidate: CANDIDATE,
      changes: diffArtifacts(PARENT_ARTIFACT, CANDIDATE_ARTIFACT)
    },
    negativeCases: ['Changes without concurrency.'],
    protectedOutcomes: ['false-alarms'],
    minimumUnits: 20,
    successCriteria: ['Recall rises by 0.1.'],
    rejectionConditions: ['More false alarms.'],
    rollbackTriggers: ['A missed critical defect.'],
    spendLimitMicros: 1_000,
    reviewer: OWNER,
    evidenceIds: [],
    ...changes
  }
}

export function objective(changes: Partial<SearchObjective> = {}): SearchObjective {
  return {
    version: 1,
    id: 'objective-1',
    revision: 1,
    proposalId: 'proposal-1',
    author: ANALYST,
    baseline: PARENT,
    cohort: COHORT,
    dataset: revision('dataset', 'c'),
    developmentDigest: digest('d'),
    scoring: revision('scoring', 'e'),
    environment: digest('f'),
    targetMetricId: 'recall',
    targetValue: null,
    metrics: [{ ...TASK_SUCCESS, id: 'recall', limit: 0.5 }],
    constraints: ['permissions'],
    minimumUnits: 20,
    allowedChanges: [{ kind: 'reviewer', path: '/stages/id=review/prompt' }],
    protectedPaths: ['/stages/*/gate'],
    protectedInputs: { evaluator: digest('1') },
    limits: { costMicros: 1_000, activeMs: 1_000, attempts: 5, deadlineAt: 50_000 },
    stopAfterAttemptsWithoutProgress: 2,
    shortlistLimit: 3,
    ...changes
  }
}

export const objectiveDraft = (changes: Partial<SearchObjective> = {}): DraftInput =>
  draft({ change: { kind: 'objective', objective: objective(changes) } })

export function gate(changes: Partial<DraftGateInput> = {}): ReturnType<typeof gateDraft> {
  return gateDraft({
    draft: draft(),
    proposer: ANALYST,
    origin: 'run-analysis',
    support: supportOf(harmfulRuns()),
    parent: { current: PARENT, artifact: PARENT_ARTIFACT },
    candidate: STORED_CANDIDATE,
    evidence: [],
    protectedPaths: ['/stages/*/gate'],
    now: AS_OF,
    ...changes
  })
}

export function proposalFrom(changes: Partial<DraftGateInput> = {}): Proposal {
  const result = gate(changes)
  if (result.kind !== 'draft') {
    throw new Error(result.reasons.map(({ code }) => code).join())
  }
  return result.proposal
}

export function shortlistOf(proposal: Proposal): ShortlistFreeze {
  return {
    version: 1,
    id: 'shortlist-1',
    searchId: 'search-1',
    objectiveDigest: proposal.links.objectiveDigest ?? '',
    cohort: COHORT,
    candidates: [CANDIDATE],
    frozenAt: AS_OF
  }
}

/** A clear win on validation data, with false alarms no worse. */
export function verdict(
  planDigest: string,
  changes: Partial<EvaluationVerdict> = {},
  recallLow = 0.2
): EvaluationVerdict {
  const measured = (value: number, low: number, high: number) => ({
    value,
    unit: 'share',
    uncertainty: { low, high },
    samples: 30,
    reason: null,
    evidence: []
  })
  const candidate = configurationDigest(CANDIDATE.configuration)
  return {
    version: 1,
    id: `verdict-${canonicalDigest('fixture', planDigest).slice(0, 8)}`,
    experimentId: 'experiment-1',
    planDigest,
    shortlistDigest: null,
    basis: {
      cohort: COHORT,
      dataset: revision('dataset', 'c'),
      partition: 'validation',
      scoring: revision('scoring', 'e'),
      environment: digest('f'),
      providers: digest('2'),
      resourceLimits: digest('3')
    },
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    candidate: {
      configurationDigest: candidate,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {}
    },
    baseline: { configurationDigest: PARENT_DIGEST, constraints: [], measurements: {} },
    effects: {
      recall: { delta: measured(0.4, recallLow, 0.6), relation: 'better', noWorse: true },
      'false-alarms': { delta: measured(0, -0.04, 0.04), relation: 'equal', noWorse: true }
    },
    coverage: { units: 30, plannedPairs: 30, completePairs: 30, omittedPairs: 0 },
    reasons: [],
    evidenceIds: ['report-1'],
    evaluator: EVALUATOR,
    startedAt: AS_OF,
    decidedAt: AS_OF + 1,
    ...changes
  }
}
