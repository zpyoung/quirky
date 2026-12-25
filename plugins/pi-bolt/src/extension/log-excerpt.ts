// Which commands print a log, and which of its lines tell what happened.

const BUILD_TOOLS =
  /^(?:vitest|jest|mocha|ava|playwright|tsc|eslint|oxlint|webpack|vite|rollup|esbuild|turbo|make|gmake|ninja|cmake|ctest|gradle|gradlew|mvn|mvnw|pytest|tox|ruff|mypy|rspec|rake|xcodebuild)$/
/** What is a log only with one of these as its next word. */
const LOG_SUBCOMMANDS = new Map([
  ['npm', /^(?:install|i|ci|add|update|t|test)$/],
  ['pnpm', /^(?:install|i|ci|add|update|t|test)$/],
  ['yarn', /^(?:install|add|up|upgrade|test)$/],
  ['bun', /^(?:install|i|add|update|test|build)$/],
  ['cargo', /^(?:build|b|check|c|test|t|clippy|install|update|fetch|doc|bench)$/],
  ['go', /^(?:build|test|vet|install|generate|get)$/],
  ['swift', /^(?:build|test)$/],
  ['dotnet', /^(?:build|test|restore|publish)$/],
  ['docker', /^build$/],
  ['pip', /^(?:install|download)$/],
  ['pip3', /^(?:install|download)$/],
  ['uv', /^(?:sync|lock|add)$/],
  ['poetry', /^(?:install|update|add)$/],
  ['bundle', /^(?:install|update)$/],
  ['brew', /^(?:install|upgrade|update)$/],
  ['apt', /^(?:install|update|upgrade)$/],
  ['apt-get', /^(?:install|update|upgrade)$/],
  ['nx', /^(?:build|test|lint|run-many|affected)$/]
])
const SCRIPT_RUNNERS = /^(?:npm|pnpm|yarn|bun)$/
const LOG_SCRIPT =
  /(?:^|[:_-])(?:build|test|tests|lint|check|typecheck|compile|verify|ci)(?:$|[:_-])/
/** These run another program and add nothing to its output. */
const WRAPPERS = /^(?:npx|pnpx|bunx|sudo|time|nice|env|exec|command)$/
const QUIET =
  /^(?:cd|export|set|unset|echo|printf|mkdir|rm|touch|sleep|true|false|:|tee|tail|head|wait)$/

function isLog(words: readonly string[]): boolean {
  const [first = '', next = '', ...rest] = words
  const program = first.replace(/^.*\//, '')
  if (WRAPPERS.test(program) || /^\w+=/.test(first)) {
    return isLog([next, ...rest])
  }
  if (program === 'timeout') {
    return isLog(rest)
  }
  if (SCRIPT_RUNNERS.test(program)) {
    if (next === 'exec' || next === 'x') {
      return isLog(rest)
    }
    if (LOG_SCRIPT.test(next === 'run' ? (rest[0] ?? '') : next)) {
      return true
    }
  }
  return BUILD_TOOLS.test(program) || (LOG_SUBCOMMANDS.get(program)?.test(next) ?? false)
}

/** Whether all a shell command prints is a build, test or install log. Anything it can't tell apart
 *  counts as content someone asked to see. */
export function printsLog(command: string): boolean {
  if (/[`]|\$\(|<</.test(command)) {
    return false
  }
  const steps = command
    .replaceAll(/\d*>&\d|(?:&|\d*)>>?\s*[^\s;|&]+/g, ' ')
    .split(/&&|\|\||[;|&\n]/)
    .map((step) => step.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0)
  return (
    steps.some(isLog) &&
    steps.every((words) => isLog(words) || QUIET.test((words[0] ?? '').replace(/^.*\//, '')))
  )
}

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

/** The lines that say how a log starts and ends, what went wrong and where, as they were. What is
 *  left out is marked by line number. */
export function logExcerpt(log: string, failed: boolean): string {
  const lines = log.split('\n').map(cut)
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
  const isPlace = (at: number): boolean => PLACE.test(lines[at] ?? '')
  const problems = lines.flatMap((line, at) =>
    PROBLEM.test(line.replaceAll(NO_PROBLEM, '')) && !PASSED.test(line) ? [at] : []
  )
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
