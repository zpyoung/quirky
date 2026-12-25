import type { Measurement } from '../evidence/evidence-records'
import type { StateKey } from '../records/evaluation-records'
import { baselineProblems, choiceProblems, isWithdrawnBy } from './cohort-frontier'
import { plannedArms, verdictOf, type StoredDocuments } from './frontier-names'
import type { FrontierEntry, FrontierRecord, FrontierRow } from './frontier-records'
import type { LoadedFrontier } from './frontier-store'

/** A panel message holds 64 KiB, and a row can have 16 metrics and a reason for each condition. */
const ROW_PAGE = 10
const NAMES_SHOWN = 3
const RESULTS_SHOWN = 5
const CHANGE_SHOWN = 600

const ORDER: FrontierRow['standing'][] = [
  'frontier',
  'dominated',
  'inconclusive',
  'infeasible',
  'not-comparable',
  'withdrawn',
  'unreadable'
]

type NameOf = (digest: string) => string
type Reason = Pick<FrontierRow['reasons'][number], 'code' | 'subject'>

const shownReason = ({ code, subject }: Reason): Reason => ({ code, subject })

const shownMeasurement = ({ value, uncertainty, samples }: Measurement) => ({
  value,
  low: uncertainty?.low ?? null,
  high: uncertainty?.high ?? null,
  samples
})

function shownMeasurements(
  { metrics }: FrontierRecord['rules'],
  measurements: FrontierRow['measurements']
) {
  return Object.fromEntries(
    metrics.map(({ id }) => [
      id,
      Object.hasOwn(measurements, id) ? shownMeasurement(measurements[id]) : null
    ])
  )
}

function conditionsOf({ rules }: FrontierRecord) {
  const { basis, nature, origin } = rules
  return {
    taskClass: basis.cohort.taskClass,
    risk: basis.cohort.risk,
    partition: basis.partition,
    dataset: basis.dataset && { id: basis.dataset.id, revision: basis.dataset.revision },
    nature,
    origin
  }
}

/** One line for each comparison in the list. */
export function summarizeFrontier(
  { stateId }: StateKey,
  { record, intended, isChoiceOutdated }: LoadedFrontier,
  nameOf: NameOf
) {
  const { rows, rules, builtAt } = record
  return {
    frontierId: stateId,
    ...conditionsOf(record),
    limited: rules.metrics.filter(({ limit }) => limit !== null),
    builtAt,
    candidates: rows.filter(({ isBaseline }) => !isBaseline).length + record.omittedCandidates,
    best: rows.filter(({ isBaseline, standing }) => !isBaseline && standing === 'frontier').length,
    candidate: intended && nameOf(intended.configurationDigest),
    isChoiceOutdated
  }
}

function withdrawalOf({ entries, events }: FrontierRecord, row: FrontierRow) {
  const entry = entries.find(
    ({ evidenceId, result }) =>
      evidenceId === row.evidenceId && result.configurationDigest === row.configurationDigest
  )
  const event = entry && events.find((candidate) => isWithdrawnBy(entry, candidate))
  return row.standing === 'withdrawn' && event
    ? { kind: event.kind, note: event.note ?? null, at: event.at }
    : null
}

function describeRow(record: FrontierRecord, row: FrontierRow, nameOf: NameOf, canChoose: boolean) {
  const { configurationDigest, isBaseline, standing, selectable } = row
  const names = (digests: readonly string[]): string[] => digests.slice(0, NAMES_SHOWN).map(nameOf)
  return {
    configuration: configurationDigest,
    name: nameOf(configurationDigest),
    isBaseline,
    standing,
    canChoose: canChoose && !isBaseline && standing === 'frontier' && selectable,
    // `beatenBy` already names these
    reasons: row.reasons.filter(({ code }) => code !== 'dominated_by').map(shownReason),
    beatenBy: row.dominatedBy
      .slice(0, NAMES_SHOWN)
      .map(({ id, better }) => ({ name: nameOf(id), better })),
    tiedWith: names(row.tiedWith),
    unclearAgainst: names(row.uncertainAgainst),
    withdrawal: withdrawalOf(record, row),
    measurements: shownMeasurements(record.rules, row.measurements),
    decidedAt: row.decidedAt
  }
}

/** The current setup first, then the best. Everyone else follows with the reason why not. */
export function describeFrontier(
  { stateId }: StateKey,
  { digest, record, intended, isChoiceOutdated }: LoadedFrontier,
  nameOf: NameOf,
  offset: number
) {
  const { rules, rows } = record
  const problems = [...choiceProblems(record), ...baselineProblems(record)]
  const canChoose = problems.length === 0 && intended === null
  const place = ({ isBaseline, standing }: FrontierRow): number =>
    isBaseline ? -1 : ORDER.indexOf(standing)
  return {
    frontierId: stateId,
    digest,
    ...conditionsOf(record),
    metrics: rules.metrics,
    constraints: rules.constraints,
    minimumUnits: rules.minimumUnits,
    providers: rules.basis.providers,
    fixedAt: rules.fixedAt,
    builtAt: record.builtAt,
    problems: problems.map(shownReason),
    advisories: record.advisories.map(shownReason),
    candidate: intended && {
      name: nameOf(intended.configurationDigest),
      namedBy: intended.namedBy.id,
      frozenAt: intended.frozenAt
    },
    isChoiceOutdated,
    omittedCandidates: record.omittedCandidates,
    offset,
    pageSize: ROW_PAGE,
    rowCount: rows.length,
    best: rows.filter(({ standing }) => standing === 'frontier').length,
    rows: rows
      .toSorted((left, right) => place(left) - place(right))
      .slice(offset, offset + ROW_PAGE)
      .map((row) => describeRow(record, row, nameOf, canChoose))
  }
}

function describeResult(
  records: StoredDocuments,
  projectKey: string,
  { rules }: FrontierRecord,
  entry: FrontierEntry
) {
  const verdict = verdictOf(records, projectKey, entry)
  const isCandidate = verdict?.candidate.configurationDigest === entry.result.configurationDigest
  return {
    evidenceId: entry.evidenceId,
    experimentId: verdict?.experimentId ?? null,
    intendedChange:
      (verdict && plannedArms(records, projectKey, verdict.planDigest))?.intendedChange.slice(
        0,
        CHANGE_SHOWN
      ) ?? null,
    decidedAt: entry.decidedAt,
    outcome: entry.outcome,
    measurements: shownMeasurements(rules, entry.result.measurements),
    constraints: entry.result.constraints.map(({ id, status }) => ({ id, status })),
    coverage: verdict?.coverage ?? null,
    // those of a verdict are about its candidate
    reasons: isCandidate ? verdict.reasons.map(shownReason) : []
  }
}

/** Every result of one configuration, the newest first. Null when it isn't part of this one. */
export function describeEntry(
  records: StoredDocuments,
  key: StateKey,
  { record }: LoadedFrontier,
  configuration: string,
  nameOf: NameOf
) {
  const row = record.rows.find((candidate) => candidate.configurationDigest === configuration)
  const own = record.entries.filter((entry) => entry.result.configurationDigest === configuration)
  return (
    row && {
      frontierId: key.stateId,
      ...conditionsOf(record),
      metrics: record.rules.metrics,
      constraints: record.rules.constraints,
      row: describeRow(record, row, nameOf, false),
      parent: row.parentDigest && nameOf(row.parentDigest),
      resultCount: own.length,
      results: own
        .slice(0, RESULTS_SHOWN)
        .map((entry) => describeResult(records, key.projectKey, record, entry))
    }
  )
}
