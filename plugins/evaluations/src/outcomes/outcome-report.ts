import {
  definitionKey,
  median,
  runPurpose,
  totalCost,
  type CostTotal
} from '../overview/run-overview'
import type { ObservedRun } from '../store/run-observations'
import {
  chargeCost,
  issueOutcomes,
  type Charge,
  type DeliveryProgress,
  type IssueOutcome,
  type OutcomeReason,
  type OutcomeState
} from './issue-outcomes'
import type { OutcomeRecords } from './outcome-ledger'
import { isLiveCharge, type OutcomeRule, type ProblemFact } from './outcome-rule'
import { attributeWork, type Attribution } from './work-attribution'

const GROUP_LIMIT = 12
const PROGRESS: DeliveryProgress[] = [
  'not-started',
  'interrupted',
  'working',
  'finished',
  'verified',
  'delivered',
  'unknown'
]

/** Which issues to compare: those whose first live run started in the period. */
export type Cohort = {
  from: number | null
  to: number | null
  pipelineId?: string
  definitionKey?: string
  taskClass?: string
  risk?: string
}

type Amount = { currency: string | null; micros: string }
/** Never a bare number: a reader must see when nothing succeeded or something is still missing. */
export type CostPerSuccess =
  | { state: 'no-success' }
  | { state: 'no-cost' }
  | {
      state: 'final' | 'provisional'
      amounts: Amount[]
      missingCharges: number
      unresolved: number
    }

function divide(micros: string, by: number): string {
  const total = BigInt(micros)
  const count = BigInt(by)
  const half = total < 0n ? -count : count
  return ((total * 2n + half) / (count * 2n)).toString()
}

export function costPerSuccess(
  cost: CostTotal,
  outcomes: Record<OutcomeState, number>
): CostPerSuccess {
  if (outcomes.confirmed === 0) {
    return { state: 'no-success' }
  }
  if (cost.totals.length === 0) {
    return { state: 'no-cost' }
  }
  const unresolved = outcomes.pending + outcomes.unknown
  return {
    state: cost.quality === 'partial' || unresolved > 0 ? 'provisional' : 'final',
    amounts: cost.totals.map(({ currency, micros }) => ({
      currency,
      micros: divide(micros, outcomes.confirmed)
    })),
    missingCharges: cost.unpriced,
    unresolved
  }
}

