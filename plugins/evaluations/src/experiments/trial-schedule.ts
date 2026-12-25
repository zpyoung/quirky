import { canonicalDigest } from '../evidence/canonical-digest'
import { experimentArms, type FrozenPlan } from './experiment-plan'

export type PlannedTrial = {
  operationId: string
  blockId: string
  armId: string
  caseId: string
  repeat: number
  ordinal: number
}

type Schedule = { trials: readonly PlannedTrial[]; byId: ReadonlyMap<string, PlannedTrial> }

// every ledger event needs the schedule, and hashing it each time grows with its square
const schedules = new WeakMap<FrozenPlan, Schedule>()

const shortDigest = (kind: string, value: unknown): string =>
  canonicalDigest(kind, value).slice(0, 40)

function inSeededOrder<Item>(items: readonly Item[], digestOf: (item: Item) => string): Item[] {
  return items
    .map((item) => ({ item, key: digestOf(item) }))
    .sort((left, right) => (left.key < right.key ? -1 : 1))
    .map(({ item }) => item)
}

function schedule(frozen: FrozenPlan): Schedule {
  const known = schedules.get(frozen)
  if (known) {
    return known
  }
  const { plan, digest } = frozen
  const blocks = plan.cases.flatMap(({ caseId }) =>
    Array.from({ length: plan.repetitions }, (_, index) => ({ caseId, repeat: index + 1 }))
  )
  const trials = inSeededOrder(blocks, ({ caseId, repeat }) =>
    canonicalDigest('trial-block-order', [plan.seed, caseId, repeat])
  )
    .flatMap(({ caseId, repeat }) =>
      inSeededOrder(experimentArms(plan), ({ armId }) =>
        canonicalDigest('trial-arm-order', [plan.seed, caseId, repeat, armId])
      ).map(({ armId }) => ({
        operationId: `trial_${shortDigest('trial', [digest, armId, caseId, repeat])}`,
        blockId: `block_${shortDigest('trial-block', [digest, caseId, repeat])}`,
        armId,
        caseId,
        repeat
      }))
    )
    .map((trial, ordinal) => ({ ...trial, ordinal }))
  const built = { trials, byId: new Map(trials.map((trial) => [trial.operationId, trial])) }
  schedules.set(frozen, built)
  return built
}

/** A block is one case and repeat with every arm. Same plan, same order and IDs. */
export function buildTrialSchedule(frozen: FrozenPlan): readonly PlannedTrial[] {
  return schedule(frozen).trials
}

export function plannedTrial(frozen: FrozenPlan, operationId: string): PlannedTrial | null {
  return schedule(frozen).byId.get(operationId) ?? null
}
