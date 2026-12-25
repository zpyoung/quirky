import type {
  CandidateSelection,
  CandidateStanding,
  ComparisonReason,
  ObjectiveComparison,
  SelectionPolicy
} from './objective-comparison.js'

/** Candidates are untyped: one case is deliberately unreadable. */
export const OBJECTIVE_COMPARISON_FIXTURES: {
  name: string
  comparison: ObjectiveComparison
  candidates: Record<string, unknown>[]
  standings: Record<string, CandidateStanding>
  /** Only the rows that have a reason. */
  reasons: Record<string, ComparisonReason[]>
}[]

export const CANDIDATE_SELECTION_FIXTURES: {
  name: string
  comparison: ObjectiveComparison
  candidates: Record<string, unknown>[]
  policy: SelectionPolicy
  expected: CandidateSelection
}[]
