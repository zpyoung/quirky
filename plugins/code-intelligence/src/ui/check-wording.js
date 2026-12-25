import { filled } from './filled-text.js'

/** What a review note may hold. */
const MAX_NOTE = 8000

const FAULTS = {
  rejection: '{name} answers with an error',
  timeout: '{name} gives no answer in time',
  unavailable: "{name} can't be reached",
  lost_acknowledgement: '{name} was carried out, and its answer is lost'
}

const TITLES = {
  single_launch: 'It is started once',
  persistent_failure: 'It keeps failing',
  timer_cleanup: 'No timer stays behind',
  state_preserved: 'Approvals and earlier results stay',
  later_success: 'A later attempt succeeds',
  failure_contained: 'Someone handles the failure'
}

const STATEMENTS = {
  calls: 'A test reaches the call of {names}.',
  condition: 'This holds: {names}',
  effects_done: 'These already ran: {names}',
  done_unanswered: '{names} was carried out, and nobody received its answer.',
  may_be_done: '{names} can have been carried out, and nothing says whether it was.',
  always_fails: 'It fails every time.',
  fails_then_succeeds: 'It fails first and succeeds later.',
  one_launch: '{names} is started exactly once.',
  reconcile_first: 'Before another attempt, its owner says whether {names} was carried out.',
  same_key: 'Every attempt carries the same key: {label}',
  attempts_end: 'The attempts stop at this limit: {limit}',
  attempts_once: 'It is tried again once and no more.',
  attempts_per_member: 'There is one attempt for each item.',
  attempts_decided: 'No limit was found for the attempts. Decide when they stop, and assert that.',
  delay_capped: 'No pause between attempts is longer than {value} ms.',
  delay_bounded: 'No pause between attempts is longer than the source allows.',
  fallback_runs: 'Then the code goes on with: {names}',
  reaches_caller: 'The failure of {names} reaches whoever asked for it, and is not lost.',
  one_timer: 'At most one attempt is waiting or running.',
  state_kept: 'Only these change anything: {names}',
  consent_kept: 'Approvals, permissions and earlier choices stay as they were.',
  answer_used: 'The answer of the attempt that succeeds is used.',
  steps_resume: 'What waited for it runs after that: {names}',
  pauses_reset: 'The next failure starts with the first pause again.',
  second_launch: 'A second {names} starts while the first can still be carried out.',
  stopped_runs: 'These run without its answer: {names}',
  asks_again: 'The user is asked again for something already allowed.',
  timer_left: 'A timer or an attempt goes on after it succeeds or is closed.',
  attempts_overlap: 'Two attempts run at the same time.',
  error_left: 'An error of an earlier attempt is still shown or stored.',
  stub_only: 'Make it fail with a stub in the test, never in a live workspace.',
  clear_timers: 'Use fake timers, and clear them after the test.',
  restore_state: 'Reset what these change: {names}',
  close_request: 'Answer or drop the request for {names} that is still open.'
}

const RETRIES = {
  loop: '{name} runs again in a loop',
  timer: '{name} runs again after a timer',
  handler: '{name} is called again by the handler',
  recursion: '{name} calls itself again'
}
const ATTEMPTS = {
  capped: 'limit {limit}',
  once: 'once',
  one_per_member: 'once for each item',
  no_cap_found: 'no limit found'
}

const COVERAGE = {
  uncovered: 'No test in this index leads to this code.',
  unknown: 'The search for tests was cut short, so there can be one.',
  related_tests: 'Tests that lead to this code: {count}. Nothing says that they cover this failure.'
}
const EVIDENCE = {
  applies: 'A result recorded for one of them applies to this version.',
  stale: 'What was recorded here is about another version of the code.',
  not_passed: "A result recorded for one of them applies here, and it doesn't say passed.",
  recorded: 'A run of this version was recorded here. A recording passes no check.',
  unknown: 'What was recorded here says nothing certain about this version.',
  none: 'No recorded result is known here.'
}
const NEXT = {
  write_test: 'Write this test.',
  look_for_test: 'Look for a test before you write one.',
  review_test: 'Check whether one of them already asserts this.',
  run_again: 'Ask for them to be run again before you write another.'
}

/** Said only when a scenario is shown, because the link is about the code and not about the check. */
export const LINKED =
  'A scenario listed under a check was approved for its code, not for the check. The check is still a guess.'
export const HYPOTHESIS =
  'These expectations are guesses from the source. Nobody approved them, and opening them runs nothing.'

/** The code names an anonymous function by where it is. Its own name comes last. */
const shortName = (name) => name.slice(name.lastIndexOf('>') + 1).replace(/^@/, '')
const english = (text, values) => filled(text, values)
const limitText = ({ label, value }) =>
  [label, value].filter((part) => part !== undefined).join(' = ') || '?'

export const checkTitle = ({ kind }, t = english) => t(TITLES[kind])
export const faultText = (kind, name, t = english) => t(FAULTS[kind], { name })
export const placeText = ({ path, range }) => `${path}:${range[0]}`

function statementText({ code, names = [], more, value, label }, t) {
  const joined = names.join(', ')
  return t(STATEMENTS[code === 'delay_capped' && value === undefined ? 'delay_bounded' : code], {
    names: more ? t('{names} and {count} more', { names: joined, count: more }) : joined,
    limit: limitText({ label, value }),
    value,
    label
  })
}

export function retryText({ form, repeats, attempts, delay }, t = english) {
  return [
    t(RETRIES[form], { name: shortName(repeats) }),
    t(ATTEMPTS[attempts.state], { limit: limitText(attempts) }),
    ...(delay.ms === undefined ? [] : [t('pause of at most {value} ms', { value: delay.ms })])
  ].join(' · ')
}

/** The parts of one check, each with a title and its sentences. */
export function checkParts(check, t = english) {
  const said = (statements) => statements.map((one) => statementText(one, t))
  return [
    [t('Start'), said(check.initial)],
    [t('Expect'), said(check.expect)],
    [t('Must not happen'), said(check.forbid)],
    [t('Retries'), [check.retry ? retryText(check.retry, t) : t('The source has no retry.')]],
    [t('Clean up'), said(check.cleanup)]
  ].filter(([, lines]) => lines.length > 0)
}

export function coverageLines({ state, tests, testsOmitted, evidence, next }, t = english) {
  const related = state === 'related_tests'
  return [
    t(COVERAGE[state], { count: tests.length + testsOmitted }),
    ...(related ? [t(EVIDENCE[evidence])] : []),
    t(NEXT[next])
  ]
}

/** One check as a review note. It names no command, so whoever reads it decides how to check it. */
export function noteText(check, coverage) {
  const { kind, name } = check.fault
  const part = (title, lines) => [title, ...lines.map((line) => `- ${line}`), '']
  const tests = coverage
    ? [...coverageLines(coverage), ...coverage.tests.map(({ path }) => path)]
    : []
  return [
    `Missing check: ${checkTitle(check)}`,
    `What if ${faultText(kind, name)}?`,
    '',
    'These expectations are guesses from the source. Nobody approved them.',
    '',
    ...checkParts(check).flatMap(([title, lines]) => part(title, lines)),
    ...(tests.length > 0 ? part('Tests', [...new Set(tests)]) : []),
    ...part('Sources', check.citations.map(placeText))
  ]
    .join('\n')
    .trim()
    .slice(0, MAX_NOTE)
}
