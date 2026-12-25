export const CATEGORIES = {
  stopped: 'Stops',
  unreachable: 'Left out by the handler',
  independent: 'Goes on',
  recovered: 'Recovers',
  affected: 'Can change',
  unknown: 'Not known'
}

const UNCERTAIN = 'Not certain from the source'
const NO_WAIT = "Doesn't wait for the step"
const BRANCH = 'Depends on which branch runs'
const REASONS = {
  waits_for_failed_step: 'Waits for the step that fails',
  handler_exits: 'The handler ends before it',
  fallback_runs: 'Runs as the fallback',
  continues_after_fallback: 'Runs after the fallback',
  precedes_failure: 'Runs before the failure',
  started_alongside: NO_WAIT,
  not_waited_for: NO_WAIT,
  runs_in_finally: 'Runs in any case',
  handler_rethrows: 'The handler passes the failure on',
  depends_on_branch: BRANCH,
  handler_outcome_varies: BRANCH,
  after_retries: 'Runs once the attempts end',
  fallback_value: 'Runs with a fallback value'
}

const NOTES = {
  effect_before_failure: 'Its effect can already be there',
  repeated: 'A retry runs it again',
  retry_can_reach_it: 'A later attempt can reach it',
  no_idempotency_evidence: 'No key was found that stops a second effect',
  may_compensate: 'Its name says that it undoes something',
  cancels: 'Stops timers or work'
}

const RECOVERIES = {
  catch: '{name} catches the failure',
  rejection_handler: '{name} handles the failure of the promise',
  settled_join: '{name} waits for every result, failed or not',
  finally: '{name} always runs its last part'
}

const RISKS = {
  duplicate_dispatch:
    'A retry can start {name} twice, because the first request can have been carried out.',
  no_retry_cap_found: '{name} can be tried again without an end, because no limit was found.',
  missing_handler: 'Nothing in the source handles the failure of {name}.',
  repeats_effect: '{name} can have its effect twice, because a retry runs it again.',
  leaves_effect: '{name} can already have had its effect when the step fails.',
  stops_step: '{name} no longer runs.'
}

const UNKNOWNS = {
  search_truncated: 'The search was cut short',
  dispatch_not_resolved: 'It is not known what this runs',
  callers_not_found: 'No caller was found',
  fallback_not_read: "The fallback couldn't be read",
  limit_source_unproven: 'It is not known where the limit comes from',
  delay_source_unproven: 'It is not known where the pause comes from',
  may_repeat_for_another_item: 'It can repeat for another item instead'
}

const LEFT_OUT = 'More of this was left out: {count}'
const INDEX_GONE = 'This index was replaced. Search again to use the current one.'
const TOO_SLOW = 'This took too long, so something can be missing.'
const REFUSALS = {
  target_changed: INDEX_GONE,
  answer_changed: INDEX_GONE,
  generation_unavailable: INDEX_GONE,
  cursor_of_another_question: INDEX_GONE,
  target_not_found: "The index can't fail this step. Choose a call or a function.",
  start_not_found: "The index can't fail this step. Choose a call or a function.",
  target_not_reached: 'No path from here reaches this step. Choose a step nearer to the start.',
  limit_reached: TOO_SLOW
}

const UNREACHABLE = "Couldn't reach Code Intelligence. Try again."
const PLACE_CHANGED =
  'This code changed after it was indexed. Update the index, then add the check.'
const NOTE_REFUSALS = {
  changed: PLACE_CHANGED,
  missing: PLACE_CHANGED,
  offline: "Couldn't read this source. Try again.",
  unsupported:
    "This workspace is on another computer, so a check can't be added to its notes here.",
  remote: "This workspace is on another computer, so a check can't be added to its notes here.",
  too_many_notes: 'This workspace has no room for more suggested notes. Remove some first.',
  workspace: 'This workspace is no longer available.',
  check_unavailable: 'The index no longer suggests this check. Show the failure again.',
  generation_unavailable: INDEX_GONE
}

export const refusalText = (reason, t) => t(REFUSALS[reason] ?? UNREACHABLE)
export const noteRefusalText = (reason, t) => t(NOTE_REFUSALS[reason] ?? UNREACHABLE)

export function stepWords({ category, reason, notes, through }, t) {
  return [
    t(CATEGORIES[category]),
    t(REASONS[reason] ?? UNCERTAIN),
    ...(through.length > 0 ? [t('In {name}', { name: through.join(' > ') })] : []),
    ...notes.map((note) => t(NOTES[note]))
  ]
}

export function countsText(summary, t) {
  return Object.keys(CATEGORIES)
    .filter((category) => summary[category] > 0)
    .map((category) => `${t(CATEGORIES[category])}: ${summary[category]}`)
    .join(' · ')
}

/** Everything about what takes the failure, as rows of a text and the lines behind it. */
export function recoveryRows({ frames }, t) {
  return frames.flatMap((frame) =>
    frame.recoveries.map(({ kind, citations }) => ({
      text: t(RECOVERIES[kind], { name: frame.function.symbol ?? frame.function.path }),
      citation: citations[0]
    }))
  )
}

/** The first thing that can go wrong for good, before what merely stops. */
export function firstRisk({ flows, risks, retries, steps }, t) {
  const say = (kind, name, citation) => ({ text: t(RISKS[kind], { name }), citation })
  const [risk] = risks
  if (risk) {
    const repeated = retries.find(({ id }) => id === risk.retry)?.repeats
    const name = risk.kind === 'no_retry_cap_found' ? repeated : null
    return say(risk.kind, name ?? flows[0].failed.name, risk.citations[0])
  }
  const noted = (note) => steps.find(({ notes }) => notes.includes(note))
  const kinds = [
    ['repeats_effect', noted('no_idempotency_evidence')],
    ['leaves_effect', noted('effect_before_failure')],
    ['stops_step', steps.find(({ category }) => category === 'stopped')]
  ]
  const [kind, step] = kinds.find(([, found]) => found) ?? []
  return step ? say(kind, step.name, step.citation) : null
}

export function unknownRows({ unknowns, omitted }, t) {
  const left = Object.values(omitted).reduce((sum, count) => sum + count, 0)
  return [
    ...unknowns.map(({ reason, name, path, range }) => ({
      text: [name, t(UNKNOWNS[reason] ?? UNCERTAIN), ...(path ? [`${path}:${range[0]}`] : [])]
        .filter(Boolean)
        .join(' · ')
    })),
    ...(left > 0 ? [{ text: t(LEFT_OUT, { count: left }) }] : [])
  ]
}
