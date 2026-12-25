// Which lines of a log tell what happened.

const LINE_WIDTH = 400
const PROBLEM =
  /\b(?:errors?|failed|failures?|fail|fatal|panic|panicked|exception|traceback|undefined reference|assertion\w*|cannot|not ok|segmentation fault|killed|timed out)\b|\berr!|\w(?:Error|Exception)\b|[✗✘✖×]/i
const NO_PROBLEM = /\b(?:0|no) (?:errors?|failed|failures?|failing|problems)\b/gi
const PASSED = /^\s*(?:[✓✔√]|ok\b|PASS\b)/
/** A place in a file, which is what a person opens next. */
const PLACE = /[\w./-]+\.\w+(?::\d+|\(\d+,\d+\))/

type Budget = { first: number; last: number; before: number; after: number; characters: number }
const SUCCESS: Budget = { first: 3, last: 12, before: 0, after: 1, characters: 2_500 }
const FAILURE: Budget = { first: 5, last: 40, before: 2, after: 6, characters: 10_000 }

const cut = (line: string): string =>
  line.length > LINE_WIDTH
    ? `${line.slice(0, LINE_WIDTH)} [${line.length - LINE_WIDTH} more characters]`
    : line

/** `unknown` when the exit status can be another step's. */
export type LogOutcome = 'passed' | 'failed' | 'unknown'

/** The lines that say how a log starts and ends, what went wrong and where, as they were. What is
 *  left out is marked by line number. */
export function logExcerpt(log: string, outcome: LogOutcome): string {
  const lines = log.split('\n').map(cut)
  const isPlace = (at: number): boolean => PLACE.test(lines[at] ?? '')
  const problems = lines.flatMap((line, at) =>
    PROBLEM.test(line.replaceAll(NO_PROBLEM, '')) && !PASSED.test(line) ? [at] : []
  )
  const failed = outcome === 'failed' || (outcome === 'unknown' && problems.length > 0)
  const { first, last, before, after, characters } = failed ? FAILURE : SUCCESS
  const shown = new Set<number>()
  let left = characters
  /** `reserve` is what must stay free for the lines that matter more. */
  const show = (from: number, to: number, reserve = 0): void => {
    for (let at = Math.max(0, from); at <= Math.min(to, lines.length - 1); at += 1) {
      const length = (lines[at] ?? '').length + 1
      if (!shown.has(at) && left - length >= reserve) {
        shown.add(at)
        left -= length
      }
    }
  }
  // From the last line back, so that what doesn't fit is the furthest from the end.
  for (let at = lines.length - 1; at >= lines.length - last; at -= 1) {
    show(at, at, characters / 2)
  }
  show(0, first - 1, characters / 2)
  // One line of each problem comes before the lines around any. The first are usually the cause.
  for (const at of [...problems.filter(isPlace), ...problems]) {
    show(at, at)
  }
  for (const problem of failed ? problems : []) {
    for (let at = problem + 1; at <= problem + after; at += 1) {
      if (isPlace(at)) {
        show(at, at)
      }
    }
  }
  for (const at of problems) {
    show(at - before, at + after)
  }
  const kept = [...shown].toSorted((a, b) => a - b)
  return [...kept, lines.length]
    .flatMap((at, index) => {
      const from = (kept[index - 1] ?? -1) + 1
      return [
        ...(at > from ? [`[lines ${from + 1}-${at} left out]`] : []),
        ...(at < lines.length ? [lines[at] ?? ''] : [])
      ]
    })
    .join('\n')
}
