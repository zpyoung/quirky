import type { LoopRaceView, RaceState } from '../../shared/fork-loops/loop-race'
import { isCompleteQuality, type BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import { MICROS_PER_DOLLAR } from '../../shared/fork-loops/loop-budget-terms'
import { operationCost, raceSpending } from './loop-budget-accounting'
import { gainOf, raceModesOf } from './loop-race-judgement'
import type { StoredRace, StoredRaceWorker, StoredRaceWorkspace } from './loop-race-records'

type RaceRows = {
  workers: readonly StoredRaceWorker[]
  workspaces: readonly StoredRaceWorkspace[]
  /** Checkpoints of results whose files are kept. */
  saved: number[]
}

/** What racing cost; null while the cost of any of it is unknown. */
function spentUsd(budget: BudgetState, race: StoredRace): number | null {
  const { micros, quality } = raceSpending(budget, race, { hasReviews: false })
  return micros !== null && isCompleteQuality(quality) ? micros / MICROS_PER_DOLLAR : null
}

const UNUSED: ReadonlySet<RaceState> = new Set(['kept', 'cancelled', 'failed'])

export function raceView(
  race: StoredRace,
  rows: RaceRows,
  /** The race that this one repeats. */
  first: { race: StoredRace; workers: readonly StoredRaceWorker[] } | null,
  budget: BudgetState,
  now: number
): LoopRaceView {
  const { start, report } = race
  const selected = UNUSED.has(race.state) ? null : race.selected
  const spent = spentUsd(budget, race)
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
    selected,
    selectionReason: report?.reason ?? null,
    alternatives: (report?.offered ?? []).filter((seq) => seq !== selected),
    saved: rows.saved,
    gain: gainOf(race, rows.workers, selected, {
      usd: spent,
      elapsedMs: (race.endedAt ?? now) - race.createdAt
    }),
    modes:
      first &&
      raceModesOf(
        { ...first, spentUsd: spentUsd(budget, first.race) },
        { race, workers: rows.workers, spentUsd: spent }
      ),
    createdAt: race.createdAt,
    deadlineAt: race.deadlineAt,
    endedAt: race.endedAt,
    retained: rows.workspaces.flatMap(({ state, path, keptReason }) =>
      state === 'kept' && path !== null ? [{ path, reason: keptReason ?? 'unknown' }] : []
    )
  }
}
