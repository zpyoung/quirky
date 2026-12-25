import type { Place, StartedAfter } from '../observed-flow/match-contract'
import {
  DRIFT_LIMITS,
  type Counterexample,
  type DriftAnswer,
  type DriftUnknown,
  type InsufficientEvidence,
  type RunRow,
  type ScenarioDrift
} from './drift-contract'

type Told = Omit<DriftAnswer, 'text'>

/** Digests stand for names, and their first letters are enough to tell them apart. */
const short = (digest: string): string => digest.slice(0, 8)

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const buildOf = ({ build }: Pick<RunRow, 'build'>): string =>
  `${build.kind === 'commit' ? 'commit' : 'file manifest'} ${short(build.digest)}`

/** What somebody could do to see it again. Nothing here runs or writes a test. */
export function reproductionText(
  tests: readonly Place[],
  run: Pick<RunRow, 'build' | 'environment'>,
  symbol: string,
  requirementId: string
): string {
  const named = tests.map((test) => `${test.symbol ?? 'the tests'} (${test.path})`).join(' and ')
  return [
    tests.length > 0
      ? `Run ${named} on ${buildOf(run)}, in the environment "${run.environment}".`
      : `No test is linked to this scenario. suggest_checks can draft one for a lost answer. Run it on ${buildOf(run)}, in the environment "${run.environment}".`,
    `Count how often one operation completes in ${symbol}.`,
    `Then ask for an independent review of ${requirementId}.`
  ].join(' ')
}

const UNKNOWN: Record<DriftUnknown, (evidence: InsufficientEvidence) => string> = {
  no_run: () => 'No recorded run of this workspace can be compared.',
  other_environment: ({ run }) => `Run ${run} is of an environment that this rule doesn't cover.`,
  build_not_indexed: ({ run }) =>
    `Run ${run} names a version that isn't indexed. refresh_index with tree "base" can index a commit that this checkout has.`,
  rule_outdated: () => 'The approved text changed since this rule was confirmed.',
  code_not_found: ({ run }) => `The linked function isn't in the version that run ${run} used.`,
  code_ambiguous: () =>
    'The linked function changed, and another one in that file has the same name, so nobody can say which one is meant.',
  no_span: ({ run }) =>
    `Run ${run} has no span of this function. That doesn't show that it didn't run.`,
  place_unknown: ({ run, count = 0 }) =>
    `${counted(count, 'span')} of run ${run} can be of this function, because the function isn't named.`,
  place_ambiguous: ({ run, count = 0 }) =>
    `${counted(count, 'span')} of run ${run} may be of this function, but their evidence doesn't settle it.`,
  run_incomplete: ({ run, held, expected }) =>
    typeof expected !== 'number'
      ? `Run ${run} doesn't say how many spans it made.`
      : expected === held
        ? `Run ${run} isn't complete: some of its spans were refused or name a parent that isn't there.`
        : `Run ${run} isn't complete: ${held} of ${expected} spans.`,
  no_operation_id: ({ run, count = 0 }) =>
    `${counted(count, 'span')} of this function in run ${run} without an operation ID.`,
  outcome_unknown: ({ run, count = 0 }) =>
    `${counted(count, 'span')} in run ${run} without a recorded outcome.`,
  nesting_unknown: ({ run }) =>
    `A parent span is missing or contradictory in run ${run}, so two spans can be one piece of work.`,
  nested_attempts: ({ run }) =>
    `One attempt ran inside another in run ${run}, so they can be one piece of work.`,
  several_steps: ({ run }) =>
    `Spans of one operation in run ${run} name different steps of this function, so they can be parts of one call.`,
  attempt_order_unknown: ({ run }) =>
    `A failed and a completed attempt in run ${run} have no known order.`,
  failed_after_completion: ({ run }) =>
    `An attempt in run ${run} failed after one had completed. Whether it had the effect again isn't known.`,
  attempts_failed: ({ run, count = 0 }) =>
    `${counted(count, 'attempt')} in run ${run} failed. Whether any of them had the effect isn't known.`,
  spans_left_out: ({ run }) => `Run ${run} has more spans than one question reads.`,
  limit_reached: () => 'This took too long, so something can be missing.',
  runs_unavailable: () => "Recorded runs couldn't be read.",
  result_stale: () =>
    "The independent review doesn't cover the files, the approved text and the checks as they are now.",
  result_unavailable: () => 'The independent review gave no usable result.',
  verification_unavailable: () => "The independent verifier couldn't judge this workspace."
}

