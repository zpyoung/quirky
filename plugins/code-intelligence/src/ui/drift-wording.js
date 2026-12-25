import { attemptWords, runName, runText, shortId } from './observation-wording.js'
import { placeText } from './requirement-wording.js'

/** Why a run settles nothing. None of these says that the code does what was approved. */
const UNKNOWN = {
  no_run: 'No recorded run of this workspace can be compared.',
  rule_outdated: 'The approved text changed since this rule was confirmed.',
  code_not_found: "The linked function isn't in the version that run {run} used.",
  code_ambiguous:
    'The linked function changed, and another one in that file has the same name, so nobody can say which one is meant.',
  no_span: "Run {run} has no span of this function. That doesn't show that it didn't run.",
  place_unknown:
    "Spans of run {run} that don't say which function they belong to, so one can be of this function: {count}",
  place_ambiguous:
    "Spans of run {run} that may be of this function, but their evidence doesn't settle it: {count}",
  no_operation_id: 'Spans of this function in run {run} that name no operation: {count}',
  outcome_unknown: "Spans in run {run} that don't say how they ended: {count}",
  nesting_unknown:
    'A parent span is missing or contradictory in run {run}, so two spans can be one piece of work.',
  nested_attempts: 'One attempt ran inside another in run {run}, so they can be one piece of work.',
  several_steps:
    'Spans of one operation in run {run} name different steps of this function, so they can be parts of one call.',
  attempt_order_unknown: 'A failed and a completed attempt in run {run} have no known order.',
  failed_after_completion:
    "An attempt in run {run} failed after one had completed. Whether it had the effect again isn't known.",
  attempts_failed:
    "Attempts that failed in run {run}: {count}. Whether any of them had the effect isn't known.",
  spans_left_out: 'Run {run} has more spans than one question reads.',
  limit_reached: 'This took too long, so something can be missing.',
  runs_unavailable: "Recorded runs couldn't be read."
}

const TOO_SLOW = 'This took too long, so something can be missing.'
const LIMITS = {
  configuration_not_recorded: "The runs don't say which configuration they used.",
  files_not_indexed:
    "Files that the index leaves out, such as secret or very large ones, weren't compared.",
  time: TOO_SLOW,
  source_bytes: TOO_SLOW
}

const isOther = ({ about }) => about === 'another_version'
const isBefore = ({ about }) => about === 'before'
/** Not said of a run with an unknown version, since that one can be the version on the screen. */
const isElsewhere = (run) => isOther(run) || isBefore(run)
const versionText = (one, t) =>
  isBefore(one) ? [t('Run {run} is of the version before.', { run: one.run })] : []

function incompleteText({ run, held, expected }, t) {
  if (typeof expected !== 'number') {
    return t("Run {run} doesn't say how many spans it made.", { run })
  }
  return expected === held
    ? t("Run {run} isn't complete: some of its spans were refused or started in a missing one.", {
        run
      })
    : t("Run {run} isn't complete: {held} of {expected} spans.", { run, held, expected })
}

function unknownText(evidence, runs, t) {
  const { reason, run, approvalId, count } = evidence
  const known = runs.find((one) => approvalId !== undefined && one.approvalId === approvalId)
  switch (reason) {
    case 'run_incomplete':
      return incompleteText(evidence, t)
    case 'other_environment':
      return known
        ? t("Run {run} is of {environment}, which this rule doesn't cover.", known)
        : t("Run {run} is of an environment that this rule doesn't cover.", { run })
    case 'build_not_indexed':
      return known?.build.kind === 'commit'
        ? t("Run {run} says it used commit {commit}, which isn't indexed.", {
            run,
            commit: shortId(known.build.digest)
          })
        : t("Run {run} names a version that isn't indexed.", { run })
    default:
      return t(UNKNOWN[reason], { run, count })
  }
}

/** Everything that stays open about one rule, also when no run is of the version on the screen. */
export function unknownTexts({ insufficient, insufficientOmitted, runs }, t) {
  return [
    ...(runs.length > 0 && runs.every(isElsewhere)
      ? [t('No recorded run is of this version.')]
      : []),
    ...insufficient.map((evidence) =>
      [unknownText(evidence, runs, t), ...versionText(evidence, t)].join(' ')
    ),
    ...(insufficientOmitted > 0
      ? [t('More of this was left out: {count}', { count: insufficientOmitted })]
      : [])
  ]
}

export function ruleText({ rule: { place, expects, confirmedForEarlierCode } }, t) {
  const environments = expects.environments.join(', ')
  return [
    place
      ? t('Each operation completes at most once in {symbol}. Runs of: {environments}.', {
          symbol: place.symbol,
          environments
        })
      : t(
          'Each operation completes at most once in the linked function. Runs of: {environments}.',
          {
            environments
          }
        ),
    ...(confirmedForEarlierCode
      ? [t('A person confirmed this rule for an earlier version of this code.')]
      : [])
  ].join(' ')
}

