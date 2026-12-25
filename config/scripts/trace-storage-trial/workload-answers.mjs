import {
  isTrajectoryUnknown,
  projectTrajectory
} from '../../../src/packages/plugin-sdk/trajectory.js'
import { diffSteps } from './attempt-step-diff.mjs'
import { modelName } from './stored-event-row.mjs'
import { attemptSteps } from './trajectory-pattern-matcher.mjs'
import { sortCosts } from './workload-queries.mjs'

/** The portable answers to the reads that aren't pattern queries, from the events alone. */

const attemptKey = ({ run, attempt }) => JSON.stringify([run, attempt])

function orderedSteps(events, wanted) {
  const own = events.filter(({ scope }) => attemptKey(scope) === attemptKey(wanted))
  const position = new Map(own.map(({ id }, index) => [id, index]))
  const eventsById = new Map(own.map((event) => [event.id, event]))
  return projectTrajectory(own).attempts.flatMap((attempt) => {
    const firstOf = new Map(
      attempt.nodes.map((node) => [node.id, Math.min(...node.events.map((id) => position.get(id)))])
    )
    return attemptSteps(attempt, eventsById)
      .toSorted((left, right) => firstOf.get(left.node) - firstOf.get(right.node))
      .map((step) => ({ ...step, file: fileOf(step, eventsById) }))
  })
}

function fileOf({ type, node }, eventsById) {
  const file = type === 'edit' ? eventsById.get(node.slice('edit:'.length)).file : null
  return typeof file === 'string' ? file : null
}

export const diffAnswer = (events, [first, second]) =>
  diffSteps(orderedSteps(events, first), orderedSteps(events, second))

export function sessionAnswer(events, session) {
  const own = events.filter(({ scope }) => scope.session === session)
  return { events: own, graph: projectTrajectory(own) }
}

const known = (value) => (isTrajectoryUnknown(value) ? null : value)

export function costAnswer(events) {
  const groups = new Map()
  for (const event of events) {
    const isPaid = event.type === 'usage' && event.charge !== 'replayed' && !event.recovery?.replay
    if (!isPaid) {
      continue
    }
    const { tokens } = event
    const cost = known(event.cost)
    const place = {
      session: event.scope.session,
      model: isTrajectoryUnknown(event.model) ? null : modelName(event.model),
      currency: cost?.currency ?? null
    }
    const key = JSON.stringify(place)
    const sum = groups.get(key) ?? {
      ...place,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: 0,
      withoutTokens: 0,
      withoutCost: 0
    }
    sum.requests += 1
    sum.inputTokens += known(tokens.input) ?? 0
    sum.outputTokens += known(tokens.output) ?? 0
    sum.cacheReadTokens += known(tokens.cacheRead) ?? 0
    sum.cacheWriteTokens += known(tokens.cacheWrite) ?? 0
    sum.costMicros += cost ? Number(cost.micros) : 0
    sum.withoutTokens += known(tokens.output) === null ? 1 : 0
    sum.withoutCost += cost ? 0 : 1
    groups.set(key, sum)
  }
  return sortCosts([...groups.values()])
}

/** Some sessions of every size, the largest first. */
export function chooseSessions(events, limit) {
  const sizes = new Map()
  for (const { scope } of events) {
    sizes.set(scope.session, (sizes.get(scope.session) ?? 0) + 1)
  }
  const largest = [...sizes].toSorted(([, left], [, right]) => right - left).map(([id]) => id)
  const step = Math.max(largest.length / limit, 1)
  return Array.from(
    { length: Math.min(limit, largest.length) },
    (_, index) => largest[Math.floor(index * step)]
  )
}

/** Each attempt with the one after it, so that a fork meets what it left. */
export function chooseAttemptPairs(events, limit) {
  const attempts = new Map(
    events.map(({ scope: { run, attempt } }) => [attemptKey({ run, attempt }), { run, attempt }])
  )
  const all = [...attempts.values()]
  const pairs = all.slice(1).map((attempt, index) => [all[index], attempt])
  const step = Math.max(pairs.length / limit, 1)
  return Array.from(
    { length: Math.min(limit, pairs.length) },
    (_, index) => pairs[Math.floor(index * step)]
  )
}
