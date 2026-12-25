// Which shell commands print a build, test or install log, and what their exit status says about it.
// Anything it can't tell apart counts as content someone asked to see.

const BUILD_TOOLS =
  /^(?:vitest|jest|mocha|ava|tsc|eslint|oxlint|webpack|ctest|pytest|tox|mypy|rspec|xcodebuild)$/
/** What prints a log only with one of these as its next word. */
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
  ['nx', /^(?:build|test|lint|run-many|affected)$/],
  ['vite', /^build$/],
  ['rollup', /^(?:-c|--config)/],
  ['playwright', /^test$/],
  ['ruff', /^check$/],
  ['cmake', /^(?:-[SBDG]|--build|--preset|--install|\.\.?(?:\/|$))/]
])
const SCRIPT_RUNNERS = /^(?:npm|pnpm|yarn|bun|turbo)$/
const LOG_SCRIPT =
  /(?:^|[:_-])(?:build|test|tests|lint|check|typecheck|compile|verify|ci)(?:$|[:_-])/
const TARGET_RUNNERS = /^(?:make|gmake|ninja|rake|gradle|gradlew|mvn|mvnw)$/
const BUILD_TARGET =
  /(?:^|:)(?:all|clean|install|package|dist|(?:assemble|build|compile|test|check|lint)(?:[A-Z]\w*)?)$/
/** Scripts, targets and subcommands that show something, whatever else is in their name. */
const SHOWS =
  /(?:^|[:_-])(?:print|show|list|help|info|config|configtest|dump|env|json|version|explain|tree|graph)(?:$|[:_-])/
/** With one of these a build tool prints what it was asked for instead of a log. */
const SHOWING_OPTION =
  /^--?(?:show|print|list|dump|help|version|json|dry|diff|explain|traceRes|rules|collect-only|fixtures|markers|setup-plan|inspect-config|(?:all|co|h|N|LA?H?)$)|^json$|=json/
/** The same for `make` and its like, where such letters can stand together. */
const SHOWING_LETTER = /^-[a-zA-Z]*[nptqTPWDA]/
/** These run another program and add nothing to its output. */
const WRAPPERS = /^(?:npx|pnpx|bunx|sudo|time|nice|env|exec|command)$/
const QUIET = /^(?:cd|export|set|unset|echo|printf|mkdir|rm|touch|sleep|true|false|:|wait)$/
/** How `head` and `tail` are asked for a part of what a pipe gives them, and of no file. */
const PART_OF_PIPE = /^(?: -\d+| -[nc] ?[+-]?\d+| --(?:lines|bytes)[= ][+-]?\d+| -q)*$/

type Step = { words: string[]; piped: boolean; at: number }

const programOf = (word = ''): string => word.replace(/^.*\//, '')

const isLogName = (name: string): boolean =>
  (LOG_SCRIPT.test(name) || BUILD_TARGET.test(name)) && !SHOWS.test(name)

function buildsTargets(program: string, words: readonly string[]): boolean {
  const isJava = /^(?:gradle|mvn)/.test(program)
  const targets = words.filter(
    (word, at) => !/^-|=|^\d+$/.test(word) && !/^-(?:C|f|I|pl)$/.test(words[at - 1] ?? '')
  )
  return targets.every(isLogName) && (isJava || !words.some((word) => SHOWING_LETTER.test(word)))
}

function isLog(words: readonly string[]): boolean {
  const [first = '', next = '', ...rest] = words
  const program = programOf(first)
  if (WRAPPERS.test(program) || /^\w+=/.test(first)) {
    return isLog([next, ...rest])
  }
  if (program === 'timeout') {
    return isLog(rest)
  }
  if (words.some((word) => SHOWING_OPTION.test(word))) {
    return false
  }
  if (SCRIPT_RUNNERS.test(program)) {
    if (next === 'exec' || next === 'x') {
      return isLog(rest)
    }
    if (isLogName(next === 'run' ? (rest[0] ?? '') : next)) {
      return true
    }
  }
  if (TARGET_RUNNERS.test(program)) {
    return buildsTargets(program, words.slice(1))
  }
  return BUILD_TOOLS.test(program)
    ? !(/^\w+$/.test(next) && SHOWS.test(next))
    : (LOG_SUBCOMMANDS.get(program)?.test(next) ?? false)
}

/** Whether a step prints nothing of its own beside the log. */
function isQuiet({ words: [first, ...rest], piped }: Step): boolean {
  const program = programOf(first)
  if (program === 'tee') {
    return piped
  }
  if (program === 'head' || program === 'tail') {
    return piped && PART_OF_PIPE.test(rest.map((word) => ` ${word}`).join(''))
  }
  return QUIET.test(program)
}

/** What is known of a command when all it prints is a log; null for any other. With `tellsSuccess`
 *  no pipe, `||` or later step can hide that the build failed. */
export function logCommand(command: string): { tellsSuccess: boolean } | null {
  if (/[`]|\$\(|<</.test(command)) {
    return null
  }
  const parts = command
    .replaceAll(/\d*>&\d|(?:&|\d*)>>?\s*[^\s;|&]+/g, ' ')
    .replace(/[;\s]+$/, '')
    .split(/(&&|\|\||\|&|[;|&\n])/)
  const steps = parts.flatMap((part, at): Step[] =>
    at % 2 === 0 && part.trim() !== ''
      ? [{ words: part.trim().split(/\s+/), piped: /^\|&?$/.test(parts[at - 1] ?? ''), at }]
      : []
  )
  const log = steps.find(({ words }) => isLog(words))
  if (!log || !steps.every((step) => isLog(step.words) || isQuiet(step))) {
    return null
  }
  const joints = parts.slice(log.at).filter((_part, at) => at % 2 === 1)
  return { tellsSuccess: joints.every((joint) => joint === '&&') }
}