/** What one run shows. A completed call isn't known to have had its effect. */
export function findingText({ observed }, t) {
  const { run, operation, completions } = observed
  const { environment, build } = run
  return [
    t(
      "Operation {operation} completed {count} times in run {run} ({environment}). The spans don't show whether each one had the effect.",
      { operation: shortId(operation), count: completions, run: runName(run), environment }
    ),
    build.kind === 'commit'
      ? t('The run says it used commit {commit}.', { commit: shortId(build.digest) })
      : t('The run says it used the files with the manifest {digest}.', {
          digest: shortId(build.digest)
        }),
    ...(isBefore(run) ? [t('That is the version before.')] : [])
  ].join(' ')
}

/** The attempts in the order they are known in. Two programs can count with the same numbers. */
export function attemptsText({ observed: { spans, omitted } }, t) {
  const numbers = new Map(spans.map(({ span, sequence }) => [span, sequence]))
  const nameOf = (id) => {
    const number = numbers.get(id)
    const isOne = spans.filter(({ sequence }) => sequence === number).length === 1
    return t('Span {number}', {
      number: typeof number === 'number' && isOne ? number : shortId(id)
    })
  }
  return [
    ...spans.map(({ span, outcome, startedAfter: [earlier] }) => {
      const startedAfter = (earlier?.basis ?? []).map((basis) => ({ span: earlier.span, basis }))
      return `${nameOf(span)}: ${attemptWords({ outcome, startedAfter }, nameOf, t).join(', ')}`
    }),
    ...(omitted > 0 ? [t('{count} more', { count: omitted })] : [])
  ].join(' · ')
}

export const occurrenceText = ({ coverage }, t) =>
  [
    ...(coverage.conflicts > 0
      ? [t('Some spans of this run arrived with two contents. The first one counts.')]
      : []),
    t("This is one occurrence. It isn't a verdict.")
  ].join(' ')

export const retryText = ({ run, about, operation, failed, failedOmitted, insideCompleted }, t) =>
  [
    t(
      "Operation {operation} failed and then completed in run {run}. Failed attempts: {count}. Whether one of them already had the effect isn't known.",
      { run, operation: shortId(operation), count: failed.length + failedOmitted }
    ),
    ...versionText({ run, about }, t),
    ...(insideCompleted ? [t('A step inside a failed attempt completed.')] : [])
  ].join(' ')

/** Runs that were whole and show no disagreement, which verifies nothing. */
export function unseenTexts({ counterexamples, runs, runsOmitted }, t) {
  const unseen = runs.filter(({ result }) => counterexamples.length === 0 && result === 'none_seen')
  const before = unseen.filter(isBefore).length
  const count = unseen.filter((run) => !isElsewhere(run)).length
  const text =
    runsOmitted > 0
      ? "Runs that show no disagreement: at least {count}. That doesn't verify the requirement."
      : "Runs that show no disagreement: {count}. That doesn't verify the requirement."
  return [
    ...(count > 0 ? [t(text, { count })] : []),
    ...(before > 0
      ? [
          t(
            'Runs of the version before that show no disagreement: {count}. That says nothing about this version.',
            { count: before }
          )
        ]
      : [])
  ]
}

export function reproductionText({ requirementId, observed: { run, place }, reproduce }, t) {
  const { build, environment } = run
  const tests = reproduce.tests.map(placeText).join(', ')
  return [
    tests ? t('Run {tests}.', { tests }) : t('No test is linked to this scenario.'),
    build.kind === 'commit'
      ? t('Use commit {commit} and the environment {environment}.', {
          commit: shortId(build.digest),
          environment
        })
      : t('Use the same files and the environment {environment}.', { environment }),
    t('Count how often one operation completes in {symbol}.', { symbol: place.symbol }),
    t('Then ask for an independent review of {id}.', { id: requirementId })
  ].join(' ')
}

export const otherRuns = ({ runs }) =>
  runs.filter(isOther).map((run) => ({ id: run.approvalId, text: runText({ binding: run }) }))

/** What the comparison can't know, or null when there was no run to compare. */
export function limitsText(
  { rule, runs, runsOmitted },
  { observed, limits, omitted },
  isCompared,
  t
) {
  if (observed !== 'runs') {
    return null
  }
  const own = runs.filter((run) => !isElsewhere(run))
  const settled = own.filter(({ result }) => result !== 'unknown').length
  const left = runsOmitted + omitted.runs
  return [
    ...(own.length > 0
      ? [t('Runs that gave an answer: {count} of {total}.', { count: settled, total: own.length })]
      : []),
    ...(left > 0 ? [t('Runs not shown here: {count}.', { count: left })] : []),
    ...new Set(limits.flatMap((limit) => (limit in LIMITS ? [t(LIMITS[limit])] : []))),
    ...(rule.expects.steps
      ? [t('The step manifest is taken to name every step that the program records.')]
      : []),
    ...(isCompared ? [] : [t('No earlier version was compared.')])
  ].join(' ')
}
