import {
  isTrajectoryUnknown,
  projectTrajectory,
  TRAJECTORY_REFERENCE_LIMIT,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { HeldDelivery, ShadowCost, ShadowSnapshot } from './shadow-snapshot'

type EventOf<T extends TrajectoryEvent['type']> = Extract<TrajectoryEvent, { type: T }>
type DeliveryOf<T extends TrajectoryEvent['type']> = Omit<HeldDelivery, 'event'> & {
  event: EventOf<T>
}

export type ShadowPrefixFacts = {
  /** The newest user steers no turn has followed yet, and a stop nothing has resumed since. */
  steers: string[]
  stops: string[]
  /** The newest parked tasks and pending checks, with where the log first held them. */
  openWaits: { id: string; first: number }[]
  /** Position of the last user steer, active or not. */
  steeredAt: number | null
  /** Position of the last host-observed pass of a check that had failed and hasn't since. */
  improvedAt: number | null
  /** The same for a check that had never passed before, which is what a loop counts as a gain. */
  gainedAt: number | null
  /** The event that ended the attempt or its run. */
  settledBy: string | null
  lastTurnCost: ShadowCost
}

function select<T extends TrajectoryEvent['type']>(
  deliveries: readonly HeldDelivery[],
  type: T
): DeliveryOf<T>[] {
  const isSelected = (event: TrajectoryEvent): event is EventOf<T> => event.type === type
  return deliveries.flatMap(({ event, ...place }) =>
    isSelected(event) ? [{ ...place, event }] : []
  )
}

/** An agent's own claim, or a status read from its output, isn't independent. */
export function isIndependent({ actor, provenance }: TrajectoryEvent): boolean {
  return actor.kind === 'host' && provenance.basis === 'observed'
}

function userInterventions(deliveries: readonly HeldDelivery[]) {
  return select(deliveries, 'intervention').filter(
    // An unnamed actor could be the user, whose word outranks the policy.
    ({ event }) => event.actor.kind === 'user' || event.actor.kind === 'unknown'
  )
}

function lastFollowedTurn(deliveries: readonly HeldDelivery[]): number {
  return (
    select(deliveries, 'settlement').findLast(
      ({ event }) =>
        event.target === 'turn' &&
        // A steer can cut its own turn short, so only a finished turn shows it was followed.
        (event.outcome === 'success' || event.outcome === 'failure')
    )?.first ?? -1
  )
}

function isResumedAfter(
  stop: DeliveryOf<'intervention'>,
  deliveries: readonly HeldDelivery[]
): boolean {
  const later = deliveries.filter(({ first }) => first > stop.first)
  const isResumedByUser = select(later, 'intervention').some(
    ({ event }) => event.actor.kind === 'user' && event.action !== 'deny'
  )
  if (isResumedByUser || select(later, 'launch').length > 0) {
    return true
  }
  const turnsBefore = new Set(
    deliveries.filter(({ first }) => first <= stop.first).map(({ event }) => event.scope.turn)
  )
  return (
    !isTrajectoryUnknown(stop.event.scope.turn) &&
    later.some(
      ({ event }) =>
        showsRootTurn(event) &&
        typeof event.scope.turn === 'string' &&
        !turnsBefore.has(event.scope.turn)
    )
  )
}

/** A child agent can go on after a stop, so its work doesn't show that the chat did. */
function showsRootTurn(event: TrajectoryEvent): boolean {
  return (
    event.actor.kind !== 'subagent' &&
    (event.type === 'usage' ||
      event.type === 'tool' ||
      (event.type === 'settlement' && event.target === 'turn'))
  )
}

function openWaits(deliveries: readonly HeldDelivery[]): ShadowPrefixFacts['openWaits'] {
  const latest = new Map<string, { id: string; first: number; open: boolean }>()
  for (const { event, first } of deliveries) {
    if (event.type === 'task') {
      latest.set(`task ${event.task}`, { id: event.id, first, open: event.phase === 'parked' })
    } else if (event.type === 'check') {
      latest.set(`check ${event.check}`, { id: event.id, first, open: event.status === 'pending' })
    }
  }
  return [...latest.values()].flatMap(({ id, first, open }) => (open ? [{ id, first }] : []))
}

type CheckPasses = Pick<ShadowPrefixFacts, 'improvedAt' | 'gainedAt'>

function lastPasses(deliveries: readonly HeldDelivery[]): CheckPasses {
  const none: CheckPasses = { improvedAt: null, gainedAt: null }
  const checks = new Map<string, CheckPasses & { hasFailed: boolean; hasPassed: boolean }>()
  for (const { position, event } of select(deliveries, 'check')) {
    const held = checks.get(event.check) ?? { ...none, hasFailed: false, hasPassed: false }
    if (event.status === 'failed') {
      checks.set(event.check, { ...held, ...none, hasFailed: true })
    } else if (event.status === 'passed' && isIndependent(event)) {
      checks.set(event.check, {
        ...held,
        ...(held.hasFailed
          ? { improvedAt: position, gainedAt: held.hasPassed ? null : position }
          : {}),
        hasFailed: false,
        hasPassed: true
      })
    }
  }
  const latest = (places: (number | null)[]) =>
    places.reduce((last, at) => (at !== null && at > (last ?? -1) ? at : last), null)
  const passes = [...checks.values()]
  return {
    improvedAt: latest(passes.map(({ improvedAt }) => improvedAt)),
    gainedAt: latest(passes.map(({ gainedAt }) => gainedAt))
  }
}

function unknownCost(reason: string): ShadowCost {
  return { tokens: { unknown: reason }, money: { unknown: reason } }
}

function totalTokens(usages: readonly EventOf<'usage'>[]): ShadowCost['tokens'] {
  let total = 0
  for (const { tokens } of usages) {
    // Input includes both cache counts and output includes reasoning.
    for (const count of [tokens.input, tokens.output]) {
      if (isTrajectoryUnknown(count)) {
        return count
      }
      total += count
    }
  }
  return Number.isSafeInteger(total) ? total : { unknown: 'out_of_range' }
}

function totalMoney(usages: readonly EventOf<'usage'>[]): ShadowCost['money'] {
  let total = 0
  let currency: string | null = null
  for (const { cost } of usages) {
    if (isTrajectoryUnknown(cost)) {
      return cost
    }
    if (cost.quality === 'partial') {
      return { unknown: 'partial_cost' }
    }
    if (currency !== null && cost.currency !== currency) {
      return { unknown: 'mixed_currencies' }
    }
    currency = cost.currency
    total += Number(cost.micros)
  }
  if (currency === null) {
    return { unknown: 'no_usage' }
  }
  return Number.isSafeInteger(total) && total >= 0
    ? { currency, micros: total }
    : { unknown: 'out_of_range' }
}

/** What the last settled turn used. One unreported part makes the sum unknown. */
function lastTurnCost(deliveries: readonly HeldDelivery[], mayBeMissing: boolean): ShadowCost {
  if (mayBeMissing) {
    return unknownCost('incomplete_prefix')
  }
  const turn = select(deliveries, 'settlement').findLast(({ event }) => event.target === 'turn')
    ?.event.scope.turn
  if (turn === undefined) {
    return unknownCost('no_settled_turn')
  }
  if (
    select(deliveries, 'child').some(
      ({ event: { scope } }) => scope.turn === turn || isTrajectoryUnknown(scope.turn)
    )
  ) {
    return unknownCost('child_usage_elsewhere')
  }
  const usages = new Map(select(deliveries, 'usage').map(({ event }) => [event.id, event]))
  const billed: EventOf<'usage'>[] = []
  for (const node of projectTrajectory([...usages.values()]).attempts.flatMap(
    ({ nodes }) => nodes
  )) {
    const [usage, repeated] = node.events.flatMap((id) => usages.get(id) ?? [])
    if (!usage || node.charge === 'replayed') {
      continue
    }
    if (isTrajectoryUnknown(usage.scope.turn)) {
      return unknownCost('unattributed_usage')
    }
    if (usage.scope.turn !== turn) {
      continue
    }
    if (repeated || node.charge !== 'new') {
      return unknownCost('unclear_charge')
    }
    billed.push(usage)
  }
  return billed.length > 0
    ? { tokens: totalTokens(billed), money: totalMoney(billed) }
    : unknownCost('no_usage')
}

function settledBy(
  settlements: readonly DeliveryOf<'settlement'>[],
  deliveries: readonly HeldDelivery[]
) {
  const launched = select(deliveries, 'launch').at(-1)?.first ?? -1
  return settlements.findLast(({ first }) => first > launched)?.event.id ?? null
}

/** Only what the current attempt's own events show, besides the end of its run. */
export function readPrefixFacts(
  { prefix, subject }: Pick<ShadowSnapshot, 'prefix' | 'subject'>,
  mayBeMissing: boolean
): ShadowPrefixFacts {
  const ofRun = [...prefix.deliveries].sort((left, right) => left.first - right.first)
  const deliveries = ofRun.filter(({ event }) => event.scope.attempt === subject.attempt)
  const interventions = userInterventions(deliveries)
  const followedAt = lastFollowedTurn(deliveries)
  const stop = interventions.findLast(({ event }) => event.action === 'stop')
  const steers = interventions.filter(
    ({ event }) => event.action === 'steer' || event.action === 'override'
  )
  return {
    steers: steers
      .flatMap(({ first, event }) => (first > followedAt ? [event.id] : []))
      .slice(-TRAJECTORY_REFERENCE_LIMIT),
    stops: stop && !isResumedAfter(stop, deliveries) ? [stop.event.id] : [],
    openWaits: openWaits(deliveries).slice(-TRAJECTORY_REFERENCE_LIMIT),
    steeredAt: steers.at(-1)?.first ?? null,
    ...lastPasses(deliveries),
    settledBy:
      settledBy(
        select(deliveries, 'settlement').filter(({ event }) => event.target === 'attempt'),
        deliveries
      ) ??
      settledBy(
        select(ofRun, 'settlement').filter(({ event }) => event.target === 'run'),
        ofRun
      ),
    lastTurnCost: lastTurnCost(deliveries, mayBeMissing)
  }
}
