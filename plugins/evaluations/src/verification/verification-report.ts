import type { IssueOutcome } from '../outcomes/issue-outcomes'
import {
  costPerSuccess,
  sharedCharges,
  type CostPerSuccess,
  type OutcomeReport
} from '../outcomes/outcome-report'
import type { OutcomeObservation } from '../outcomes/outcome-rows'
import { median, type CostTotal } from '../overview/run-overview'
import type { ProviderStage } from '../pipeline-run-client'
import {
  attributeDefects,
  type ConfirmedDefect,
  type DefectAttribution,
  type MissReason,
  type ObjectionState
} from './defect-attribution'
import { estimateShare } from './share-interval'
import type { RunRead, VerificationRecords } from './verification-ledger'
import {
  addTimes,
  repairCharges,
  repairOf,
  sessionCharges,
  splitSpend,
  totalOf,
  waitingTime,
  type SessionCharges
} from './verification-spend'
import {
  verificationHistory,
  type Detector,
  type ObservedTrouble,
  type RunVerification,
  type VerificationHistory,
  type Visit
} from './verification-visits'

// Together these keep an answer small enough for a phone.
const COHORT_LIMIT = 8
const DETECTOR_LIMIT = 8

export type VerificationEvidence = {
  records: VerificationRecords
  observations: readonly OutcomeObservation[]
  stagesOf: (runId: string) => readonly ProviderStage[]
}
const OPEN_REASONS: ReadonlySet<MissReason> = new Set([
  'presence-unknown',
  'eligibility-unknown',
  'finding-undecided',
  'verdict-unknown'
])
/** A catch happened before the work was handed over, so a check of the pipeline could have made it. */
const isCatch = ({ detectors }: ConfirmedDefect) =>
  detectors.some(({ kind }) => kind === 'review' || kind === 'check')

function push<T>(map: Map<string, T[]>, key: string, item: T): void {
  const known = map.get(key)
  if (known) {
    known.push(item)
  } else {
    map.set(key, [item])
  }
}

/** Everything that looked at the given issues, with each shared run once. */
export function historyOf(
  issues: readonly IssueOutcome[],
  { records, observations, stagesOf }: VerificationEvidence
): VerificationHistory {
  const issuesOf = new Map<string, string[]>()
  for (const issue of issues) {
    push(issuesOf, `issue\0${issue.key}`, issue.key)
    for (const { runId } of issue.runs) {
      push(issuesOf, `run\0${runId}`, issue.key)
    }
    for (const pr of issue.pullRequests) {
      push(issuesOf, `pull-request\0${pr.key}`, issue.key)
    }
  }
  const recordsOf = new Map<string, VerificationRecords['records'][number]['record'][]>()
  for (const { runId, record } of records.records) {
    push(recordsOf, runId, record)
  }
  const runs = new Map(issues.flatMap((issue) => issue.runs.map((run) => [run.runId, run])))
  const coverageOf = new Map(records.reads.map(({ runId, coverage }) => [runId, coverage]))
  const delivered = new Set(
    issues.flatMap(({ key, deliveredAt }) => (deliveredAt === null ? [] : [key]))
  )
  return verificationHistory(
    [...runs.values()].map(({ runId, status }): RunVerification => {
      const found = recordsOf.get(runId) ?? []
      return {
        runId,
        issues: issuesOf.get(`run\0${runId}`) ?? [],
        isRunning: status === 'running',
        // One review that can't be read leaves all of them out.
        reviewsKnown:
          coverageOf.get(runId) === 'complete' || found.some(({ record }) => record === 'review'),
        stages: stagesOf(runId),
        records: found
      }
    }),
    observations.flatMap((observation): ObservedTrouble[] => {
      const { subject, fact } = observation
      const about = issuesOf.get(`${subject.kind}\0${subject.key}`) ?? []
      // As in the outcomes report, nothing can go wrong with work that was never delivered.
      const counted = fact === 'checks' ? about : about.filter((key) => delivered.has(key))
      return counted.length === 0 ? [] : [{ observation, issues: counted }]
    })
  )
}

function countStates(objections: DefectAttribution['objections']) {
  const counts: Record<ObjectionState, number> = {
    defect: 0,
    'false-alarm': 0,
    disputed: 0,
    flaky: 0,
    unresolved: 0
  }
  for (const { state } of objections) {
    counts[state] += 1
  }
  return counts
}

/** A session that looked at several members was still one session. */
function workerTime(visits: readonly Visit[]) {
  const sessions = new Map<string, number | null>()
  for (const { detector, chargeIds, key, elapsedMs } of visits) {
    if (detector.kind === 'review') {
      const session = chargeIds[0] ?? key
      const known = sessions.get(session) ?? null
      sessions.set(session, elapsedMs === null ? known : Math.max(known ?? 0, elapsedMs))
    }
  }
  return addTimes([...sessions.values()])
}
const runnerTime = (visits: readonly Visit[]) =>
  addTimes(
    visits.flatMap(({ detector, runnerMs }) => (detector.kind === 'check' ? [runnerMs] : []))
  )

