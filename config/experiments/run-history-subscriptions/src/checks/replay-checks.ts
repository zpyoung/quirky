import { isDeepStrictEqual } from 'node:util'
import type { CreateArm, RunReads, RunView } from '../arms/subscription-arm.ts'
import { replayWorkload, type ReplayEnd, type ReplayMeasurement } from '../simulation/replay.ts'
import type { CommittedRunStore, RunChange } from '../workload/committed-run-store.ts'
import { PROJECT_A, PROJECT_B, type RunHistoryWorkload } from '../workload/run-history-workload.ts'

export type Check = { name: string; passed: boolean; detail: string }

const check = (name: string, problems: string[]): Check => ({
  name,
  passed: problems.length === 0,
  detail: problems.slice(0, 5).join('; ')
})

const overWire = (view: RunView): RunView => JSON.parse(JSON.stringify(view))

export function authoritativeView(
  reads: RunReads,
  projectKey: string,
  selectedRunId: string
): RunView {
  const runs: RunView['runs'] = {}
  let cursor: string | null = null
  do {
    const page = reads.listPage(projectKey, cursor)
    for (const run of page.runs) {
      runs[run.runId] = run
    }
    cursor = page.cursor
  } while (cursor !== null)
  return overWire({ runs, detail: reads.detail(projectKey, selectedRunId) })
}

/** An arm that follows one run promises the rest of the list only as it was when it was read. */
export function viewProblem(
  view: RunView,
  truth: RunView,
  followsVisibleRun: boolean | undefined
): string | null {
  const shown = overWire(view)
  if (!isDeepStrictEqual(shown.detail, truth.detail)) {
    return 'shows another state of its run'
  }
  const rows = ({ runs }: RunView) => (followsVisibleRun ? Object.keys(runs).sort() : runs)
  return isDeepStrictEqual(rows(shown), rows(truth)) ? null : 'shows another list'
}

function storeMismatches(workload: RunHistoryWorkload, store: CommittedRunStore): string[] {
  return Object.entries(workload.expected).flatMap(([projectKey, expected]) => {
    const { runs } = authoritativeView(store, projectKey, Object.keys(expected)[0])
    if (Object.keys(runs).length !== Object.keys(expected).length) {
      return [`${projectKey} lists ${Object.keys(runs).length} runs`]
    }
    return Object.entries(expected).flatMap(([runId, tally]) => {
      const run = runs[runId]
      const actual = run && {
        status: run.status,
        revision: run.revision,
        currentStageId: run.currentStageId,
        updatedAt: run.updatedAt,
        costMicros: run.cost.micros
      }
      return isDeepStrictEqual(actual, tally) ? [] : [`${runId} is ${JSON.stringify(actual)}`]
    })
  })
}

function viewMismatches({ arm, store, records }: ReplayEnd): string[] {
  const views = new Map<string, RunView>()
  return records
    .filter((record) => record.definition.observerId !== 'revoked')
    .flatMap(({ definition, observer }) => {
      const { projectKey, selectedRunId, observerId } = definition
      const truth = views.get(projectKey) ?? authoritativeView(store, projectKey, selectedRunId)
      views.set(projectKey, truth)
      const problem = viewProblem(observer.view(), truth, arm.followsVisibleRun)
      return problem ? [`${observerId} ${problem}`] : []
    })
}

function ledgerProblems({ store, stageCommits }: ReplayEnd): string[] {
  return [PROJECT_A, PROJECT_B].flatMap((projectKey) => {
    const committed = stageCommits
      .filter((commit) => commit.projectKey === projectKey)
      .map((commit) => `${commit.runId}@${commit.revision}:${commit.status}`)
    const replayed: RunChange[] = []
    let cursor: string | null = null
    do {
      const page = store.changesAfter(projectKey, cursor)
      replayed.push(...page.events)
      cursor = page.cursor
    } while (cursor !== null)
    const events = replayed.map((event) => `${event.runId}@${event.revision}:${event.status}`)
    return isDeepStrictEqual(events, committed)
      ? []
      : [`${projectKey} replayed ${events.length} of ${committed.length} changes`]
  })
}

function expiredCursorProblems({ store }: ReplayEnd): string[] {
  try {
    store.changesAfter(PROJECT_A, 're_expired')
    return ['an unknown cursor was accepted']
  } catch (error) {
    return error instanceof Error && error.message === 'cursor_expired' ? [] : [String(error)]
  }
}

function isolationProblems({ records }: ReplayEnd): string[] {
  return records.flatMap(({ definition, observer, leaked, sendsAfterClose }) => [
    ...(leaked ? [`${definition.observerId} received ${leaked}`] : []),
    ...(sendsAfterClose > 0 ? [`${definition.observerId} was sent to after it closed`] : []),
    ...(definition.observerId === 'revoked' && Object.keys(observer.view().runs).length > 0
      ? ['the revoked observer kept its view']
      : [])
  ])
}

function recoveryProblems({ records }: ReplayEnd): string[] {
  return records.flatMap(({ definition, measurement }) =>
    definition.observerId.startsWith('phone-') && measurement.reconnectMs === null
      ? [`${definition.observerId} never caught up`]
      : []
  )
}

/** One full replay with every gate on. */
export async function checkReplay(
  workload: RunHistoryWorkload,
  createArm: CreateArm
): Promise<{ checks: Check[]; measurement: ReplayMeasurement; deepestQueue: number }> {
  const checks: Check[] = []
  let deepestQueue = 0
  const measurement = await replayWorkload(workload, createArm, {
    checked: true,
    finished: (end) => {
      deepestQueue = end.deepestQueue
      checks.push(
        check('store matches the generator tally', storeMismatches(workload, end.store)),
        check('observers end on the final state', viewMismatches(end)),
        check('projects stay isolated', isolationProblems(end)),
        check('dropped observers recover', recoveryProblems(end)),
        check('change ledger is complete and ordered', ledgerProblems(end)),
        check('change ledger refuses an expired cursor', expiredCursorProblems(end)),
        check(
          'queues stay bounded',
          end.deepestQueue <= end.arm.queueLimit
            ? []
            : [`${end.deepestQueue} queued, limit ${end.arm.queueLimit}`]
        )
      )
    }
  })
  checks.push(
    check(
      'closing leaves no subscription',
      measurement.leakedSubscriptions === 0 ? [] : [`${measurement.leakedSubscriptions} left`]
    ),
    check(
      'closing leaves no timer',
      measurement.leakedTimers === 0 ? [] : [`${measurement.leakedTimers} left`]
    )
  )
  return { checks, measurement, deepestQueue }
}
