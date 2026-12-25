import type { CriterionResult, RubricAssessment } from './rubric-assessment'

/** One artifact the assessor was given. Its text stays on the host. */
export type LoopRubricArtifactView = {
  id: string
  kind: CriterionResult['missingEvidence'][number]['kind']
  digest: string | null
  unavailable: string | null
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
  /**
   * The calls it rests on; judgments of the same unchanged work can share them. `costUsd` adds up
   * the known costs and is null when none is known. `unmeasured` counts calls not fully known.
   */
  calls: { count: number; costUsd: number | null; unmeasured: number }
}
