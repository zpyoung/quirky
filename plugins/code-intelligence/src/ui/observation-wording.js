const UNKNOWN_STEPS = {
  no_span: 'No span here, so it is not known whether this ran',
  not_instrumented: 'Not instrumented, so it is not known whether this ran',
  instrumentation_unknown: 'Not known whether this is instrumented or ran'
}

const UNMATCHED = {
  outside_flow: 'Not on this path',
  no_step_manifest: 'Its step manifest is missing',
  step_manifest_not_given: 'Its step manifest is missing',
  source_map_not_given: 'Its source map is missing',
  step_not_declared: "The step manifest doesn't name it",
  conflicting_evidence: 'What it says about its code contradicts itself',
  limit_reached: 'This took too long, so something can be missing.'
}

const MATCHES = {
  explicit: 'Named by the run',
  inferred: 'Worked out, not named by the run',
  ambiguous: 'Several places fit, and none is chosen'
}

const OUTCOMES = {
  reported_ok: 'Reported no error',
  reported_error: 'Reported an error',
  unknown: 'Reported no outcome'
}

const EARLIER = {
  sequence: 'Started after {span}, by its number',
  parent: 'Started inside {span}',
  link: 'Started after {span}, which it links to'
}

const GAPS = {
  missing_parent: 'The span it started in is missing',
  missing_link: 'A span it links to is missing',
  repeated_sequence: 'Its number was used twice, so it orders nothing',
  conflicting_order: 'Its parent and links contradict each other'
}

const ATTEMPTS = {
  linked: '{place}: {count} attempts, where each later one repeats an earlier one: {spans}',
  sequence: '{place}: {count} times in this order, not known to be repeats: {spans}',
  unordered: '{place}: {count} times in no known order: {spans}'
}

const ENDED =
  'This recorded run is no longer available. It was erased, expired or lost its workspace.'
const CHANGED = 'The recorded run or the index changed. Show the path again.'
const REFUSALS = {
  erased: ENDED,
  approval_not_found: ENDED,
  build_mismatch:
    'This run recorded another build than this index, so none of it is shown. Choose an index of that commit.',
  build_not_proven:
    "This index doesn't prove which commit it is of, so none of the run is shown. Choose the last commit instead.",
  another_workspace: 'This run was recorded for another workspace.',
  generation_unavailable: 'This index was replaced. Search again to use the current one.',
  spans_changed: CHANGED,
  answer_changed: CHANGED,
  cursor_of_another_question: CHANGED,
  invalid_argument: "Those file paths can't be used. Name up to 4 files inside the workspace."
}

export const shortId = (id) => id.slice(0, 7)

/** Whether a refusal means that nothing of the run may stay on the screen or be asked for again. */
export const isEnded = (reason) => REFUSALS[reason] === ENDED

export const endedText = (t) => t(ENDED)

export const refusalText = (reason, t) =>
  t(REFUSALS[reason] ?? "Couldn't show the recorded path. Try again.")

/** One run can have a recording of each program, and of each member of a workstream. */
export const runName = ({ run, source, member }) =>
  [run, source, member].filter(Boolean).join(' · ')

export function runText({ binding }) {
  const { environment, build } = binding
  return [runName(binding), environment, shortId(build.digest)].join(' · ')
}

/**
 * Names spans by the number their program gave them. A number that was used twice names none, and a
 * span that isn't loaded yet only has its ID.
 */
export function spanNames(spans, t) {
  const programs = [...new Set([...spans.values()].map(({ stream }) => stream))]
  return (id) => {
    const { sequence, stream, gaps = [] } = spans.get(id) ?? {}
    if (typeof sequence !== 'number' || gaps.includes('repeated_sequence')) {
      return t('Span {number}', { number: shortId(id) })
    }
    return programs.length > 1
      ? t('Span {number} of program {program}', {
          number: sequence,
          program: programs.indexOf(stream) + 1
        })
      : t('Span {number}', { number: sequence })
  }
}

/** What the run shows of one step. A step without a span is never said to have been skipped. */
export function stepWords({ observation: { status, reason, spans, omitted = 0 } }, path, t) {
  const names = [
    ...spans.map(path.nameOf),
    ...(omitted > 0 ? [t('{count} more', { count: omitted })] : [])
  ].join(', ')
  switch (status) {
    case 'observed':
      return [
        t('Recorded: {spans}', { spans: names }),
        ...(spans.some((id) => path.failed.has(id))
          ? [t('Reported an error. Whether its work was done is not known')]
          : [])
      ]
    case 'ambiguous':
      return [t('Unclear, because several steps fit: {spans}', { spans: names })]
    default:
      return [t(UNKNOWN_STEPS[reason] ?? UNKNOWN_STEPS.instrumentation_unknown)]
  }
}

