import { z } from 'zod'
import {
  compareCandidates,
  COMPARISON_CANDIDATE_LIMIT,
  comparisonBasisKey,
  selectCandidate,
  type CandidateRow,
  type ComparisonCandidate,
  type ObjectiveComparison,
  type SelectionPolicy
} from '@quirky/plugin-sdk/objective-comparison'
import {
  decisionReason,
  toSdkMetric,
  withUnknownSpread,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  basisOf,
  frontierDigest,
  frontierEntryDigest,
  frontierRulesDigest,
  frontierEntrySchema,
  frontierRulesSchema,
  type FrontierEntry,
  type FrontierEvent,
  type FrontierRecord,
  type FrontierRow,
  type FrontierRules,
  type IntendedCandidate
} from './frontier-records'

const RULES = {
  units: 'frontier:minimum-units',
  consistent: 'frontier:consistent-results',
  conclusive: 'frontier:conclusive-evaluation'
} as const

const RULE_REASONS = new Map<string, string>([
  [`constraint_unknown:${RULES.units}`, 'insufficient_evidence'],
  [`constraint_unknown:${RULES.consistent}`, 'conflicting_results'],
  [`constraint_unknown:${RULES.conclusive}`, 'evaluation_inconclusive'],
  [`constraint_failed:${RULES.conclusive}`, 'evaluation_rejected']
])

const CATEGORIES = ['quality', 'cost', 'latency', 'effort'] as const

const MEASURED = new Set<string>(['frontier', 'dominated', 'infeasible'])

/** Each result once, the newest first. A report withdrawn in one entry is withdrawn in all. */
function settledEntries(entries: readonly FrontierEntry[]): FrontierEntry[] {
  const reportOf = ({ evidenceId, evidenceDigest }: FrontierEntry): string =>
    `${evidenceId} ${evidenceDigest}`
  const withdrawn = new Map<string, string>()
  for (const entry of entries) {
    const report = reportOf(entry)
    if (entry.withdrawn !== null && !withdrawn.has(report)) {
      withdrawn.set(report, entry.withdrawn)
    }
  }
  const results = new Map<string, FrontierEntry>()
  for (const entry of entries) {
    const reason = withdrawn.get(reportOf(entry)) ?? null
    const settled = reason === entry.withdrawn ? entry : { ...entry, withdrawn: reason }
    const digest = frontierEntryDigest(settled)
    if (!results.has(digest)) {
      results.set(digest, settled)
    }
  }
  return [...results]
    .sort(
      ([leftDigest, left], [rightDigest, right]) =>
        right.decidedAt - left.decidedAt ||
        ([left.evidenceId, leftDigest].join() < [right.evidenceId, rightDigest].join() ? -1 : 1)
    )
    .map(([, entry]) => entry)
}

function comparisonOf(rules: FrontierRules): ObjectiveComparison | null {
  const basis: Record<string, string> = {}
  for (const [key, value] of Object.entries(basisOf(rules))) {
    if (value === null) {
      return null
    }
    basis[key] = value
  }
  return {
    version: 1,
    id: rules.id,
    revision: '1',
    basis,
    constraints: [...new Set([...rules.constraints, ...Object.values(RULES)])],
    metrics: rules.metrics.map(toSdkMetric),
    uncertainty: rules.uncertainty
  }
}

/** All that a withdrawal can name. */
export type WithdrawableResults = {
  basis: Pick<FrontierEntry['basis'], 'dataset' | 'providers'>
  result: Pick<FrontierEntry['result'], 'configurationDigest'>
}

export function isWithdrawnBy(
  entry: WithdrawableResults,
  { kind, subject }: FrontierEvent
): boolean {
  return (
    subject ===
    (kind === 'provider-drift'
      ? entry.basis.providers
      : kind === 'dataset-withdrawn'
        ? entry.basis.dataset?.digest
        : entry.result.configurationDigest)
  )
}

/** The events already recorded, and those of the project that touch one of these results. */
function eventsFor(
  entries: readonly FrontierEntry[],
  recorded: readonly FrontierEvent[],
  events: readonly FrontierEvent[]
): FrontierEvent[] {
  const added = events.filter(
    (event) =>
      !recorded.some(({ kind, subject }) => kind === event.kind && subject === event.subject) &&
      entries.some((entry) => isWithdrawnBy(entry, event))
  )
  return [...recorded, ...added]
}

function withdrawalOf(entry: FrontierEntry, events: readonly FrontierEvent[]): string | null {
  const event = events.find((candidate) => isWithdrawnBy(entry, candidate))
  return entry.withdrawn ?? event?.kind.replace('-', '_') ?? null
}

