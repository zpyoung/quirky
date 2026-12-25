import type { LoopRaceView, RaceState } from '../../shared/fork-loops/loop-race'
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import { operationCost } from './loop-budget-accounting'
import { gainOf, raceModesOf } from './loop-race-judgement'
import type { StoredRace, StoredRaceWorker, StoredRaceWorkspace } from './loop-race-records'

type RaceRows = {
  workers: readonly StoredRaceWorker[]
  workspaces: readonly StoredRaceWorkspace[]
  /** Checkpoints of results whose files are kept. */
  saved: number[]
}

/** What the race's workers cost together; null as soon as nobody knows all of it for one of them. */
function spentUsd(budget: BudgetState, workers: readonly StoredRaceWorker[]): number | null {
  return workers.reduce<number | null>((sum, { opId }) => {
    const { usd, quality } = operationCost(budget, opId)
    const isWhole = usd !== null && quality !== 'partial' && quality !== 'unavailable'
    return sum === null || !isWhole ? null : sum + usd
  }, 0)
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
  const spent = spentUsd(budget, rows.workers)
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
        { ...first, spentUsd: spentUsd(budget, first.workers) },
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