const versionOf = ({ about }: Pick<Partial<RunRow>, 'about'>): string =>
  about === 'before' ? ' That is the version before.' : ''

const LIMITS: Readonly<Record<string, string>> = {
  baseline_unavailable: 'No earlier version was compared.',
  comparison_incomplete: 'The comparison of the two versions left something out.',
  configuration_not_recorded: "The runs don't say which configuration they used.",
  files_not_indexed:
    "Files the index leaves out, such as secret or very large ones, weren't compared.",
  steps_taken_as_complete: 'A step manifest is taken to name every step that the program records.',
  requirements_left_out: 'The objective has more requirements than one question reads.',
  time: 'This took too long, so something can be missing.',
  source_bytes: 'The code was too large to read all of it.'
}

const BASIS: Record<StartedAfter['basis'], string> = {
  sequence: 'number',
  parent: 'parent',
  link: 'link'
}

function attemptsOf({ observed: { spans, omitted } }: Counterexample): string {
  const nameOf = new Map(
    spans.map(({ span, sequence }) => [
      span,
      typeof sequence === 'number' ? String(sequence) : short(span)
    ])
  )
  const told = spans.map(({ span, outcome, startedAfter }) => {
    const said =
      outcome === 'reported_ok'
        ? 'reported success'
        : outcome === 'reported_error'
          ? 'reported an error'
          : 'has no recorded outcome'
    const [before] = startedAfter
    const order = before
      ? ` and started after span ${nameOf.get(before.span)} (by ${before.basis.map((one) => BASIS[one]).join(' and ')})`
      : ''
    return `Span ${nameOf.get(span)} ${said}${order}.`
  })
  return [...told, ...(omitted > 0 ? [`${counted(omitted, 'more span')}.`] : [])].join(' ')
}

function findingLines(finding: Counterexample): string[] {
  const { requirementId, scenarioId, expected, observed, coverage, reproduce } = finding
  const { run, operation, completions, place } = observed
  return [
    `Observed otherwise, ${requirementId} ${scenarioId} "${expected.title}": operation ${short(operation)} completed ${completions} times in ${place.symbol} (${place.path}) in run ${run.run} (${run.environment}). The spans don't show whether each one had the effect. The run says it used ${buildOf(run)}.${versionOf(run)} ${attemptsOf(finding)} This is one occurrence. It isn't a verdict.`,
    ...(coverage.conflicts > 0
      ? ['Some spans of this run arrived with two contents. The first one counts.']
      : []),
    `To reproduce it: ${reproduce.text}`
  ]
}

function proofLine({ requirementId, missingCheck, proof }: ScenarioDrift): string[] {
  if (missingCheck) {
    return [`Missing check: no independent review looked at ${requirementId}.`]
  }
  if (proof?.verified) {
    return [`An independent review of the current files found ${requirementId} met.`]
  }
  return proof?.contradicted
    ? [
        `An independent review of the current files found ${requirementId} ${proof.contradicted === 'partial' ? 'partly met' : 'not met'}.`
      ]
    : []
}

/** Null for `about` means that nobody can say of which version a run is. */
const hasNoRunOfThisVersion = ({ runs }: ScenarioDrift): boolean =>
  runs.length > 0 && runs.every(({ about }) => about === 'before' || about === 'another_version')