function hasMinimumUnits(rules: FrontierRules, { result }: FrontierEntry): boolean {
  return rules.metrics
    .filter(({ category, limit }) => category === 'quality' || limit !== null)
    .every(
      ({ id }) =>
        Object.hasOwn(result.measurements, id) &&
        (result.measurements[id].samples ?? 0) >= rules.minimumUnits
    )
}

function toCandidate(
  rules: FrontierRules,
  entry: FrontierEntry,
  withdrawn: string | null,
  isConsistent: boolean
): ComparisonCandidate {
  const own = new Set<string>(Object.values(RULES))
  const rule = (id: string, isMet: boolean) => ({
    id,
    status: isMet ? ('passed' as const) : ('unknown' as const),
    reason: null
  })
  const conclusion = rule(RULES.conclusive, entry.outcome === 'eligible')
  return {
    version: 1,
    id: entry.result.configurationDigest,
    parentId: entry.parentDigest,
    withdrawn,
    basis: basisOf(entry),
    constraints: [
      ...entry.result.constraints.filter(({ id }) => !own.has(id)),
      rule(RULES.units, hasMinimumUnits(rules, entry)),
      rule(RULES.consistent, isConsistent),
      entry.outcome === 'rejected' ? { ...conclusion, status: 'failed' as const } : conclusion
    ],
    metrics: withUnknownSpread(entry.result.measurements)
  }
}

type Contender = {
  entry: FrontierEntry
  older: FrontierEntry[]
  candidate: ComparisonCandidate
}

/** Which mandatory rules one result fails by itself, whatever it is compared with. */
function failedRules(comparison: ObjectiveComparison, candidate: ComparisonCandidate): string {
  const report = compareCandidates(comparison, [{ ...candidate, withdrawn: null }])
  return report.rows
    .flatMap(({ reasons }) => reasons)
    .filter(({ code }) => code === 'constraint_failed' || code === 'limit_failed')
    .map(({ code, subject }) => `${code}:${subject}`)
    .sort()
    .join()
}

/**
 * The newest result speaks for a configuration. One that disagrees with an older one is unclear.
 * The baseline was measured in every comparison, so one that settled nothing doesn't replace it.
 */
function toContender(
  comparison: ObjectiveComparison,
  rules: FrontierRules,
  results: readonly FrontierEntry[],
  events: readonly FrontierEvent[],
  baselineDigest: string
): Contender {
  const key = comparisonBasisKey(comparison.basis)
  const comparable = results.filter((entry) => comparisonBasisKey(basisOf(entry)) === key)
  const isUnsettledBaseline = ({ outcome, result }: FrontierEntry): number =>
    Number(result.configurationDigest === baselineDigest && outcome === 'inconclusive')
  const [entry, ...older] = [...(comparable.length > 0 ? comparable : results)].sort(
    (left, right) => isUnsettledBaseline(left) - isUnsettledBaseline(right)
  )
  const failures = [entry, ...older]
    .filter((result) => result === entry || withdrawalOf(result, events) === null)
    .map((result) => failedRules(comparison, toCandidate(rules, result, null, true)))
  const isSameReport = older.every(
    ({ evidenceId, evidenceDigest }) =>
      evidenceId !== entry.evidenceId || evidenceDigest === entry.evidenceDigest
  )
  return {
    entry,
    older,
    candidate: toCandidate(
      rules,
      entry,
      withdrawalOf(entry, events),
      new Set(failures).size === 1 && isSameReport
    )
  }
}

function contendersOf(
  comparison: ObjectiveComparison,
  record: Pick<FrontierRecord, 'rules' | 'entries' | 'events' | 'baselineDigest'>
): { contenders: Contender[]; omitted: number } {
  const results = new Map<string, FrontierEntry[]>()
  for (const entry of record.entries) {
    const digest = entry.result.configurationDigest
    results.set(digest, [...(results.get(digest) ?? []), entry])
  }
  const all = [...results.values()].map((group) =>
    toContender(comparison, record.rules, group, record.events, record.baselineDigest)
  )
  const isBaseline = ({ candidate }: Contender): boolean => candidate.id === record.baselineDigest
  const ranked = [
    ...all.filter(isBaseline),
    ...all
      .filter((contender) => !isBaseline(contender))
      .sort(
        (left, right) =>
          right.entry.decidedAt - left.entry.decidedAt ||
          (left.candidate.id < right.candidate.id ? -1 : 1)
      )
  ]
  return {
    contenders: ranked.slice(0, COMPARISON_CANDIDATE_LIMIT),
    omitted: Math.max(0, ranked.length - COMPARISON_CANDIDATE_LIMIT)
  }
}

