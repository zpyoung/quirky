// Every model request of a history, once: whose it was, what for, and in what order. A streamed
// total is a revision, a replay was not billed, and a child's total adds only what its own requests
// lack.

import {
  isTrajectoryUnknown,
  projectTrajectory,
  type Known,
  type TrajectoryAttempt,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { TraceActor } from '../../shared/trace-cost'
import { withChildTotals, type SpendingEntry } from './trace-child-totals'
import { hasFinalUsage, priceOf, type UsageEvent } from './trace-request-prices'

export type LedgerRequest = Omit<SpendingEntry, 'child'> & {
  actor: TraceActor
  turn: Known<number | null>
}

type RequestLedger = {
  /** Oldest first. */
  requests: LedgerRequest[]
  /** The rest of each attempt's history with its place, oldest first. */
  work: Map<string, { event: TrajectoryEvent; at: number }[]>
  /** The attempt that ran each child's. */
  parents: ReadonlyMap<string, string>
  childrenNotReported: number
  childTotalsLeftOut: number
  replays: number
}

export const attemptKey = ({
  host,
  run,
  attempt
}: {
  host: string
  run: string
  attempt: string
}) => JSON.stringify([host, run, attempt])

/** The attempt that ran each child, as either of the two says it. */
function parentsOf(
  attempts: readonly TrajectoryAttempt[],
  events: readonly TrajectoryEvent[]
): Map<string, string> {
  return new Map([
    ...events.flatMap((event): [string, string][] =>
      event.type === 'child' && !isTrajectoryUnknown(event.child)
        ? [[attemptKey(event.child), attemptKey(event.scope)]]
        : []
    ),
    ...attempts.flatMap((one): [string, string][] =>
      !isTrajectoryUnknown(one.origin) && one.origin.kind === 'child'
        ? [[attemptKey(one), attemptKey(one.origin.parent)]]
        : []
    )
  ])
}

/** The attempts of one chat and of every child below them, or all of them without a chat. */
function attemptsOf(
  attempts: readonly TrajectoryAttempt[],
  parents: ReadonlyMap<string, string>,
  session: string | null
): TrajectoryAttempt[] {
  if (session === null) {
    return [...attempts]
  }
  const within = new Set(
    attempts.filter(({ sessions }) => sessions.includes(session)).map(attemptKey)
  )
  const joins = (one: TrajectoryAttempt): boolean =>
    !within.has(attemptKey(one)) && within.has(parents.get(attemptKey(one)) ?? '')
  let joining = attempts.filter(joins)
  while (joining.length > 0) {
    joining.forEach((one) => within.add(attemptKey(one)))
    joining = attempts.filter(joins)
  }
  return attempts.filter((one) => within.has(attemptKey(one)))
}

function newest(events: readonly UsageEvent[], places: ReadonlyMap<string, number>): UsageEvent {
  return events.reduce((latest, event) =>
    (places.get(event.id) ?? 0) > (places.get(latest.id) ?? 0) ? event : latest
  )
}

/** `events` in the order they were last revised, one revision of each. */
export function requestLedger(
  events: readonly TrajectoryEvent[],
  session: string | null = null
): RequestLedger {
  const places = new Map(events.map(({ id }, at) => [id, at]))
  const byId = new Map(events.map((event) => [event.id, event]))
  const graph = projectTrajectory(events)
  const parents = parentsOf(graph.attempts, events)
  const attempts = attemptsOf(graph.attempts, parents, session)
  const spending = new Set(
    attempts
      .filter(({ nodes }) =>
        nodes.some(({ type, events: held }) => type === 'usage' && held.length)
      )
      .map(attemptKey)
  )
  const work: RequestLedger['work'] = new Map(attempts.map((one) => [attemptKey(one), []]))
  events.forEach((event, at) => work.get(attemptKey(event.scope))?.push({ event, at }))

  const requests: SpendingEntry[] = []
  const childTotals: SpendingEntry[] = []
  let childrenNotReported = 0
  let replays = 0
  for (const one of attempts) {
    const attempt = attemptKey(one)
    const held = work.get(attempt) ?? []
    const compactions = new Set(
      held.flatMap(({ event }) => (event.type === 'compaction' ? [event.span] : []))
    )
    /** The child each span runs, null for one that can't be named. */
    const children = new Map<string, string | null>()
    for (const { event } of held) {
      if (event.type === 'child') {
        const named = isTrajectoryUnknown(event.child) ? null : attemptKey(event.child)
        children.set(event.span, named ?? children.get(event.span) ?? null)
      }
    }
    const reported = new Set<string>()
    for (const node of one.nodes.filter(({ type }) => type === 'usage')) {
      const own = node.events.flatMap((id) => {
        const event = byId.get(id)
        return event?.type === 'usage' ? [event] : []
      })
      if (own.length === 0 || node.charge === 'replayed') {
        replays += 1
        continue
      }
      const event = newest(own, places)
      const parent = typeof event.parentSpan === 'string' ? event.parentSpan : ''
      const spent = {
        event,
        at: places.get(event.id) ?? 0,
        attempt,
        isFinished: hasFinalUsage(event),
        price: priceOf(event)
      }
      const child = children.get(parent)
      if (child !== undefined) {
        reported.add(parent)
        childTotals.push({
          ...spent,
          purpose: 'child-total',
          child: child ?? `${attempt}${parent}`
        })
      } else {
        requests.push({
          ...spent,
          purpose: compactions.has(parent) ? 'compaction' : 'answer',
          child: parents.has(attempt) ? attempt : null
        })
      }
    }
    childrenNotReported += [...children].filter(
      ([span, child]) => !reported.has(span) && !(child !== null && spending.has(child))
    ).length
  }
  const { entries, childTotalsLeftOut } = withChildTotals(requests, childTotals, parents)
  entries.sort((left, right) => left.at - right.at)

  const turns = new Map<string, number>()
  const childNumbers = new Map<string, number>()
  const numbered = (names: Map<string, number>, name: string): number => {
    const number = names.get(name) ?? names.size + 1
    names.set(name, number)
    return number
  }
  return {
    requests: entries.map(({ child, ...request }): LedgerRequest => {
      const { session: chat, turn } = request.event.scope
      return {
        ...request,
        actor:
          child === null
            ? { kind: 'main' }
            : { kind: 'child', number: numbered(childNumbers, child) },
        turn: typeof turn === 'string' ? numbered(turns, `${chat} ${turn}`) : turn
      }
    }),
    work,
    parents,
    childrenNotReported,
    childTotalsLeftOut,
    replays
  }
}
