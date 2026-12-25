export const ATTEMPT_HISTORY_VERSION = 1
export const ATTEMPT_HISTORY_EVENT_LIMIT = 500

const DIGEST = /^[0-9a-f]{64}$/
// No whitespace, so a command or log line can't travel as an ID or scope.
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const COVERAGE = ['all-actions', 'checks-only']
const ENDINGS = ['running', 'complete', 'incomplete']
const ACTORS = ['agent', 'host', 'user']
const OUTCOMES = ['succeeded', 'failed', 'unknown']
const CHANGES = ['changed', 'unchanged', 'unknown']
const CHECK_DELTAS = ['improved', 'unchanged', 'worse', 'unknown']
const GAP_REASONS = ['dropped', 'restart', 'disconnected', 'unreadable']
const HISTORY_KEYS = ['version', 'coverage', 'ending', 'events']
const GAP_KEYS = ['kind', 'id', 'reason', 'missing']
const ACTION_KEYS = [
  'kind',
  'id',
  'attempt',
  'scope',
  'actor',
  'input',
  'command',
  'outcome',
  'errorSignature',
  'change',
  'checkDelta',
  'otherActivity'
]

const DATE_TIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g
const CLOCK_TIME = /(?<![\w:.])\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?![\w:])/g
const DURATION = /(?<![\w.])\d+(?:\.\d+)?\s?(?:ms|µs|ns|s|secs?|seconds?|mins?|minutes?)(?![\w-])/g
// Vitest splits its run time into shares that differ on every run.
const TIMING_SHARES = /<duration> \((?=[^()%]*%)[^()]*\)/g
// Keeps the file name, so failures in two files stay different.
const ABSOLUTE_DIRECTORY = /(?<![\w.:/~-])\/(?:[^\s/"'`:()<>[\]]+\/)+/g
// oxlint-disable-next-line no-control-regex -- matches the terminal color bytes it removes
const TERMINAL_STYLE = /\u001b\[[0-?]*[ -/]*[@-~]/g

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function hasExactKeys(value, keys) {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function isAction(event) {
  return (
    hasExactKeys(event, ACTION_KEYS) &&
    hasExactKeys(event.attempt, ['n', 'attempt']) &&
    isCount(event.attempt.n) &&
    isCount(event.attempt.attempt) &&
    matches(event.scope, TOKEN) &&
    ACTORS.includes(event.actor) &&
    (event.input === null || matches(event.input, TOKEN)) &&
    matches(event.command, DIGEST) &&
    OUTCOMES.includes(event.outcome) &&
    (event.errorSignature === null ||
      (event.outcome === 'failed' && matches(event.errorSignature, DIGEST))) &&
    CHANGES.includes(event.change) &&
    CHECK_DELTAS.includes(event.checkDelta) &&
    (event.otherActivity === null || isCount(event.otherActivity))
  )
}

function isGap(event) {
  return (
    hasExactKeys(event, GAP_KEYS) &&
    GAP_REASONS.includes(event.reason) &&
    (event.missing === null || isCount(event.missing))
  )
}

function isEvent(event) {
  return (
    matches(event?.id, TOKEN) &&
    ((event.kind === 'gap' && isGap(event)) || (event.kind === 'action' && isAction(event)))
  )
}

export function readAttemptHistory(value) {
  if (typeof value?.version === 'number' && value.version !== ATTEMPT_HISTORY_VERSION) {
    return { history: null, problem: 'unsupported_version' }
  }
  const valid =
    hasExactKeys(value, HISTORY_KEYS) &&
    value.version === ATTEMPT_HISTORY_VERSION &&
    COVERAGE.includes(value.coverage) &&
    ENDINGS.includes(value.ending) &&
    Array.isArray(value.events) &&
    value.events.length <= ATTEMPT_HISTORY_EVENT_LIMIT &&
    value.events.every(isEvent) &&
    new Set(value.events.map((event) => event.id)).size === value.events.length
  return valid ? { history: value, problem: null } : { history: null, problem: 'malformed_history' }
}

export function attemptActionKey(event) {
  return event.kind === 'action' && event.input !== null
    ? JSON.stringify([event.scope, event.input, event.command])
    : null
}

export function normalizeAttemptCommand(command) {
  const trimmed = command.trim()
  // Spacing inside a here-document is data.
  return trimmed.includes('<<')
    ? trimmed
    : trimmed.replace(
        /("(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S])|[^\S\n]+/g,
        (_match, literal) => literal ?? ' '
      )
}

export function normalizeFailureOutput(output) {
  return output
    .replace(TERMINAL_STYLE, '')
    .replace(DATE_TIME, '<time>')
    .replace(CLOCK_TIME, '<time>')
    .replace(DURATION, '<duration>')
    .replace(TIMING_SHARES, '<duration>')
    .replace(ABSOLUTE_DIRECTORY, '<dir>/')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n')
}