/** How a span ended by its own account, and the spans that started before it for sure. */
export const attemptWords = ({ outcome, startedAfter }, nameOf, t) => [
  t(OUTCOMES[outcome]),
  ...startedAfter.map(({ span, basis }) => t(EARLIER[basis], { span: nameOf(span) }))
]

export function spanWords({ match, outcome, gaps, startedAfter }, path, t) {
  const { status, reason } = match
  return [
    ...(match.place?.symbol ? [match.place.path] : []),
    t(
      status === 'unmatched'
        ? (UNMATCHED[reason] ?? 'It names no code that this index has')
        : MATCHES[status]
    ),
    ...attemptWords({ outcome, startedAfter }, path.nameOf, t),
    ...gaps.map((gap) => t(GAPS[gap] ?? 'It was recorded with gaps'))
  ]
}

export function attemptText({ place, relation, spans, omitted }, path, t) {
  return t(ATTEMPTS[relation], {
    place: place.symbol ?? place.path,
    count: spans.length + omitted,
    spans: [
      ...spans.map(({ span }) => path.nameOf(span)),
      ...(omitted > 0 ? [t('{count} more', { count: omitted })] : [])
    ].join(', ')
  })
}

export function failureText({ span, repeatedBy }, path, t) {
  return [
    t('{span} reported an error. Whether its work was done is not known.', {
      span: path.nameOf(span)
    }),
    ...(repeatedBy.length > 0
      ? [t('Repeated by {spans}.', { spans: repeatedBy.map(path.nameOf).join(', ') })]
      : [])
  ].join(' ')
}

const holeText = ({ from, to }) => (from === to ? String(from) : `${from}–${to}`)

/** What is missing from the run and from this answer, one fact a line. */
export function coverageLines({ coverage, limits, omitted, total, reason }, t) {
  const { steps, spans, matches, streams, omittedStreams, refused, missingParents } = coverage
  const holes = streams.flatMap(({ missing }) => missing.map(holeText))
  const sampled = streams.flatMap(({ sampling }) =>
    typeof sampling === 'number' && sampling < 1 ? [sampling] : []
  )
  const rejected = Object.values(refused).reduce((sum, one) => sum + one, 0)
  const cut = [...Object.values(omitted), omittedStreams].some(Boolean)
  const lines = [
    [reason === 'no_spans', 'No spans of this run were imported yet.'],
    [
      true,
      'Steps: {total}. Recorded: {observed}. Unclear: {ambiguous}. Not known: {unknown}.',
      { ...steps, total: total.steps }
    ],
    typeof steps.instrumented === 'number'
      ? [true, 'Steps that the step manifest names: {count}.', { count: steps.instrumented }]
      : [true, 'Which steps are instrumented is not known, because a step manifest is missing.'],
    typeof spans.expected === 'number'
      ? [true, 'Spans here: {held} of {expected}.', spans]
      : [true, 'Spans here: {held}. How many the run made is not known.', spans],
    [
      holes.length > 0,
      'Numbers missing from the sequence: {numbers}.',
      { numbers: holes.join(', ') }
    ],
    [streams.some(({ omittedMissing }) => omittedMissing > 0), 'More numbers are missing.'],
    [
      sampled.length > 0,
      'Only a share of the spans was kept: {percent}%.',
      { percent: Math.round(Math.min(...sampled) * 100) }
    ],
    [
      missingParents > 0,
      'Spans that started in a missing one: {count}.',
      { count: missingParents }
    ],
    [rejected > 0, 'Spans that were refused at import: {count}.', { count: rejected }],
    [matches.unmatched > 0, 'Spans that fit no step here: {count}.', { count: matches.unmatched }],
    [limits.length > 0 || cut, 'This answer is incomplete, so steps or spans can be missing.']
  ]
  return lines.flatMap(([holds, text, values]) => (holds ? [t(text, values)] : []))
}

/** Files that were named and not used, in the order they were given. */
export function unusedFiles(used, files, t) {
  return used.flatMap(({ reason }, at) =>
    reason
      ? [
          t(
            reason === 'not_recorded_by_run'
              ? "The run didn't record this file, so it isn't used: {file}"
              : "This file can't be used: {file}",
            { file: files[at] }
          )
        ]
      : []
  )
}

export function evidenceText({ id, trace, operation, durationMicros, source, gaps }, path, t) {
  return [
    path.nameOf(id),
    typeof durationMicros === 'number' ? `${durationMicros / 1000} ms` : t('Duration not known'),
    t('Trace {id}', { id: shortId(trace) }),
    ...(operation ? [t('Operation {id}', { id: shortId(operation) })] : []),
    ...(source?.position ? [t('Line {line} of the recorded file', source.position)] : []),
    ...gaps.map((gap) => t(GAPS[gap] ?? 'It was recorded with gaps'))
  ].join(' · ')
}