function measureDefects({ objections, defects }: DefectAttribution) {
  const shared = defects.filter(({ detectors }) => detectors.length > 1).length
  const first = (kind: Detector['kind']) =>
    defects.filter(({ firstBy }) => firstBy[0]?.kind === kind).length
  const has = (defect: ConfirmedDefect, matches: (reason: MissReason) => boolean) =>
    defect.earlier.some(({ reason }) => matches(reason))
  const missed = defects.filter((defect) => has(defect, (reason) => reason === 'missed'))
  return {
    distinct: defects.length,
    caught: defects.filter(isCatch).length,
    /** Each detector once for each defect, however often it repeated it. */
    detections: defects.reduce((sum, { detectors }) => sum + detectors.length, 0),
    reports: defects.reduce(
      (sum, defect) =>
        sum + defect.objections.reduce((all, { reports }) => all + reports.length, 0),
      0
    ),
    shared,
    exclusive: defects.length - shared,
    firstFound: {
      review: first('review'),
      check: first('check'),
      'pull-request': first('pull-request'),
      delivery: first('delivery')
    },
    missed: estimateShare({ count: missed.length, of: defects.length }),
    /** An earlier look could still turn out to be a miss once someone decides. */
    missesUndecided: defects.filter(
      (defect) => !missed.includes(defect) && has(defect, (reason) => OPEN_REASONS.has(reason))
    ).length,
    objections: { total: objections.length, ...countStates(objections) }
  }
}

function measureDetectors(
  { visits, objections, defects }: DefectAttribution,
  costs: SessionCharges['costs']
) {
  const detectors = new Map(
    [...visits, ...objections].map(({ detector }) => [detector.key, detector])
  )
  return [...detectors.values()].map((detector) => {
    const mine = visits.filter((visit) => visit.detector.key === detector.key)
    const caught = defects.filter((defect) =>
      defect.detectors.some(({ key }) => key === detector.key)
    )
    const looks = (matches: (reason: MissReason) => boolean) =>
      defects.filter((defect) =>
        defect.earlier.some(
          ({ visit, reason }) => visit.detector.key === detector.key && matches(reason)
        )
      )
    const missed = looks((reason) => reason === 'missed')
    const raised = countStates(objections.filter((item) => item.detector.key === detector.key))
    const outcome = (name: Visit['outcome']) =>
      mine.filter((visit) => visit.outcome === name).length
    const spend =
      detector.kind === 'review'
        ? totalOf(
            mine.flatMap(({ chargeIds }) => chargeIds),
            costs
          )
        : null
    return {
      ...detector,
      visits: {
        total: mine.length,
        passed: outcome('passed'),
        failed: outcome('failed'),
        timedOut: outcome('timed-out'),
        noVerdict: outcome('no-verdict'),
        unmatched: outcome('unmatched'),
        unknown: outcome('unknown'),
        notRun: outcome('not-run'),
        running: outcome('running')
      },
      caught: caught.length,
      exclusive: caught.filter((defect) => defect.detectors.length === 1).length,
      shared: caught.filter((defect) => defect.detectors.length > 1).length,
      first: caught.filter(({ firstBy }) => firstBy.some(({ key }) => key === detector.key)).length,
      missed: missed.length,
      missesUndecided: looks((reason) => OPEN_REASONS.has(reason)).filter(
        (defect) => !missed.includes(defect)
      ).length,
      /** Of the defects it caught or should have caught before anyone else did. */
      recall: estimateShare({
        count: caught.filter((defect) => !missed.includes(defect)).length,
        of: new Set([...caught, ...missed]).size
      }),
      /** Of its objections that someone settled. */
      precision: estimateShare({
        count: raised.defect,
        of: raised.defect + raised['false-alarm']
      }),
      objections: raised,
      time: detector.kind === 'review' ? workerTime(mine) : runnerTime(mine),
      spend,
      perCatch:
        spend === null ? null : perCatch(spend, caught.length, raised.unresolved + raised.disputed)
    }
  })
}

/** Without a confirmed defect there is no cost per catch, which isn't the same as a free one. */
function perCatch(cost: CostTotal, caught: number, undecided: number): CostPerSuccess {
  return costPerSuccess(cost, { confirmed: caught, failed: 0, pending: 0, unknown: undecided })
}

