import {
  compareCandidates,
  compareMeasurements,
  comparisonBasisKey,
  COMPARISON_CANDIDATE_LIMIT,
  selectCandidate,
  type CandidateSelection,
  type ComparisonCandidate,
  type ComparisonConstraint,
  type ComparisonReport,
  type MetricDefinition,
  type ObjectiveComparison
} from '../../packages/plugin-sdk/objective-comparison'
import { limitBounds, median, withinBounds } from './adaptive-evidence-groups'
import {
  comparedMetrics,
  DEFAULT_CONFIRM_READINGS,
  OBJECTIVE_METRIC_ID,
  type AdaptiveLoopConfig,
  type ObjectiveRevision,
  type TradeoffMetric
} from './adaptive-objective'
import type { UnmetItem } from './adaptive-observation'
import type {
  CheckpointMeasures,
  LoopComparedMeasure,
  LoopResultComparison,
  LoopResultQuestion
} from './loop-checkpoint'

export type ResultCheckpoint = {
  seq: number
  parentSeq: number | null
  objectiveRevision: number
  /** The same text for the same files; null when they couldn't be identified. */
  contents: string | null
  measures: CheckpointMeasures | null
  unmet: readonly UnmetItem[]
  withdrawnReason: string | null
  files: 'kept' | 'released' | 'missing' | 'incomplete'
}

export type ResultRules = {
  comparison: ObjectiveComparison
  metrics: TradeoffMetric[]
  /** Metrics without which a result is not measured at all. */
  mandatory: TradeoffMetric[]
  constraints: string[]
  order: string[]
  /** The first objective revision whose readings still count. */
  since: number
}

// the SDK's rounding allowance grows with the values, and must stay smaller than this share of a change
const SMALLEST_CHANGE_SLACK = 1e-4
const CANDIDATE_ID = 'checkpoint:'
// only whether a reading is in the metric's own unit matters, and a unit is free text the SDK refuses
const RULE_UNIT = 'unit:same'
const OTHER_UNIT = 'unit:other'
const UNRECORDED_ENVIRONMENT = 'unrecorded'

const WITHDRAWN_FILES = {
  kept: null,
  released: 'files_released',
  missing: 'files_missing',
  incomplete: 'files_incomplete'
} as const

const HOST_CHECKS = ['workspace', 'protected-paths', 'attempt', 'measured'] as const

const candidateId = (seq: number): string => `${CANDIDATE_ID}${seq}`

const readingsNeeded = ({ confirmReadings = DEFAULT_CONFIRM_READINGS }: TradeoffMetric): number =>
  confirmReadings

/** What results are compared by; null when there is no metric to compare them on. */
export function resultRules(
  adaptive: AdaptiveLoopConfig,
  objective: ObjectiveRevision,
  environment: string | null,
  metrics: TradeoffMetric[] = comparedMetrics(adaptive.objective)
): ResultRules | null {
  const { objective: goal } = adaptive
  if (metrics.length === 0) {
    return null
  }
  const constraints = (adaptive.constraints ?? []).map(({ id }) => id)
  const since = Math.max(...metrics.map(({ id }) => objective.since[id] ?? objective.revision))
  return {
    metrics,
    // a trade-off nobody measured leaves a question, but a signal nobody measured proves nothing
    mandatory: goal.kind === 'complete' ? metrics : metrics.slice(0, 1),
    constraints,
    order: goal.kind === 'improve' ? (goal.tradeoffs?.order ?? []) : [],
    since,
    comparison: {
      version: 1,
      id: 'loop-results',
      revision: `r${objective.revision}`,
      basis: { objective: `r${since}`, environment: environment ?? UNRECORDED_ENVIRONMENT },
      constraints: [
        ...constraints.map((id) => `check:${id}`),
        ...HOST_CHECKS.map((name) => `host:${name}`)
      ],
      metrics: metrics.map(({ id, direction, minimumChange, limit }): MetricDefinition => ({
        id,
        unit: RULE_UNIT,
        direction: direction === 'increase' ? 'maximize' : 'minimize',
        // a change of exactly the smallest one counts, as it does for the loop itself
        tolerance: minimumChange * (1 - SMALLEST_CHANGE_SLACK),
        limit: limit ?? null
      })),
      uncertainty: 'supported-only'
    }
  }
}

