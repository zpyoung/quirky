import type { LoopRaceView } from '../../shared/fork-loops/loop-race'
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import { operationCost } from './loop-budget-accounting'
import { gainOf } from './loop-race-judgement'
import type { StoredRace, StoredRaceWorker, StoredRaceWorkspace } from './loop-race-records'

/** What the race's workers cost together; null as soon as nobody knows for one of them. */
function spentUsd(costs: readonly { usd: number | null }[]): number | null {
  return costs.reduce<number | null>(
    (sum, { usd }) => (sum === null || usd === null ? null : sum + usd),
    0
  )
}

export function raceView(
  race: StoredRace,
  rows: { workers: readonly StoredRaceWorker[]; workspaces: readonly StoredRaceWorkspace[] },
  budget: BudgetState,
  now: number
): LoopRaceView {
  const { start, report } = race
  const workers = rows.workers.map((worker) => ({
    lane: worker.lane,
    wave: worker.wave,
    opId: worker.opId,
    state: worker.state,
    reason: worker.reason,
    asked: worker.asked,
    ran: worker.ran,
    parent: worker.parentSeq,
    candidate: worker.candidateSeq,
    duplicateOf: worker.duplicateOf,
    measured: worker.measured,
    standing:
      worker.candidateSeq === null
        ? null
        : (report?.standings[worker.candidateSeq]?.standing ?? null),
    startedAt: worker.startedAt,
    endedAt: worker.endedAt,
    activeMs: worker.activeMs,
    cost: operationCost(budget, worker.opId)
  }))
  return {
    id: race.id,
    loopId: race.loopId,
    revision: race.revision,
    state: race.state,
    reason: race.reason,
    purpose: race.purpose,
    trigger: race.trigger,
    compareWith: race.compareWith,
    config: race.config,
    start: start && { checkpoint: start.checkpoint, measured: race.startMeasured },
    workers,
    selected: race.selected,
    selectionReason: report?.reason ?? null,
    alternatives: report?.alternatives ?? [],
    gain: gainOf(race, rows.workers, {
      usd: spentUsd(workers.map(({ cost }) => cost)),
      elapsedMs: (race.endedAt ?? now) - race.createdAt
    }),
    createdAt: race.createdAt,
    deadlineAt: race.deadlineAt,
    endedAt: race.endedAt,
    retained: rows.workspaces.flatMap(({ state, path, keptReason }) =>
      state === 'kept' && path !== null ? [{ path, reason: keptReason ?? 'unknown' }] : []
    )
  }
}
