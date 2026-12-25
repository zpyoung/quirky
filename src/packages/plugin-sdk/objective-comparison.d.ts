export const OBJECTIVE_COMPARISON_VERSION: 1
export const COMPARISON_CANDIDATE_LIMIT: 200
export const COMPARISON_METRIC_LIMIT: 16

export type MetricDefinition = {
  id: string
  unit: string
  direction: 'maximize' | 'minimize'
  /** Largest difference, in `unit`, that still counts as a tie. */
  tolerance: number
  /** Worst acceptable value: a floor when maximizing, a ceiling when minimizing. */
  limit: number | null
}

export type ObjectiveMeasurement = {
  /** Null means not measured. It is never read as zero. */
  value: number | null
  unit: string
  /** Null means no uncertainty was recorded. A null end is unbounded, so a partial cost is `{ low: cost, high: null }`. */
  uncertainty: { low: number | null; high: number | null } | null
  samples: number | null
  reason: string | null
  evidence: { id: string; digest: string | null }[]
}

export type ComparisonConstraint = {
  id: string
  status: 'passed' | 'failed' | 'unknown'
  reason: string | null
}

/** The rules, fixed before any candidate is scored. */
export type ObjectiveComparison = {
  version: 1
  id: string
  revision: string
  /** What every candidate must match exactly, such as dataset, environment or task class. */
  basis: Record<string, string>
  /** Mandatory constraint IDs. One a candidate doesn't report is unknown. */
  constraints: string[]
  metrics: MetricDefinition[]
  /** Only a difference that holds at both ends of the recorded uncertainty excludes a candidate. */
  uncertainty: 'supported-only'
}

export type ComparisonCandidate = {
  version: 1
  id: string
  parentId: string | null
  /** Why the result can't be used any more, or null. */
  withdrawn: string | null
  basis: Record<string, string | null>
  constraints: ComparisonConstraint[]
  metrics: Record<string, ObjectiveMeasurement>
}

export type CandidateStanding =
  | 'frontier'
  | 'dominated'
  | 'infeasible'
  | 'inconclusive'
  | 'not-comparable'
  | 'withdrawn'
  | 'unreadable'

export type ComparisonReasonCode =
  | 'unsupported_version'
  | 'malformed_candidate'
  | 'duplicate_id'
  | 'withdrawn'
  | 'basis_unknown'
  | 'basis_mismatch'
  | 'constraint_failed'
  | 'constraint_unknown'
  | 'limit_failed'
  | 'limit_unknown'
  | 'metric_unknown'
  | 'metric_unit_mismatch'
  | 'dominated_by'
  | 'tolerance_cycle'

export type ComparisonReason = {
  code: ComparisonReasonCode
  /**
   * The basis key, constraint, metric or other candidate it is about. For `withdrawn`, why it was
   * withdrawn. Null when it is about the whole candidate.
   */
  subject: string | null
}

export type CandidateRow = {
  id: string | null
  standing: CandidateStanding
  /** Comparable, and every mandatory constraint and limit is known to pass, so the user may pick it. */
  selectable: boolean
  reasons: ComparisonReason[]
  /** Also filled on a frontier row whose reason is `tolerance_cycle`. */
  dominatedBy: { id: string; better: string[] }[]
  tiedWith: string[]
  /** Candidates that overlapping uncertainty keeps from being ranked against this one. */
  uncertainAgainst: string[]
}

export type ComparisonReport =
  | { status: 'compared'; reason: null; rows: CandidateRow[] }
  | {
      status: 'unreadable'
      reason: 'unsupported_version' | 'malformed_comparison' | 'malformed_candidates'
      rows: []
    }

export type SelectionPolicy = {
  mode: 'ask' | 'order'
  /** Metric IDs, most important first. Used only when `mode` is `order`. */
  order: string[]
  chosenId: string | null
  incumbentId: string | null
}

export type CandidateSelection =
  | {
      kind: 'selected'
      id: string
      reason: 'user_choice' | 'only_candidate' | 'configured_order' | 'equivalent'
    }
  | {
      kind: 'ask'
      reason: 'choice_not_authorized' | 'choice_no_longer_valid' | 'order_unresolved'
      /** Everything still open, including a candidate that only lacks an unlimited metric. */
      options: string[]
    }
  | { kind: 'none'; reason: string }

export type MeasurementRelation = 'better' | 'worse' | 'equal' | 'uncertain' | 'unknown'

export function compareMeasurements(
  metric: MetricDefinition,
  a: ObjectiveMeasurement | undefined,
  b: ObjectiveMeasurement | undefined
): { relation: MeasurementRelation; noWorse: boolean }

/** Both values are validated, so wire data can be passed as received. Rows keep the input order. */
export function compareCandidates(comparison: unknown, candidates: unknown): ComparisonReport

/** The rules and candidates are validated the same way. An unknown value never settles a choice. */
export function selectCandidate(
  comparison: unknown,
  candidates: unknown,
  policy: SelectionPolicy
): CandidateSelection

/** Null when a basis value is unrecorded: that candidate belongs to no cohort. */
export function comparisonBasisKey(basis: Record<string, string | null>): string | null