function measureRepairs(
  attribution: DefectAttribution,
  charges: SessionCharges,
  issues: readonly IssueOutcome[]
) {
  const repairs = attribution.defects.flatMap((defect) => {
    const repair = repairOf(defect, attribution.visits, charges)
    return repair ? [{ defect, repair }] : []
  })
  const withState = (state: 'verified' | 'unchecked' | 'open') =>
    repairs.filter(({ repair }) => repair.state === state)
  const caught = new Set(
    repairs.flatMap(({ defect }) => defect.objections.flatMap((o) => o.issues))
  )
  const corrected = issues.filter(({ key }) => caught.has(key))
  const chargeIds = repairs.flatMap(({ repair }) => repair.chargeIds)
  return {
    defects: repairs.length,
    verified: withState('verified').length,
    unchecked: withState('unchecked').length,
    open: withState('open').length,
    medianMs: median(withState('verified').flatMap(({ repair }) => repair.ms ?? [])),
    /** Null when nobody recorded any work, which isn't a free repair. */
    cost: chargeIds.length === 0 ? null : totalOf(chargeIds, charges.costs),
    issues: corrected.length,
    succeeded: estimateShare({
      count: corrected.filter(({ state }) => state === 'confirmed').length,
      of: corrected.filter(({ state }) => state === 'confirmed' || state === 'failed').length
    })
  }
}

function measure(
  issues: readonly IssueOutcome[],
  evidence: VerificationEvidence,
  charges: SessionCharges
) {
  const attribution = attributeDefects(historyOf(issues, evidence), evidence.records.statements)
  const spend = splitSpend(
    sharedCharges(issues.map((issue) => issue.charges)),
    evidence.stagesOf,
    repairCharges(attribution.visits, charges)
  )
  const defects = measureDefects(attribution)
  const { unresolved, disputed } = defects.objections
  return {
    attribution,
    measures: {
      issues: issues.length,
      defects,
      spend,
      perCatch: perCatch(spend.verification, defects.caught, unresolved + disputed),
      time: {
        workers: workerTime(attribution.visits),
        runners: runnerTime(attribution.visits),
        waiting: waitingTime(attribution.visits.filter(({ outcome }) => outcome !== 'running'))
      },
      repair: measureRepairs(attribution, charges, issues)
    }
  }
}

/** Where the work ran. Results from a folder or another host don't compare with the rest. */
function environmentOf(issue: IssueOutcome, reads: ReadonlyMap<string, RunRead>): string {
  const places = new Set(
    issue.runs.flatMap(({ runId }) =>
      (reads.get(runId)?.members ?? []).map(
        ({ kind, host }) => `${kind}-${host === 'local' ? 'local' : 'remote'}`
      )
    )
  )
  const [place] = places
  return places.size > 1 ? 'mixed' : (place ?? 'unknown')
}

/** What each check and reviewer found, missed and cost, for issues that can be compared. */
export function buildVerificationReport(
  issues: readonly IssueOutcome[],
  delivery: OutcomeReport,
  evidence: VerificationEvidence
) {
  const reads = new Map(evidence.records.reads.map((read) => [read.runId, read]))
  const runIds = [...new Set(issues.flatMap((issue) => issue.runs.map(({ runId }) => runId)))]
  const wanted = new Set(runIds)
  const charges = sessionCharges(
    runIds.flatMap((runId) => [...evidence.stagesOf(runId)]),
    evidence.records.records.flatMap(({ runId, record }) => (wanted.has(runId) ? [record] : []))
  )
  const whole = measure(issues, evidence, charges)
  const cohorts = new Map<string, IssueOutcome[]>()
  for (const issue of issues) {
    const environment = environmentOf(issue, reads)
    push(cohorts, JSON.stringify([issue.taskClass, issue.risk, environment]), issue)
  }
  const coverage = (state: RunRead['coverage']) =>
    runIds.filter((runId) => reads.get(runId)?.coverage === state).length
  return {
    attribution: whole.attribution,
    report: {
      ...whole.measures,
      /** The same delivery cost as in the outcomes report. The parts of `spend` add up to it. */
      cost: delivery.measures.cost,
      laterCost: delivery.later.cost,
      human: { minutes: delivery.human.minutes, missing: delivery.human.missing },
      experiments: delivery.experiments,
      coverage: {
        runs: runIds.length,
        complete: coverage('complete'),
        partial: coverage('partial')
      },
      cohorts: {
        count: cohorts.size,
        groups: [...cohorts.values()]
          .sort((a, b) => b.length - a.length)
          .slice(0, COHORT_LIMIT)
          .map((group) => {
            const { attribution, measures } = measure(group, evidence, charges)
            const detectors = measureDetectors(attribution, charges.costs).sort(
              (a, b) => b.caught - a.caught || b.visits.total - a.visits.total
            )
            return {
              taskClass: group[0]?.taskClass ?? null,
              risk: group[0]?.risk ?? null,
              environment: group[0] ? environmentOf(group[0], reads) : 'unknown',
              issues: measures.issues,
              distinct: measures.defects.distinct,
              missed: measures.defects.missed,
              verification: measures.spend.verification,
              perCatch: measures.perCatch,
              detectors: detectors.slice(0, DETECTOR_LIMIT),
              detectorCount: detectors.length
            }
          })
      }
    }
  }
}
export type VerificationReport = ReturnType<typeof buildVerificationReport>['report']