function countBy<T extends string>(values: readonly T[]): Partial<Record<T, number>> {
  const counts: Partial<Record<T, number>> = {}
  for (const value of values) {
    counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

function countOutcomes(issues: readonly IssueOutcome[]): Record<OutcomeState, number> {
  return { confirmed: 0, failed: 0, pending: 0, unknown: 0, ...countBy(issues.map((i) => i.state)) }
}

/** Adds each charge once, also when several issues or attempts share it. */
export function sharedCharges(lists: readonly (readonly Charge[])[]): Charge[] {
  return [...new Map(lists.flat().map((charge) => [charge.id, charge])).values()]
}
export const totalCharges = (charges: readonly Charge[]) =>
  totalCost(charges.map(({ cost }) => cost))

export type QualityBar = 'met' | 'missed' | 'undecided'

/** Issues without an outcome could still go either way, so they decide nothing. Cost never does. */
function judgeQuality(
  outcomes: Record<OutcomeState, number>,
  bar: number | null
): QualityBar | null {
  if (bar === null) {
    return null
  }
  const { confirmed, failed, pending, unknown } = outcomes
  const total = confirmed + failed + pending + unknown
  if (total === 0) {
    return 'undecided'
  }
  if (confirmed * 100 >= bar * total) {
    return 'met'
  }
  return (total - failed) * 100 < bar * total ? 'missed' : 'undecided'
}

function measureIssues(issues: readonly IssueOutcome[], rule: OutcomeRule) {
  const outcomes = countOutcomes(issues)
  const cost = totalCharges(sharedCharges(issues.map(({ charges }) => charges)))
  const runs = issues.flatMap((issue) => issue.runs)
  const isCounted = (run: ObservedRun) =>
    run.interventions !== null && run.detailState === 'loaded' && !run.detailTruncated
  const counted = issues.filter((issue) => issue.loops === 0 && issue.runs.every(isCounted))
  const leads = issues.flatMap(({ startedAt, deliveredAt }) =>
    startedAt !== null && deliveredAt !== null && deliveredAt >= startedAt
      ? [deliveredAt - startedAt]
      : []
  )
  const delivered = issues.filter(({ deliveredAt }) => deliveredAt !== null)
  return {
    issues: issues.length,
    outcomes,
    qualityBar: judgeQuality(outcomes, rule.qualityBar),
    cost,
    perSuccess: costPerSuccess(cost, outcomes),
    autonomy: {
      untouched: counted.filter((issue) => issue.runs.every((run) => run.interventions === 0))
        .length,
      counted: counted.length,
      uncounted: issues.length - counted.length
    },
    reliability: {
      attempts: new Set(runs.map(({ runId }) => runId)).size,
      stopped: new Set(runs.filter(({ status }) => status === 'stopped').map(({ runId }) => runId))
        .size,
      firstAttempt: issues.filter(
        ({ state, runs, loops }) => state === 'confirmed' && runs.length === 1 && loops === 0
      ).length
    },
    duration: { medianMs: median(leads), measured: leads.length, delivered: delivered.length }
  }
}
export type IssueMeasures = ReturnType<typeof measureIssues>

function breakdown(
  issues: readonly IssueOutcome[],
  rule: OutcomeRule,
  groupOf: (issue: IssueOutcome) => string | null
) {
  const groups = new Map<string | null, IssueOutcome[]>()
  for (const issue of issues) {
    const key = groupOf(issue)
    const group = groups.get(key)
    if (group) {
      group.push(issue)
    } else {
      groups.set(key, [issue])
    }
  }
  return {
    groups: [...groups]
      .sort(([a, first], [b, second]) =>
        second.length === first.length
          ? (a ?? '').localeCompare(b ?? '')
          : second.length - first.length
      )
      .slice(0, GROUP_LIMIT)
      .map(([key, group]) => ({ key, ...measureIssues(group, rule) })),
    count: groups.size
  }
}

/** An issue that several revisions or a loop worked on is nobody's success, so it is grouped apart. */
export function revisionOf(issue: IssueOutcome): string | null {
  const keys = new Set(issue.runs.map(definitionKey))
  const [key] = keys
  return keys.size === 1 && issue.loops === 0 ? (key ?? null) : null
}

function labour(issues: readonly IssueOutcome[], { laborRate }: OutcomeRule) {
  const recorded = issues.filter((issue) => issue.minutes !== null)
  const minutes = recorded.reduce((sum, issue) => sum + (issue.minutes ?? 0), 0)
  return {
    minutes: recorded.length === 0 ? null : minutes,
    recorded: recorded.length,
    missing: issues.length - recorded.length,
    cost:
      laborRate && recorded.length > 0
        ? {
            currency: laborRate.currency,
            micros: divide((BigInt(laborRate.microsPerHour) * BigInt(minutes)).toString(), 60)
          }
        : null
  }
}

function inPeriod(at: number | null, { from, to }: Cohort): boolean {
  return at === null ? from === null && to === null : at >= (from ?? at) && at < (to ?? at + 1)
}

/** Work and spend that belong to no issue in the cohort, so nothing disappears from view. */
function spendElsewhere(
  records: OutcomeRecords,
  { unlinkedRuns }: Attribution,
  runs: readonly ObservedRun[],
  all: readonly IssueOutcome[],
  issues: readonly IssueOutcome[],
  cohort: Cohort
) {
  const matches = (run: ObservedRun) =>
    inPeriod(run.startedMs, cohort) &&
    (cohort.pipelineId === undefined || run.pipelineId === cohort.pipelineId) &&
    (cohort.definitionKey === undefined || definitionKey(run) === cohort.definitionKey)
  const isExperiment = (run: ObservedRun) => runPurpose(run.purpose).group === 'experiment'
  const included = new Set(
    issues.flatMap((issue) => issue.experimentCharges.map((charge) => charge.id))
  )
  const isNarrowed = [cohort.pipelineId, cohort.definitionKey, cohort.taskClass, cohort.risk].some(
    (part) => part !== undefined
  )
  const unlinked = unlinkedRuns.filter((run) => !isExperiment(run) && matches(run))
  const withRuns = new Set(all.map(({ key }) => key))
  const outsideRuns = isNarrowed
    ? []
    : records.charges.filter(
        ({ operationId, occurredAt }) =>
          inPeriod(occurredAt, cohort) && !records.runChargeIds.has(operationId)
      )
  const orphaned = outsideRuns.filter(
    ({ kind, issueKey }) => isLiveCharge(kind) && !withRuns.has(issueKey)
  )
  const experiments = [
    ...runs
      .filter((run) => isExperiment(run) && matches(run) && !included.has(`run:${run.runId}`))
      .map(({ cost }) => cost),
    ...outsideRuns
      .filter(
        ({ kind, operationId }) => !isLiveCharge(kind) && !included.has(`operation:${operationId}`)
      )
      .map(chargeCost)
  ]
  return {
    unlinked: { runs: unlinked.length, cost: totalCost(unlinked.map(({ cost }) => cost)) },
    /** Live charges whose issue has no live run any more, such as after a corrected link. */
    orphaned: { count: orphaned.length, cost: totalCost(orphaned.map(chargeCost)) },
    experiments: { count: experiments.length, cost: totalCost(experiments) }
  }
}

export function cohortIssues(issues: readonly IssueOutcome[], cohort: Cohort): IssueOutcome[] {
  return issues.filter(
    (issue) =>
      inPeriod(issue.startedAt, cohort) &&
      (cohort.taskClass === undefined || issue.taskClass === cohort.taskClass) &&
      (cohort.risk === undefined || issue.risk === cohort.risk) &&
      issue.runs.some(
        (run) =>
          (cohort.pipelineId === undefined || run.pipelineId === cohort.pipelineId) &&
          (cohort.definitionKey === undefined || definitionKey(run) === cohort.definitionKey)
      )
  )
}

export function buildOutcomeReport(
  records: OutcomeRecords,
  runs: readonly ObservedRun[],
  rule: OutcomeRule,
  cohort: Cohort,
  now: number,
  loopsByIssue: ReadonlyMap<string, readonly unknown[]> = new Map()
) {
  const attribution = attributeWork(records, runs)
  const all = issueOutcomes(records, attribution, rule, now, loopsByIssue).filter(
    (issue) => issue.runs.length + issue.laterRuns > 0
  )
  const issues = cohortIssues(all, cohort)
  const measures = measureIssues(issues, rule)
  const experimentCharges = sharedCharges(issues.map((issue) => issue.experimentCharges))
  const deliveryCharges = sharedCharges(issues.map(({ charges }) => charges))
  const human = labour(issues, rule)
  const withExtra = (extra: Parameters<typeof totalCost>[0]) => {
    const cost = totalCost([...deliveryCharges.map((charge) => charge.cost), ...extra])
    return { cost, perSuccess: costPerSuccess(cost, measures.outcomes) }
  }
  const names = new Map(runs.map((run) => [definitionKey(run), run]))
  const byRevision = breakdown(issues, rule, revisionOf)
  const delivered = issues.filter(({ deliveredAt }) => deliveredAt !== null)
  const reasons = countBy(
    issues.map(({ state, reason }): `${OutcomeState}:${OutcomeReason}` => `${state}:${reason}`)
  )
  return {
    attribution,
    issues,
    report: {
      measures,
      reasons: Object.entries(reasons)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      progress: PROGRESS.flatMap((stage) => {
        const group = issues.filter(({ progress }) => progress === stage)
        return group.length === 0
          ? []
          : [
              {
                stage,
                issues: group.length,
                outcomes: countOutcomes(group),
                runsWithoutWorker: group.reduce((sum, issue) => sum + issue.runsWithoutWorker, 0),
                cost: totalCharges(sharedCharges(group.map(({ charges }) => charges)))
              }
            ]
      }),
      quality: {
        delivered: delivered.length,
        checks: { passed: 0, failed: 0, unknown: 0, ...countBy(delivered.map((i) => i.checks)) },
        review: { passed: 0, failed: 0, unknown: 0, ...countBy(delivered.map((i) => i.review)) },
        problems: countBy<ProblemFact>(delivered.flatMap(({ problems }) => problems)),
        laterProblems: issues.filter(({ laterProblem }) => laterProblem).length
      },
      extraCharges: Object.entries(
        countBy(deliveryCharges.filter(({ kind }) => kind !== 'run').map(({ kind }) => kind))
      ).map(([kind, count]) => ({
        kind,
        count,
        cost: totalCharges(deliveryCharges.filter((charge) => charge.kind === kind))
      })),
      experiments: {
        count: experimentCharges.length,
        cost: totalCharges(experimentCharges),
        allocated:
          rule.allocateExperiments && experimentCharges.length > 0
            ? withExtra(experimentCharges.map(({ cost }) => cost))
            : null
      },
      human: {
        ...human,
        withLabour: human.cost
          ? withExtra([
              {
                ...human.cost,
                quality: human.missing > 0 ? ('partial' as const) : ('estimated' as const)
              }
            ])
          : null
      },
      later: {
        runs: issues.reduce((sum, issue) => sum + issue.laterRuns, 0),
        cost: totalCharges(sharedCharges(issues.map(({ laterCharges }) => laterCharges)))
      },
      elsewhere: spendElsewhere(records, attribution, runs, all, issues, cohort),
      byRevision: {
        count: byRevision.count,
        groups: byRevision.groups.map((group) => {
          const run = group.key === null ? undefined : names.get(group.key)
          return {
            ...group,
            pipelineName: run?.pipelineName ?? null,
            revision: run?.definition.revision ?? null,
            digest: run?.definition.digest ?? null
          }
        })
      },
      byTaskClass: breakdown(issues, rule, ({ taskClass }) => taskClass),
      byRisk: breakdown(issues, rule, ({ risk }) => risk)
    }
  }
}
export type OutcomeReport = ReturnType<typeof buildOutcomeReport>['report']