function toRow(
  { entry, older }: Contender,
  row: CandidateRow,
  baselineDigest: string
): FrontierRow {
  return {
    configurationDigest: entry.result.configurationDigest,
    parentDigest: entry.parentDigest,
    isBaseline: entry.result.configurationDigest === baselineDigest,
    standing: row.standing,
    selectable: row.selectable,
    reasons: row.reasons.map((reason) => {
      const own = RULE_REASONS.get(`${reason.code}:${reason.subject}`)
      return own
        ? decisionReason(own, null, [
            entry.evidenceId,
            ...older.map(({ evidenceId }) => evidenceId)
          ])
        : decisionReason(reason.code, reason.subject, [entry.evidenceId])
    }),
    dominatedBy: row.dominatedBy,
    tiedWith: row.tiedWith,
    uncertainAgainst: row.uncertainAgainst,
    evidenceId: entry.evidenceId,
    evidenceDigest: entry.evidenceDigest,
    olderEvidenceIds: [
      ...new Set(older.map(({ evidenceId }) => evidenceId).filter((id) => id !== entry.evidenceId))
    ],
    decidedAt: entry.decidedAt,
    measurements: entry.result.measurements
  }
}

function unmeasuredBaseline(configurationDigest: string): FrontierRow {
  return {
    configurationDigest,
    parentDigest: null,
    isBaseline: true,
    standing: 'inconclusive',
    selectable: false,
    reasons: [decisionReason('baseline_not_measured', configurationDigest)],
    dominatedBy: [],
    tiedWith: [],
    uncertainAgainst: [],
    evidenceId: null,
    evidenceDigest: null,
    olderEvidenceIds: [],
    decidedAt: null,
    measurements: {}
  }
}

function assemble(
  source: Pick<
    FrontierRecord,
    'rules' | 'baselineDigest' | 'entries' | 'events' | 'previousDigest' | 'builtAt'
  >
): FrontierRecord {
  const { rules, baselineDigest } = source
  const comparison = comparisonOf(rules)
  if (!comparison) {
    throw new Error('frontier_conditions_unrecorded')
  }
  const { contenders, omitted } = contendersOf(comparison, source)
  const report = compareCandidates(
    comparison,
    contenders.map(({ candidate }) => candidate)
  )
  if (report.status === 'unreadable') {
    throw new Error(`frontier_comparison_unreadable:${report.reason}`)
  }
  const rows = contenders.map((contender, index) =>
    toRow(contender, report.rows[index], baselineDigest)
  )
  const early = contenders.filter(
    ({ entry }, index) =>
      entry.startedAt < rules.fixedAt &&
      report.rows[index].standing !== 'not-comparable' &&
      report.rows[index].standing !== 'withdrawn'
  )
  return {
    version: 1,
    ...source,
    rulesDigest: frontierRulesDigest(rules),
    rows: rows.some(({ isBaseline }) => isBaseline)
      ? rows
      : [unmeasuredBaseline(baselineDigest), ...rows],
    omittedCandidates: omitted,
    isPartial: omitted > 0,
    advisories: [
      ...(early.length > 0
        ? [
            decisionReason('rules_fixed_after_results', rules.id, [
              ...new Set(early.map(({ entry }) => entry.evidenceId))
            ])
          ]
        : []),
      ...CATEGORIES.filter(
        (category) => !rules.metrics.some((metric) => metric.category === category)
      ).map((category) => decisionReason('category_not_compared', category))
    ]
  }
}

/** Compares what was measured. It approves nothing and picks nothing. */
export function buildCohortFrontier(input: {
  rules: unknown
  entries: readonly unknown[]
  baselineDigest: string
  /** Every withdrawal that the project knows of. */
  events: readonly FrontierEvent[]
  builtAt: number
}): { ok: true; frontier: FrontierRecord } | { ok: false; reasons: DecisionReason[] } {
  const rules = frontierRulesSchema.safeParse(input.rules)
  const entries = z.array(frontierEntrySchema).safeParse(input.entries)
  if (!rules.success || !entries.success) {
    return {
      ok: false,
      reasons: [decisionReason(rules.success ? 'entry_malformed' : 'rules_malformed')]
    }
  }
  const unrecorded = Object.entries(basisOf(rules.data)).filter(([, value]) => value === null)
  const isRepeated =
    new Set(rules.data.metrics.map(({ id }) => id)).size < rules.data.metrics.length
  if (unrecorded.length > 0 || isRepeated) {
    return {
      ok: false,
      reasons: [
        ...unrecorded.map(([key]) => decisionReason('condition_unrecorded', key)),
        ...(isRepeated ? [decisionReason('metric_repeated')] : [])
      ]
    }
  }
  const settled = settledEntries(entries.data)
  return {
    ok: true,
    frontier: assemble({
      rules: rules.data,
      baselineDigest: input.baselineDigest,
      entries: settled,
      events: eventsFor(settled, [], input.events),
      previousDigest: null,
      builtAt: input.builtAt
    })
  }
}