/** What must be known about any result, whatever its goal. */
function hostChecks(
  { mandatory }: ResultRules,
  measures: CheckpointMeasures | null
): ComparisonConstraint[] {
  const doubts = new Set(measures?.doubts)
  const isMeasured = mandatory.every(
    (metric) => (measures?.metrics[metric.id]?.readings.length ?? 0) >= readingsNeeded(metric)
  )
  const known = (isKnown: boolean) => (measures && isKnown ? 'passed' : 'unknown')
  const statuses: Record<(typeof HOST_CHECKS)[number], ComparisonConstraint['status']> = {
    workspace: known(!doubts.has('workspace-unknown')),
    'protected-paths': doubts.has('protected-paths') ? 'failed' : known(true),
    attempt: known(!doubts.has('attempt-unfinished')),
    measured: known(isMeasured)
  }
  return HOST_CHECKS.map((name) => ({
    id: `host:${name}`,
    status: statuses[name],
    reason: null
  }))
}

function comparedMeasure(
  metric: TradeoffMetric,
  measures: CheckpointMeasures | null
): LoopComparedMeasure {
  const taken = measures?.metrics[metric.id]
  const readings = taken?.readings ?? []
  const needed = readingsNeeded(metric)
  const bounds = limitBounds(metric)
  const allMissLimit =
    bounds !== undefined && readings.every((reading) => !withinBounds(reading, bounds))
  const isBounded = readings.length > 0 && (readings.length >= needed || allMissLimit)
  return {
    value: readings.length > 0 ? median(readings) : null,
    low: isBounded ? Math.min(...readings) : null,
    high: isBounded ? Math.max(...readings) : null,
    readings: readings.length,
    needed,
    reason: taken?.reason ?? null
  }
}

function constraintStatus(
  id: string,
  row: ResultCheckpoint,
  objective: ObjectiveRevision
): ComparisonConstraint['status'] {
  if ((objective.since[id] ?? objective.revision) > row.objectiveRevision) {
    return 'unknown'
  }
  const unmet = row.unmet.find((item) => item.kind === 'constraint' && item.id === id)
  return !unmet ? 'passed' : unmet.status === 'failed' ? 'failed' : 'unknown'
}

/** One checkpoint as the SDK compares it. */
export function checkpointCandidate(
  rules: ResultRules,
  row: ResultCheckpoint,
  objective: ObjectiveRevision
): ComparisonCandidate {
  const { measures } = row
  return {
    version: 1,
    id: candidateId(row.seq),
    parentId: row.parentSeq === null ? null : candidateId(row.parentSeq),
    withdrawn: row.withdrawnReason === null ? WITHDRAWN_FILES[row.files] : 'result_withdrawn',
    basis: {
      objective: `r${row.objectiveRevision >= rules.since ? rules.since : row.objectiveRevision}`,
      environment: measures?.environment ?? null
    },
    constraints: [
      ...rules.constraints.map((id) => ({
        id: `check:${id}`,
        status: constraintStatus(id, row, objective),
        reason: null
      })),
      ...hostChecks(rules, measures)
    ],
    metrics: Object.fromEntries(
      rules.metrics.map((metric) => {
        const { value, low, high, readings } = comparedMeasure(metric, measures)
        const unit = measures?.metrics[metric.id]?.unit ?? metric.unit
        return [
          metric.id,
          {
            value,
            unit: unit === metric.unit ? RULE_UNIT : OTHER_UNIT,
            uncertainty: value === null ? null : { low, high },
            samples: readings,
            reason: value === null ? 'not_measured' : null,
            // the SDK reads at most 16 entries, and the checkpoint already names its evidence
            evidence: []
          }
        ]
      })
    )
  }
}

