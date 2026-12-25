import { canonicalJson } from '../../../src/packages/plugin-sdk/canonical-json.js'
import { digestOf } from './trial-corpus.mjs'

/** The ways an answer fails the whole comparison, whichever candidate gave it. */
export const FAILURE_CLASSES = {
  wrongMatch: 'It gave another answer than the reference.',
  lostEvent: 'An event that it acknowledged is missing.',
  crossProjectLeak: 'A reader of one project got something of another.',
  unreportedUnsupported: 'It could not answer a question and had not said so before.'
}

/** Thrown by an adapter for a question that its store can't answer or refuses. */
export class UnsupportedQueryError extends Error {}

const same = (left, right) => canonicalJson(left) === canonicalJson(right)
const textsOf = (value) => new Set(JSON.stringify(value ?? null).match(/"[^"]+"/g) ?? [])

/** Whether an answer names something that only another project holds. */
function namesAnother(actual, foreign) {
  return [...textsOf(actual)].some((text) => foreign.has(text.slice(1, -1)))
}

/**
 * Judges one answer. `accepted` holds more than one where a write runs meanwhile. `foreign` holds the names that only other projects use, and `unsupported` the
 * questions that the candidate said it can't answer.
 */
export function judgeAnswer({
  name,
  expected,
  accepted = [expected],
  actual,
  error,
  foreign,
  unsupported = {}
}) {
  if (error) {
    return name in unsupported && error instanceof UnsupportedQueryError
      ? null
      : 'unreportedUnsupported'
  }
  if (accepted.some((answer) => same(answer, actual))) {
    return null
  }
  return namesAnother(actual, foreign) ? 'crossProjectLeak' : 'wrongMatch'
}

/** Everything that must come back unchanged, small enough to keep for each event. */
export const historyOf = (events) =>
  events.map((event) => [event.id, event.revision, digestOf(event)])

/** Judges a read of everything that one project holds, as `historyOf` gives it. */
export function judgeHistory({ expected, actual, foreign }) {
  const held = new Map(actual)
  if (expected.some(([id, revision]) => !(held.get(id) >= revision))) {
    return 'lostEvent'
  }
  if (actual.length !== expected.length) {
    return actual.some(([id]) => foreign.has(id)) || held.size !== actual.length
      ? 'crossProjectLeak'
      : 'wrongMatch'
  }
  return same(expected, actual) ? null : 'wrongMatch'
}

const EXAMPLES_KEPT = 3
const ERROR_KEPT = 200

/** Counts the failures of each class and keeps the first few of them. */
export function createProblemLog() {
  const problems = {}
  return {
    problems,
    note(failure, workload, name, project, error = null) {
      if (failure) {
        problems[failure] ??= { count: 0, examples: [] }
        problems[failure].count += 1
        if (problems[failure].examples.length < EXAMPLES_KEPT) {
          problems[failure].examples.push({
            workload,
            name,
            project,
            ...(error ? { error: error.message.slice(0, ERROR_KEPT) } : {})
          })
        }
      }
    }
  }
}

/** Every name that a project's events and graph use. */
export const namesOf = (events, graph) => [
  ...new Set(
    [
      ...textsOf(events),
      ...textsOf(graph.attempts.map(({ nodes }) => nodes.map(({ id }) => id)))
    ].map((text) => text.slice(1, -1))
  )
]

/** The names that only other projects use, which no answer about this one may hold. */
export function foreignNames(projects, index) {
  const own = new Set(projects[index].names)
  return new Set(
    projects.flatMap(({ names }, at) =>
      at === index ? [] : names.filter((name) => !own.has(name))
    )
  )
}
