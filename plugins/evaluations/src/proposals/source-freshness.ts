import {
  decisionReason,
  MIXED_COHORT_VALUE,
  type DecisionReason,
  type TaskCohort
} from '../evidence/evidence-records'
import { parentDigestOf, type Proposal, type ProposalSource } from './proposal-record'
import {
  hasCompleteSources,
  toRunBasis,
  usableObservations,
  type AnalysisSnapshot,
  type RunBasis,
  type RunObservation
} from './run-observation'

const PINNED = ['inputRevision', 'model', 'toolVersion', 'harnessRevision', 'measured'] as const

const CHANGE_CODES = {
  inputRevision: 'input_revision_changed',
  model: 'model_changed',
  toolVersion: 'tool_version_changed',
  harnessRevision: 'harness_revision_changed',
  measured: 'measurement_changed'
} as const

/** A mixed cohort spans several values, so any of them is part of it. */
function isInCohort(actual: TaskCohort, cohort: TaskCohort): boolean {
  return (
    actual.projectKey === cohort.projectKey &&
    [MIXED_COHORT_VALUE, actual.taskClass].includes(cohort.taskClass) &&
    [MIXED_COHORT_VALUE, actual.risk].includes(cohort.risk)
  )
}

/** True when the cohort's newer runs moved to a model it hadn't used, and none kept a cited one. */
function isModelReplaced(
  bases: readonly RunBasis[],
  observations: readonly RunObservation[],
  cohort: Proposal['cohort']
): boolean {
  const cited = new Set(bases.map(({ observationId }) => observationId))
  const latest = observations.reduce(
    (time, { observationId, startedAt }) =>
      cited.has(observationId) ? Math.max(time, startedAt) : time,
    0
  )
  const inCohort = observations.filter((entry) => isInCohort(entry.cohort, cohort))
  const modelsWhere = (isIncluded: (startedAt: number) => boolean): Set<string> =>
    new Set(
      inCohort.flatMap(({ startedAt, model }) => (isIncluded(startedAt) ? (model ?? []) : []))
    )
  const earlier = modelsWhere((startedAt) => startedAt <= latest)
  const newer = modelsWhere((startedAt) => startedAt > latest)
  return (
    bases.some(({ model }) => model !== null) &&
    bases.every(({ model }) => model === null || !newer.has(model)) &&
    [...newer].some((model) => !earlier.has(model))
  )
}

function sourceProblems(
  { sourceId, runBases }: ProposalSource,
  { cohort }: Proposal,
  observations: readonly RunObservation[],
  isComplete: boolean
): DecisionReason[] {
  const known = new Map(observations.map((entry) => [entry.observationId, toRunBasis(entry)]))
  const problems = runBases.flatMap((before) => {
    const after = known.get(before.observationId)
    return after === undefined || after.runId !== before.runId
      ? [decisionReason(isComplete ? 'run_removed' : 'run_not_found', before.runId)]
      : PINNED.filter((field) => after[field] !== before[field]).map((field) =>
          decisionReason(CHANGE_CODES[field], before.runId)
        )
  })
  return problems.length === 0 && isModelReplaced(runBases, observations, cohort)
    ? [decisionReason('model_replaced', sourceId)]
    : problems
}

/**
 * Judges every source afresh, so one that a truncated snapshot had hidden can count again.
 * `stale` sources stay visible. Without a current one, the proposal can't be queued.
 */
export function reconcileSources(
  proposal: Proposal,
  snapshot: AnalysisSnapshot
): { proposal: Proposal; reasons: DecisionReason[] } {
  const { usable } = usableObservations(snapshot, { from: 0, to: Infinity })
  const parent = parentDigestOf(proposal)
  const reasons: DecisionReason[] = []
  const sources = proposal.sources.map((source): ProposalSource => {
    const problems = sourceProblems(source, proposal, usable, hasCompleteSources(snapshot))
    reasons.push(...problems)
    const state =
      problems.length > 0
        ? 'stale'
        : source.inputRevision === parent
          ? 'current'
          : 'incompatible-revision'
    return state === source.state ? source : { ...source, state }
  })
  if (!sources.some(({ state }) => state === 'current')) {
    reasons.push(decisionReason('evidence_stale', proposal.id))
  }
  return {
    proposal: sources.every((source, index) => source === proposal.sources[index])
      ? proposal
      : { ...proposal, sources },
    reasons
  }
}
