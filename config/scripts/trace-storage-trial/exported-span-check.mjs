import { observedPatterns } from './observed-traces/observed-patterns.mjs'
import { answersFor } from './trial-expectations.mjs'
import { readExportedSpans, UNSUPPORTED_BY_THE_EXPORT } from './exported-span-answers.mjs'
import { chooseAttemptPairs, costAnswer, diffAnswer } from './workload-answers.mjs'
import { createProblemLog, judgeAnswer } from './workload-problems.mjs'

/** An export has no ID for an edit, so both answers name an edit by its place in the source. */
function byPlace(diff, events) {
  const places = new Map(
    events.map(({ id, type, source }) => [`${type}:${id}`, `${type}@${source.sequence}`])
  )
  const rename = (node) => places.get(node) ?? node
  return {
    ...diff,
    onlyFirst: diff.onlyFirst.map(rename),
    onlySecond: diff.onlySecond.map(rename),
    outcomeChanged: diff.outcomeChanged.map((pair) => pair.map(rename))
  }
}

/** Asks the spans that Quirky exported what the stores are asked, with the reference's answers. */
export async function compareExportedSpans({ database, collection, events }) {
  const reader = readExportedSpans(database, collection)
  const patterns = observedPatterns(events)
  const [{ matches }] = answersFor([events], [], {
    scopes: [{ project: events[0].scope.project, host: events[0].scope.host }],
    patterns: () => patterns
  })
  const pairs = chooseAttemptPairs(events, 8)
  const questions = [
    ...Object.entries(patterns).map(([name, pattern]) => ({
      workload: 'search',
      name,
      expected: matches[name],
      ask: () => reader.match(pattern)
    })),
    ...pairs.map((pair) => ({
      workload: 'diff',
      name: 'attempts',
      expected: byPlace(diffAnswer(events, pair), events),
      ask: () => reader.diff(...pair)
    })),
    { workload: 'costs', name: 'costs', expected: costAnswer(events), ask: () => reader.costs() }
  ].filter(({ name }) => !(name in UNSUPPORTED_BY_THE_EXPORT.questions))
  const log = createProblemLog()
  const answered = []
  for (const { workload, name, expected, ask } of questions) {
    let actual
    let error = null
    const started = performance.now()
    try {
      actual = await ask()
    } catch (thrown) {
      error = thrown
    }
    const ms = Math.round(performance.now() - started)
    const failure = judgeAnswer({ name, expected, actual, error, foreign: new Set() })
    log.note(failure, workload, name, 0, error)
    answered.push({ workload, name, size: expected.length ?? expected.same, agrees: !failure, ms })
  }
  return { answered, problems: log.problems, unsupported: UNSUPPORTED_BY_THE_EXPORT }
}
