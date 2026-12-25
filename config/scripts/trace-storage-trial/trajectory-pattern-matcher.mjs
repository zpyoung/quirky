import {
  isTrajectoryUnknown,
  projectTrajectory
} from '../../../src/packages/plugin-sdk/trajectory.js'

const STEP_TYPES = ['tool', 'edit', 'check']
const keyOf = (...parts) => JSON.stringify(parts)

/** The one known value every event agrees on, else null. */
function agreed(values) {
  const known = new Set(values.filter((value) => typeof value === 'string'))
  return known.size === 1 ? [...known][0] : null
}

function placeOf(event) {
  const { id, epoch, sequence } = event.source
  return typeof sequence === 'number' ? { stream: `${id}|${epoch}`, sequence } : null
}

function stepOf({ run, attempt }, node, eventsById) {
  const events = node.events.map((id) => eventsById.get(id))
  const starts = events.filter(({ phase }) => phase !== 'ended')
  const ends = events.filter(({ phase }) => phase !== 'started')
  return {
    run,
    attempt,
    node: node.id,
    type: node.type,
    name: agreed(events.map((event) => event.name ?? event.check)),
    operation: agreed(events.map((event) => event.recovery?.operation)),
    outcome: node.type === 'check' ? events[0].status : agreed([node.outcome]),
    retryOf: node.retryOf,
    start: starts.length === 1 ? placeOf(starts[0]) : null,
    end: ends.length === 1 ? placeOf(ends[0]) : null
  }
}

const matchesStep = (step, wanted) =>
  ['type', 'name', 'operation', 'outcome'].every(
    (field) => wanted[field] === undefined || step[field] === wanted[field]
  )

const isBefore = (first, second) =>
  first.end !== null &&
  second.start?.stream === first.end.stream &&
  second.start.sequence > first.end.sequence

function isNext(first, second, siblings, missing) {
  const [from, to] = [first.end.sequence, second.start.sequence]
  const within = (sequence) => sequence > from && sequence < to
  return !(
    siblings.some(({ start }) => start?.stream === first.end.stream && within(start.sequence)) ||
    missing.some(
      (hole) =>
        `${hole.source}|${hole.epoch}` === first.end.stream && hole.to > from && hole.from < to
    )
  )
}

const pairs = (steps, { first, second, sameOperation = false }, related) =>
  steps
    .filter((step) => matchesStep(step, first))
    .flatMap((before) =>
      steps
        .filter(
          (after) =>
            matchesStep(after, second) &&
            related(before, after) &&
            (!sameOperation || (before.operation !== null && before.operation === after.operation))
        )
        .map((after) => [before, after])
    )

const record = ({ run, attempt }, steps) => ({ run, attempt, nodes: steps.map(({ node }) => node) })

function matchAttempt(attempt, steps, pattern, missing) {
  switch (pattern.kind) {
    case 'call':
      return steps
        .filter((step) => matchesStep(step, pattern.step))
        .map((step) => record(attempt, [step]))
    case 'retry':
      return pairs(steps, pattern, (before, after) => after.retryOf === before.node).map((pair) =>
        record(attempt, pair)
      )
    case 'sequence':
      return pairs(
        steps,
        pattern,
        (before, after) =>
          isBefore(before, after) &&
          (pattern.gap === 'later' || isNext(before, after, steps, missing))
      ).map((pair) => record(attempt, pair))
    case 'loop': {
      const calls = steps.filter(
        (step) => matchesStep(step, pattern.step) && step.operation !== null
      )
      const operations = [...new Set(calls.map(({ operation }) => operation))]
      return operations
        .map((operation) => calls.filter((call) => call.operation === operation))
        .filter((group) => group.length >= pattern.atLeast)
        .map((group) => record(attempt, group))
    }
    default:
      throw new Error(`Unknown pattern ${pattern.kind}`)
  }
}

export function sortMatches(matches) {
  return matches
    .map(({ run, attempt, nodes }) => ({ run, attempt, nodes }))
    .sort((left, right) => {
      const [a, b] = [left, right].map(({ run, attempt, nodes }) => keyOf(run, attempt, ...nodes))
      return a < b ? -1 : a > b ? 1 : 0
    })
}

/** The tool calls, edits and checks of one attempt of the graph, in no order. */
export const attemptSteps = (attempt, eventsById) =>
  attempt.nodes
    .filter(({ type, events: own }) => STEP_TYPES.includes(type) && own.length > 0)
    .map((node) => stepOf(attempt, node, eventsById))

/**
 * The correctness oracle. `events` are one project and host, and `missing` is its part of
 * `coverage().missing`. A lost or contradicted value never matches a wanted one.
 */
export function matchTrajectories(events, pattern, { host, missing = [] }) {
  const { attempts } = projectTrajectory(events)
  if (pattern.kind === 'linked') {
    const { parent } = pattern
    return sortMatches(
      attempts
        .filter(
          ({ origin }) =>
            !isTrajectoryUnknown(origin) &&
            origin.parent?.host === host &&
            origin.parent.run === parent.run &&
            origin.parent.attempt === parent.attempt
        )
        .map((attempt) => record(attempt, []))
    )
  }
  const eventsById = new Map(events.map((event) => [event.id, event]))
  return sortMatches(
    attempts.flatMap((attempt) =>
      matchAttempt(attempt, attemptSteps(attempt, eventsById), pattern, missing)
    )
  )
}
