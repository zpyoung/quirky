import type { AdaptiveLoopConfig } from './adaptive-objective'
import { signalName } from './adaptive-signal-name'
import type { CriterionResult, CriterionStatus, RubricAssessment } from './rubric-assessment'
import type { PairwisePreference, PairwiseResult } from './rubric-pairwise'

/** One artifact the assessor was given. Its text stays on the host. */
export type LoopRubricArtifactView = {
  id: string
  kind: CriterionResult['missingEvidence'][number]['kind']
  digest: string | null
  /** Absent for the diff and the test report, and in a judgment stored before this was kept. */
  path?: string
  unavailable: string | null
}

/** The judged version against the best one before it, asked in both orders without names. */
export type LoopVersionComparisonView = {
  /** The iteration that made the version it was compared with; null is where the loop started. */
  incumbent: { n: number; attempt: number } | null
  /** How that version did against the same rubric; a version that fails it can't win. */
  incumbentOutcome: CriterionStatus
  result: PairwiseResult['result']
  reason: PairwiseResult['reason']
  /** Empty when the rubric settled it, so the two were never put side by side. */
  criteria: {
    id: string
    name: string
    role: CriterionResult['role']
    /** `disagreement` when the answer followed the order. */
    preferred: PairwisePreference
    /** The assessor's own words, redacted, by which version it was shown as the first. */
    rationales: { newerFirst: string | null; olderFirst: string | null }
    evidence: string[]
  }[]
}

/** A stored judgment as people see it. A worker only ever gets `loopRubricFeedback`. */
export type LoopRubricJudgmentView = {
  id: string
  signalId: string
  rubricId: string
  rubricRevision: number
  objectiveRevision: number
  at: number
  outcome: RubricAssessment['outcome']
  reasons: string[]
  criteria: (Omit<CriterionResult, 'judgments'> & {
    name: string
    score: number | null
    /** The assessor's own words, redacted. */
    rationale: string | null
    evidence: string[]
  })[]
  artifacts: LoopRubricArtifactView[]
  assessor: { binary: string; model: string | null }
  /** Which version of the host's question was asked; absent when no call was made or it isn't known. */
  promptVersion?: number
  /** Set on an Improve goal's comparison; the members above then judge the newer version. */
  comparison?: LoopVersionComparisonView
  /**
   * The calls it rests on; judgments of the same unchanged work can share them. `costUsd` adds up
   * the known costs and is null when none is known. `unmeasured` counts calls not fully known.
   */
  calls: { count: number; costUsd: number | null; unmeasured: number }
}

const REASON_CODES = [
  'mandatory_failed',
  'mandatory_unknown',
  'constraint_failed',
  'constraint_unknown',
  'scored_below_minimum',
  'scored_minimum_unknown'
] as const
export type RubricReasonCode = (typeof REASON_CODES)[number] | 'other'

/** Why a rubric judged as it did: a code to word, and the criterion or constraint it is about. */
export function rubricReason(
  reason: string,
  { criteria }: Pick<LoopRubricJudgmentView, 'criteria'>,
  adaptive: AdaptiveLoopConfig | undefined
): { code: RubricReasonCode; name: string } {
  const [prefix, ...rest] = reason.split(':')
  const id = rest.join(':')
  const code = REASON_CODES.find((candidate) => candidate === prefix) ?? 'other'
  const constraint = adaptive?.constraints?.find((candidate) => candidate.id === id)
  const name =
    criteria.find((criterion) => criterion.id === id)?.name ??
    (constraint ? signalName(constraint) : id)
  return { code, name }
}

/** The artifacts of a kind a criterion needed and the assessor never got. */
export function missingArtifacts(
  { missingEvidence }: Pick<LoopRubricJudgmentView['criteria'][number], 'missingEvidence'>,
  artifacts: readonly LoopRubricArtifactView[]
): Pick<LoopRubricArtifactView, 'kind' | 'path'>[] {
  return missingEvidence.flatMap(({ kind, artifactId }) => {
    const selected = artifacts.filter(
      (artifact) =>
        artifact.kind === kind && (artifactId === undefined || artifact.id === artifactId)
    )
    return selected.length > 0 ? selected : [{ kind }]
  })
}
