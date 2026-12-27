import { definitionKey, totalCost } from '../overview/run-overview'
import { costPerSuccess, revisionOf, sharedCharges } from '../outcomes/outcome-report'
import { issueOutcomes, type IssueOutcome } from '../outcomes/issue-outcomes'
import type { OutcomeRecords } from '../outcomes/outcome-ledger'
import type { OutcomeRule } from '../outcomes/outcome-rule'
import type { ObservedRun } from '../store/run-observations'
import { attributeWork } from '../outcomes/work-attribution'

/**
 * One revision's authoritative delivery cost from the FAB-17 ledger: every live charge of the
 * issues a single revision delivered and kept fixed under the project's rule, divided by the
 * confirmed ones. Experiment charges stay out: the one-time search spend is subtracted once,
 * separately, by the payback itself. Only `complete` may be subtracted from another revision;
 * partial, absent and ambiguous figures are shown, never treated as exact. No issue, run or
 * case content is carried here, so aggregates alone cross to a paired reader.
 */
export type DeliveryArm = {
  definitionKey: string
  state:
    | 'complete'
    | 'partial'
    | 'absent'
    | 'ambiguous'
    | 'no-success'
    | 'no-cost'
    | 'currency-mismatch'
  perSuccessMicros: number | null
  currency: string | null
  successes: number
  issues: number
  unresolved: number
  missingCharges: number
  excludedIssues: number
}

export type DeliveryCohort = { taskClass: string | null; risk: string | null }

/** The join of a baseline and candidate revision in one project, cohort and window. */
export type DeliveryJoin = {
  baseline: DeliveryArm
  candidate: DeliveryArm
  windowDays: number | null
  projectKey: string
  taskClass: string | null
  risk: string | null
}

/** Every issue outcome of one read, computed once. A correction between reads is a new snapshot. */
export type DeliverySnapshot = {
  available: boolean
  windowDays: number | null
  issues: readonly IssueOutcome[]
}

export function deliverySnapshotOf(
  records: OutcomeRecords,
  runs: readonly ObservedRun[],
  rule: OutcomeRule | null,
  now: number,
  loopsByIssue: ReadonlyMap<string, readonly unknown[]> = new Map()
): DeliverySnapshot {
  if (rule === null) {
    return { available: false, windowDays: null, issues: [] }
  }
  const issues = issueOutcomes(
    records,
    attributeWork(records, runs),
    rule,
    now,
    loopsByIssue
  ).filter((issue) => issue.runs.length + issue.laterRuns > 0)
  return { available: true, windowDays: rule.windowDays, issues }
}

const absentArm = (key: string): DeliveryArm => ({
  definitionKey: key,
  state: 'absent',
  perSuccessMicros: null,
  currency: null,
  successes: 0,
  issues: 0,
  unresolved: 0,
  missingCharges: 0,
  excludedIssues: 0
})

/** One revision in one cohort. An issue several revisions or a loop worked on is excluded and counted. */
export function deliveryArmOf(
  snapshot: DeliverySnapshot,
  key: string,
  cohort: DeliveryCohort,
  currency: string
): DeliveryArm {
  if (!snapshot.available || cohort.taskClass === null || cohort.risk === null) {
    return absentArm(key)
  }
  const inCohort = (issue: IssueOutcome) =>
    issue.taskClass === cohort.taskClass && issue.risk === cohort.risk
  const counted = snapshot.issues.filter((issue) => inCohort(issue) && revisionOf(issue) === key)
  const excludedIssues = snapshot.issues.filter(
    (issue) =>
      inCohort(issue) &&
      revisionOf(issue) !== key &&
      issue.runs.some((run) => definitionKey(run) === key)
  ).length
  const outcomes = { confirmed: 0, failed: 0, pending: 0, unknown: 0 }
  for (const issue of counted) {
    outcomes[issue.state] += 1
  }
  const cost = totalCost(sharedCharges(counted.map((issue) => issue.charges)).map((c) => c.cost))
  const perSuccess = costPerSuccess(cost, outcomes)
  const amounts =
    perSuccess.state === 'final' || perSuccess.state === 'provisional' ? perSuccess.amounts : []
  const single = amounts.length === 1 ? amounts[0] : undefined
  const micros = single === undefined ? null : Number(single.micros)
  const isExact = micros !== null && Number.isSafeInteger(micros)
  const base = {
    ...absentArm(key),
    successes: outcomes.confirmed,
    issues: counted.length,
    unresolved: outcomes.pending + outcomes.unknown,
    excludedIssues,
    missingCharges:
      perSuccess.state === 'final' || perSuccess.state === 'provisional'
        ? perSuccess.missingCharges
        : cost.unpriced
  }
  if (excludedIssues > 0) {
    return {
      ...base,
      state: 'ambiguous',
      perSuccessMicros: isExact && single?.currency === currency ? micros : null,
      currency: single?.currency ?? null
    }
  }
  if (counted.length === 0) {
    return base
  }
  if (perSuccess.state === 'no-success') {
    return { ...base, state: 'no-success' }
  }
  if (perSuccess.state === 'no-cost') {
    return { ...base, state: 'no-cost' }
  }
  if (single === undefined || single.currency !== currency) {
    return { ...base, state: 'currency-mismatch', currency: single?.currency ?? null }
  }
  if (!isExact) {
    return { ...base, state: 'partial', currency: single.currency }
  }
  return {
    ...base,
    state: perSuccess.state === 'final' ? 'complete' : 'partial',
    perSuccessMicros: micros,
    currency: single.currency
  }
}

/**
 * Join by project, cohort and revision. A plan from another project, or one whose cohort was
 * never recorded, joins nothing: both arms read `absent` rather than borrowing another
 * project's or cohort's deliveries.
 */
export function deliveryJoinOf(
  snapshot: DeliverySnapshot,
  input: {
    projectKey: string
    cohortProjectKey: string
    taskClass: string | null
    risk: string | null
    baselineKey: string
    candidateKey: string
    currency: string
  }
): DeliveryJoin {
  const cohort: DeliveryCohort = { taskClass: input.taskClass, risk: input.risk }
  if (input.baselineKey === input.candidateKey) {
    const arm = { ...absentArm(input.baselineKey), state: 'ambiguous' as const }
    return {
      baseline: arm,
      candidate: arm,
      windowDays: snapshot.windowDays,
      projectKey: input.cohortProjectKey,
      taskClass: input.taskClass,
      risk: input.risk
    }
  }
  const joins =
    snapshot.available &&
    input.cohortProjectKey === input.projectKey &&
    input.taskClass !== null &&
    input.risk !== null
  return {
    baseline: joins
      ? deliveryArmOf(snapshot, input.baselineKey, cohort, input.currency)
      : absentArm(input.baselineKey),
    candidate: joins
      ? deliveryArmOf(snapshot, input.candidateKey, cohort, input.currency)
      : absentArm(input.candidateKey),
    windowDays: snapshot.windowDays,
    projectKey: input.cohortProjectKey,
    taskClass: input.taskClass,
    risk: input.risk
  }
}

/** The delivery revision key of a frozen arm, in the same format runs are grouped by. */
export function revisionKey(definition: { id: string; revision: number; digest: string }): string {
  return definitionKey({ definition: { kind: 'snapshot', ...definition } })
}
