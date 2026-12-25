import type { RechecksReportResult } from '../contracts/pipelines-rechecks-v1'
import { knownValue, type CheckRecord, type ReviewRecord } from '../contracts/replay-records-v2'
import { pipelineUsesRechecks } from '../domain/pipeline-schema'
import type { PipelineRunRecord } from '../engine/run-state'
import type { PipelineRunStore } from '../engine/run-store'
import { rollupUsageCosts, type StageSessionUse } from '../history/usage-cost-rollup'
import { recheckRecords, repairStrategy, strategyByAttempt } from './recheck-records'
import { chargeId } from './stage-records'

const NEWEST_RUNS = 100

type StrategyReport = RechecksReportResult['strategies'][number]
type PolicyReport = RechecksReportResult['policy']['on']
type Tally = Omit<StrategyReport, 'strategy' | 'reviews'> & {
  reviews: Omit<StrategyReport['reviews'], 'cost'>
  charges: Set<string>
  /** Reviews nobody can tell the session of, so their cost is missing from the total. */
  uncharged: StageSessionUse[]
}

const noRuns = (): PolicyReport => ({
  runs: 0,
  ownerQuestions: 0,
  acceptedUnchecked: 0,
  regressionsFound: 0
})

const emptyTally = (): Tally => ({
  checks: { count: 0, passed: 0, failed: 0, runnerMs: 0, untimed: 0 },
  rechecks: { passed: 0, failed: 0, unavailable: 0, discarded: 0, interrupted: 0, reused: 0 },
  reviews: { count: 0, passed: 0, failed: 0 },
  charges: new Set(),
  uncharged: []
})

function addCheck({ checks }: Tally, { outcome, runnerMs }: CheckRecord): void {
  const time = knownValue(runnerMs)
  checks.count += 1
  checks.passed += outcome === 'passed' ? 1 : 0
  checks.failed += outcome === 'failed' ? 1 : 0
  checks.runnerMs += time ?? 0
  checks.untimed += time === null ? 1 : 0
}

function addReview(
  { reviews, charges, uncharged }: Tally,
  { key, stageId, outcome, chargeIds }: ReviewRecord,
  runId: string
): void {
  const known = knownValue(chargeIds)
  reviews.count += 1
  reviews[outcome] += 1
  known?.forEach((charge) => charges.add(charge))
  if (known === null) {
    uncharged.push({ runId, stageId, sessionId: key, startedMs: 0 })
  }
}

/** An agent that was kept, or never left, has no new attempt to show for its repair. */
function strategyOf(
  record: CheckRecord | ReviewRecord,
  previous: CheckRecord | ReviewRecord | undefined,
  strategies: ReadonlyMap<string, string>
): string | null {
  if (record.repairs.length > 0) {
    return repairStrategy(record.repairs, strategies)
  }
  const [from, to] = [previous?.commit, record.commit].map((commit) => commit && knownValue(commit))
  return previous?.outcome === 'failed' && from && to && from !== to ? 'continue' : null
}

function addOwnerAnswers(report: PolicyReport, run: PipelineRunRecord): void {
  const asked = Object.values(run.stages)
    .flatMap(({ decisions }) => decisions)
    .filter(({ covers }) => covers?.length)
  report.runs += 1
  report.ownerQuestions += asked.length
  report.acceptedUnchecked += asked.filter(
    ({ state, optionId, notApplied }) =>
      state === 'settled' && !notApplied && (optionId === 'approve' || optionId === 'accept')
  ).length
}

/**
 * What repeating checks and reviews took, by what the repairing agent had inherited, over runs with
 * and without the policy.
 */
export function recheckReport(
  runs: PipelineRunStore,
  projectKey: string,
  runIds?: readonly string[]
): RechecksReportResult {
  const listed = runIds ? null : runs.history.listRuns(projectKey, { limit: NEWEST_RUNS })
  const wanted = [...new Set(runIds ?? listed?.runs.map(({ runId }) => runId) ?? [])]
  const tallies = new Map<string, Tally>()
  const tallyOf = (strategy: string) => {
    const tally = tallies.get(strategy) ?? emptyTally()
    tallies.set(strategy, tally)
    return tally
  }
  const policy = { on: noRuns(), off: noRuns() }
  let isPartial = listed?.cursor !== undefined && listed.cursor !== null

  for (const runId of wanted) {
    const run = runs.getRun(projectKey, runId)
    if (!run) {
      isPartial = true
      continue
    }
    runs.replay.recordHistorical(run)
    const evidence = runs.replay.ledger.records(projectKey, runId)
    const strategies = strategyByAttempt(evidence)
    const rechecks = recheckRecords(run, evidence)
    const strategyOfCheck = new Map(
      rechecks.flatMap(({ outcome, checkKey, strategy }) =>
        checkKey && outcome !== 'reused' ? [[checkKey, strategy] as const] : []
      )
    )
    const report = pipelineUsesRechecks(run.definition) ? policy.on : policy.off
    addOwnerAnswers(report, run)
    for (const { outcome, strategy } of rechecks) {
      if (outcome !== 'running') {
        tallyOf(strategy).rechecks[outcome] += 1
      }
      report.regressionsFound += outcome === 'failed' ? 1 : 0
    }
    const visits = new Map(
      evidence.flatMap((record) =>
        record.record === 'check' || record.record === 'review'
          ? [[record.key, record] as const]
          : []
      )
    )
    for (const record of evidence) {
      isPartial ||= record.record === 'unreadable'
      if ((record.record !== 'check' && record.record !== 'review') || record.retryOf === null) {
        continue
      }
      const strategy =
        strategyOfCheck.get(record.key) ??
        strategyOf(record, visits.get(record.retryOf), strategies)
      if (!strategy) {
        continue
      }
      const tally = tallyOf(strategy)
      if (record.record === 'review') {
        addReview(tally, record, runId)
      } else if (!record.detector.id.endsWith(':reviewer')) {
        addCheck(tally, record)
      }
    }
  }

  const { costs, uses } = runs.history.usage.runCosts(projectKey, wanted)
  return {
    strategies: [...tallies]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .slice(0, 32)
      .map(([strategy, { charges, uncharged, ...tally }]) => {
        const isCharged = (use: { runId: string; stageId: string; sessionId: string }) =>
          charges.has(chargeId(use.runId, use.stageId, use.sessionId))
        return {
          strategy,
          ...tally,
          reviews: {
            ...tally.reviews,
            cost: rollupUsageCosts(costs.filter(isCharged), [
              ...uses.filter(isCharged),
              ...uncharged
            ])
          }
        }
      }),
    policy,
    coverage: isPartial ? 'partial' : 'complete'
  }
}