/**
 * A new record with more results. What was withdrawn before stays withdrawn. `fixedAt` is when the
 * plan behind the new results set these rules, which may be before the first plan did.
 */
export function extendFrontier(
  record: FrontierRecord,
  { entries, fixedAt }: { entries: readonly FrontierEntry[]; fixedAt: number },
  events: readonly FrontierEvent[],
  builtAt: number
): FrontierRecord {
  const settled = settledEntries([...record.entries, ...entries])
  const isKnown =
    fixedAt >= record.rules.fixedAt &&
    settled.length === record.entries.length &&
    settled.every((entry, index) => entry === record.entries[index])
  return isKnown
    ? record
    : assemble({
        ...record,
        rules: { ...record.rules, fixedAt: Math.min(fixedAt, record.rules.fixedAt) },
        entries: settled,
        events: eventsFor(settled, record.events, events),
        previousDigest: frontierDigest(record),
        builtAt
      })
}

/** A new record that refers to the old one. An event that touches no result changes nothing. */
export function invalidateFrontier(record: FrontierRecord, event: FrontierEvent): FrontierRecord {
  const events = [...record.events, event]
  const isAffected = record.entries.some(
    (entry) => withdrawalOf(entry, record.events) !== withdrawalOf(entry, events)
  )
  return isAffected
    ? assemble({ ...record, events, previousDigest: frontierDigest(record), builtAt: event.at })
    : record
}

/** Why no candidate can be named from these results, whichever one it is. */
export function choiceProblems(record: FrontierRecord): DecisionReason[] {
  const { rules } = record
  return [
    // picking on the holdout would use it up as another tuning set
    ...(rules.basis.partition === 'validation'
      ? []
      : [decisionReason('partition_cannot_choose', rules.basis.partition)]),
    ...(rules.nature === 'measured' ? [] : [decisionReason('evidence_simulated', rules.id)]),
    ...(record.isPartial
      ? [decisionReason('frontier_partial', String(record.omittedCandidates))]
      : []),
    ...(rules.metrics.some(({ category }) => category === 'quality')
      ? []
      : [decisionReason('quality_not_compared', rules.id)]),
    ...record.advisories.filter(({ code }) => code === 'rules_fixed_after_results')
  ]
}

/** Without a settled baseline nobody can say that a candidate is better than what is in use. */
export function baselineProblems({ rows, baselineDigest }: FrontierRecord): DecisionReason[] {
  const baseline = rows.find(({ isBaseline }) => isBaseline)
  return baseline && MEASURED.has(baseline.standing)
    ? []
    : [decisionReason('baseline_not_settled', baselineDigest), ...(baseline?.reasons ?? [])]
}

/** Names what goes on to final qualification. That and an approval still have to follow. */
export function intendedCandidate(
  record: FrontierRecord,
  choice: SelectionPolicy,
  { namedBy, frozenAt }: { namedBy: Actor; frozenAt: number }
): { ok: true; intended: IntendedCandidate } | { ok: false; reasons: DecisionReason[] } {
  const { rules, baselineDigest } = record
  const comparison = comparisonOf(rules)
  const problems = choiceProblems(record)
  if (!comparison || problems.length > 0) {
    return { ok: false, reasons: problems }
  }
  const { contenders } = contendersOf(comparison, record)
  const selection = selectCandidate(
    comparison,
    contenders.map(({ candidate }) => candidate),
    choice
  )
  if (selection.kind !== 'selected') {
    return {
      ok: false,
      reasons:
        selection.kind === 'none'
          ? [decisionReason(selection.reason, rules.id)]
          : [
              decisionReason(selection.reason, choice.chosenId ?? rules.id),
              ...selection.options.map((option) => decisionReason('candidate_open', option))
            ]
    }
  }
  if (selection.id === baselineDigest) {
    return { ok: false, reasons: [decisionReason('baseline_kept', baselineDigest)] }
  }
  const unsettled = baselineProblems(record)
  if (unsettled.length > 0) {
    return { ok: false, reasons: unsettled }
  }
  const row = record.rows.find(({ configurationDigest }) => configurationDigest === selection.id)
  if (row?.standing === 'inconclusive') {
    return { ok: false, reasons: row.reasons }
  }
  return {
    ok: true,
    intended: {
      version: 1,
      frontierDigest: frontierDigest(record),
      cohort: rules.basis.cohort,
      origin: rules.origin,
      configurationDigest: selection.id,
      selection: selection.reason,
      evidenceIds: contenders.map(({ entry }) => entry.evidenceId),
      namedBy,
      frozenAt
    }
  }
}