/** Compares candidates by their contents alone, so they may come from separate workers. */
export function compareResults(
  rules: ResultRules,
  candidates: readonly ComparisonCandidate[],
  picks: { chosenId: string | null; incumbentId: string | null }
): { report: ComparisonReport; selection: CandidateSelection } {
  const { comparison, order } = rules
  return {
    report: compareCandidates(comparison, candidates),
    selection: selectCandidate(comparison, candidates, {
      mode: order.length > 0 ? 'order' : 'ask',
      order,
      ...picks
    })
  }
}

/** Rows of the same files, each group oldest first. */
function groupsOfSameFiles(rows: readonly ResultCheckpoint[]): ResultCheckpoint[][] {
  let groups: ResultCheckpoint[][] = []
  for (const row of rows) {
    const isSame = (other: ResultCheckpoint): boolean =>
      (row.contents !== null && other.contents === row.contents) ||
      other.seq === row.measures?.sameFilesAs
    const same = groups.filter((group) => group.some(isSame))
    groups = [
      ...groups.filter((group) => !same.includes(group)),
      [...same.flat(), row].sort((a, b) => a.seq - b.seq)
    ]
  }
  return groups
}

/** The newest measurement counts, even a worse or failed one; an iteration nobody checked doesn't. */
function representativeOf(group: readonly ResultCheckpoint[]): ResultCheckpoint | undefined {
  return (
    group.findLast(
      ({ measures, unmet }) =>
        measures?.metrics[OBJECTIVE_METRIC_ID] !== undefined ||
        unmet.some(({ kind, status }) => kind === 'constraint' && status === 'failed')
    ) ?? group.at(-1)
  )
}

/** As many as the SDK compares: the results that can still be restored first, then the newest. */
function withinCandidateLimit(rows: readonly ResultCheckpoint[]): ResultCheckpoint[] {
  const newestFirst = [...rows].sort((a, b) => b.seq - a.seq)
  return [
    ...newestFirst.filter(({ files }) => files === 'kept'),
    ...newestFirst.filter(({ files }) => files !== 'kept')
  ]
    .slice(0, COMPARISON_CANDIDATE_LIMIT)
    .sort((a, b) => a.seq - b.seq)
}

/** Whether a choice of `chosen` still stands for a `newer` measurement of the same files. */
function isNoWorse(
  rules: ResultRules,
  chosen: ComparisonCandidate,
  newer: ComparisonCandidate
): boolean {
  return (
    chosen.withdrawn === null &&
    comparisonBasisKey(chosen.basis) === comparisonBasisKey(rules.comparison.basis) &&
    rules.comparison.metrics.every((metric) => {
      const before = chosen.metrics[metric.id]
      if (!before || before.value === null) {
        return true
      }
      const { relation } = compareMeasurements(metric, newer.metrics[metric.id], before)
      return relation !== 'worse' && relation !== 'unknown'
    })
  )
}