function scenarioLines(drift: ScenarioDrift): string[] {
  const { requirementId, scenarioId, title, rule, changes, changesOmitted, runs } = drift
  const of = (version: RunRow['about']) => runs.filter(({ about }) => about === version)
  const unseenIn = (version: RunRow['about']) =>
    drift.counterexamples.length > 0
      ? 0
      : of(version).filter(({ result }) => result === 'none_seen').length
  const [unseen, unseenBefore] = [unseenIn('this_index'), unseenIn('before')]
  const others = of('another_version').length
  const atLeast = drift.runsOmitted > 0 ? 'at least ' : ''
  const changed = (changes?.length ?? 0) + changesOmitted
  const cut = drift.insufficientOmitted + drift.retriesOmitted
  return [
    `${requirementId} ${scenarioId ?? ''}${title === null ? '' : ` "${title}"`}. Rule: each operation completes at most once in ${rule.place?.symbol ?? 'the linked function'}. Runs of: ${rule.expects.environments.join(', ')}.`,
    ...(rule.confirmedForEarlierCode
      ? ['A person confirmed this rule for an earlier version of this code.']
      : []),
    ...(changed > 0
      ? [
          `Code changed: ${counted(changed, 'change')} in the linked function since the compared version.`
        ]
      : []),
    ...(hasNoRunOfThisVersion(drift) ? ['No recorded run is of this version.'] : []),
    ...(unseen > 0
      ? [
          `No disagreement seen in ${atLeast}${counted(unseen, 'run')}. That doesn't verify the requirement.`
        ]
      : []),
    ...(unseenBefore > 0
      ? [
          `No disagreement seen in ${atLeast}${counted(unseenBefore, 'run')} of the version before. That says nothing about this version.`
        ]
      : []),
    ...drift.retries.map(
      ({ run, about, operation, failed, failedOmitted, insideCompleted }) =>
        `Tried again: operation ${short(operation)} failed ${counted(failed.length + failedOmitted, 'time')} and then completed once in run ${run}.${versionOf({ about })} Whether a failed attempt already had the effect isn't known.${insideCompleted ? ' A step inside a failed attempt completed.' : ''}`
    ),
    ...drift.insufficient.map(
      (evidence) => `Not known: ${UNKNOWN[evidence.reason](evidence)}${versionOf(evidence)}`
    ),
    ...(cut > 0 ? [`${counted(cut, 'more reason')} left out.`] : []),
    ...(others > 0 ? [`Runs of other versions: ${atLeast}${others}.`] : []),
    ...proofLine(drift)
  ]
}

function linesOf(answer: Told): string[] {
  const { rules, findings, scenarios, omitted, limits, observed } = answer
  if (rules.total === 0) {
    return [
      `No scenario has a confirmed rule for recorded runs, so none was read. ${counted(rules.scenariosWithout, 'scenario')} without one.`
    ]
  }
  const left = [
    ...(omitted.findings > 0 ? [counted(omitted.findings, 'finding')] : []),
    ...(omitted.scenarios > 0 ? [counted(omitted.scenarios, 'rule')] : []),
    ...(omitted.runs > 0 ? [counted(omitted.runs, 'run')] : [])
  ]
  return [
    `${counted(rules.total, 'confirmed rule')} held against recorded runs.${rules.scenariosWithout > 0 ? ` ${counted(rules.scenariosWithout, 'scenario')} without one.` : ''}`,
    ...(left.length > 0 ? [`Left out of this answer: ${left.join(', ')}.`] : []),
    ...findings.flatMap(findingLines),
    ...scenarios.flatMap(scenarioLines),
    ...(observed === 'runs' || limits.length > 0
      ? [`Limits: ${limits.map((limit) => LIMITS[limit] ?? limit).join(' ')}`]
      : [])
  ]
}

const CUT = 'This text is cut. The fields of the answer have the rest.'

/** The whole answer in words that never turn an open question into a pass. */
export function driftText(answer: Told): string {
  const lines = linesOf(answer)
  const text = lines.join('\n')
  if (text.length <= DRIFT_LIMITS.textLength) {
    return text
  }
  let kept = ''
  for (const line of lines) {
    if (kept.length + line.length + CUT.length + 1 > DRIFT_LIMITS.textLength) {
      break
    }
    kept += `${line}\n`
  }
  return `${kept}${CUT}`
}