/** Compares the results of one loop, given all its whole-loop checkpoints, oldest first. */
export function compareLoopResults(input: {
  adaptive: AdaptiveLoopConfig
  objective: ObjectiveRevision
  rows: readonly ResultCheckpoint[]
  choice: { checkpoint: number; at: number } | null
  /** The checkpoint the loop itself ranks best, so equal results raise no question. */
  best: number | null
  /** Ranks a result whose files are gone too; `files` then only says which ones to keep first. */
  ranksLostFiles?: boolean
}): LoopResultComparison | null {
  const { adaptive, objective, rows, choice, best, ranksLostFiles = false } = input
  const environment =
    rows.findLast(({ measures }) => measures?.environment)?.measures?.environment ?? null
  const rules = resultRules(adaptive, objective, environment)
  if (!rules) {
    return null
  }
  const groups = groupsOfSameFiles(rows)
  const latest = new Map<number, ResultCheckpoint>()
  for (const group of groups) {
    const representative = representativeOf(group)
    if (representative) {
      group.forEach(({ seq }) => latest.set(seq, representative))
    }
  }
  const latestSeq = (seq: number | undefined | null): number | null =>
    (seq && latest.get(seq)?.seq) || null
  const candidateOf = (row: ResultCheckpoint): ComparisonCandidate => {
    const parentSeq = latestSeq(row.parentSeq)
    return checkpointCandidate(
      rules,
      {
        ...row,
        parentSeq: parentSeq === row.seq ? null : parentSeq,
        files: ranksLostFiles ? 'kept' : row.files
      },
      objective
    )
  }
  const compared = withinCandidateLimit([...new Set(latest.values())])
  const candidates = compared.map(candidateOf)

  const chosenRow = rows.find(({ seq }) => seq === choice?.checkpoint)
  const newest = chosenRow && latest.get(chosenRow.seq)
  const chosen =
    choice &&
    (newest &&
    (newest === chosenRow || isNoWorse(rules, candidateOf(chosenRow), candidateOf(newest)))
      ? newest.seq
      : choice.checkpoint)
  const incumbent = latestSeq(best)
  const { report, selection } = compareResults(rules, candidates, {
    chosenId: chosen === null ? null : candidateId(chosen),
    incumbentId: incumbent === null ? null : candidateId(incumbent)
  })
  const seqs = new Map(compared.map(({ seq }) => [candidateId(seq), seq]))
  const toSeqs = (ids: readonly string[]): number[] => ids.flatMap((id) => seqs.get(id) ?? [])
  const basis = comparisonBasisKey(rules.comparison.basis)
  return {
    metrics: rules.metrics.map(({ id, label, unit, direction, minimumChange, limit }) => ({
      id,
      label: label ?? null,
      unit,
      direction,
      minimumChange,
      limit: limit ?? null
    })),
    order: rules.order.length > 0 ? rules.order : null,
    baseline: latestSeq(
      rows.find((row) => comparisonBasisKey(candidateOf(row).basis) === basis)?.seq
    ),
    current: latestSeq(rows.at(-1)?.seq),
    results: report.rows.flatMap((result, index) => {
      const row = compared[index]
      return row
        ? [
            {
              checkpoint: row.seq,
              replaces: rows.flatMap(({ seq }) =>
                seq < row.seq && latest.get(seq) === row ? [seq] : []
              ),
              standing: result.standing,
              selectable: result.selectable,
              reasons: result.reasons,
              dominatedBy: result.dominatedBy.flatMap(({ id, better }) =>
                toSeqs([id]).map((checkpoint) => ({ checkpoint, better }))
              ),
              tiedWith: toSeqs(result.tiedWith),
              uncertainAgainst: toSeqs(result.uncertainAgainst),
              measures: Object.fromEntries(
                rules.metrics.map((metric) => [metric.id, comparedMeasure(metric, row.measures)])
              ),
              spendingIsKnown: row.measures?.spendingIsKnown ?? false
            }
          ]
        : []
    }),
    selection: selectionOf(selection, seqs),
    choice: choice && chosen !== null ? { checkpoint: chosen, at: choice.at } : null
  }
}

function selectionOf(
  selection: CandidateSelection,
  seqs: ReadonlyMap<string, number>
): LoopResultComparison['selection'] {
  if (selection.kind === 'ask') {
    const { reason, options } = selection
    return { kind: 'ask', reason, options: options.flatMap((id) => seqs.get(id) ?? []) }
  }
  if (selection.kind === 'none') {
    return selection
  }
  const checkpoint = seqs.get(selection.id)
  return checkpoint === undefined
    ? { kind: 'none', reason: 'no_eligible_candidate' }
    : { kind: 'selected', checkpoint, reason: selection.reason }
}

/** The question a comparison leaves open; undefined when a result was picked or none is left. */
export function resultQuestionOf({
  selection
}: LoopResultComparison): LoopResultQuestion | undefined {
  return selection.kind === 'ask'
    ? { reason: selection.reason, options: selection.options.length }
    : undefined
}
