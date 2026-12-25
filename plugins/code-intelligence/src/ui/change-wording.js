const KINDS = {
  retry_limit_changed: 'Retry limit changed',
  retry_condition_changed: 'Retries under another condition',
  retry_delay_changed: 'Retry delay changed',
  retry_added: 'Retries added',
  retry_removed: 'Retries removed',
  catch_removed: 'Errors no longer caught',
  guard_inverted: 'Condition reversed',
  limit_changed: 'Limit changed',
  guard_removed: 'Condition removed',
  guard_added: 'Condition added',
  guard_changed: 'Condition changed',
  wait_changed: 'Waiting changed',
  write_added: 'Write added',
  write_removed: 'Write removed',
  target_changed: 'Calls something else',
  order_changed: 'Order changed',
  exit_added: 'Early exit added',
  exit_removed: 'Early exit removed',
  exit_changed: 'Result changed',
  catch_added: 'Errors now caught',
  call_added: 'Call added',
  call_removed: 'Call removed',
  function_removed: 'Function removed',
  function_added: 'Function added',
  match_ambiguous: 'Function split or merged',
  step_moved: 'Step moved',
  function_moved: 'Function moved',
  code_changed: 'Code changed in a way the analyzer can’t explain'
}

const RISKS = {
  sustained_polling: 'It could keep repeating for as long as its condition holds',
  later_failures_reach_callers: 'Failures could now reach its callers',
  calls_can_overlap: 'Calls could now overlap',
  later_steps_can_start_first: 'Later steps could start before this one ends',
  write_newly_reachable: 'A write could now happen where it didn’t before',
  call_can_be_skipped: 'A call could now be skipped'
}

const UNKNOWNS = {
  dynamic_call: 'What a call reaches is decided while it runs',
  ambiguous_call: 'A call could reach more than one place',
  unresolved_call: 'A call couldn’t be followed',
  callback_may_not_run: 'A callback may never run',
  unmodeled_code: 'Some of this code wasn’t analyzed',
  limit_source_unproven: 'Where the limit comes from isn’t clear',
  delay_source_unproven: 'Where the delay comes from isn’t clear',
  matched_by_similarity: 'The two versions were matched because they look alike',
  callers_not_found: 'Nothing that calls this was found',
  callers_not_followed: 'Not every caller was followed'
}

const HANDLING = {
  awaited: 'Waits for the result',
  joined: 'Waits together with others',
  returned: 'Returns the promise',
  detached: 'Doesn’t wait for the result'
}

const OUTCOMES = {
  added: 'Added step',
  removed: 'Removed step',
  conditional: 'Now depends on a condition',
  reordered: 'In another order',
  waiting: 'Waits differently',
  moved: 'Moved step',
  touched: 'Affected step'
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

function delayText({ kind, ms }, t) {
  if (ms === undefined) {
    return t('Computed delay')
  }
  const text = { capped: 'Delay up to {ms} ms', fixed: 'Delay {ms} ms' }[kind]
  return t(text ?? 'Computed delay, {ms} ms', { ms })
}

/** What one version says, only as far as the other one says something else. */
function sideFacts(side, other, t) {
  if (!side) {
    return t('Not there')
  }
  const { limit, delay, handling, order, value, conditions } = side
  const differs = (property) => !other || !same(side[property], other[property])
  const facts = [
    ...(limit === undefined
      ? []
      : [
          [
            'limit',
            limit === null
              ? t('No limit found')
              : t('Limit {value}', {
                  value: limit.label ? `${limit.value} (${limit.label})` : limit.value
                })
          ]
        ]),
    ...(delay ? [['delay', delayText(delay, t)]] : []),
    ...(value === undefined ? [] : [['value', value]]),
    ...(handling ? [['handling', t(HANDLING[handling])]] : []),
    ...(order && differs('order')
      ? [['order', t('Order: {names}', { names: order.join(', ') })]]
      : []),
    ...(conditions.length > 0
      ? [['conditions', t('Runs when {conditions}', { conditions: conditions.join(' && ') })]]
      : differs('conditions')
        ? [['conditions', t('Runs every time')]]
        : [])
  ]
  const telling = facts.filter(([property]) => differs(property))
  return (telling.length > 0 ? telling : facts).map(([, text]) => text).join('. ')
}

export const changeName = (kind, t) => t(KINDS[kind])

function changeText({ change }, t) {
  const { kind, path, symbol, materiality, unknowns, unknownsOmitted } = change
  const unclear = unknowns.length + unknownsOmitted
  return {
    name: changeName(kind, t),
    about: [
      ...(symbol === null ? [] : [symbol]),
      path,
      ...(materiality === 'high' ? [t('Likely to matter most')] : []),
      ...(unclear > 0 ? [t('Not clear: {count}', { count: unclear })] : [])
    ]
  }
}

function evidenceText({ label, code, name, count }, t) {
  switch (label) {
    case 'risk':
      return { name: t(RISKS[code]), about: [t('Could follow')] }
    case 'unknown':
      return { name: t(UNKNOWNS[code]), about: [t('Unclear'), ...(name ? [name] : [])] }
    case 'outcomes_omitted':
      return { name: t('More steps that aren’t listed: {count}', { count }), about: [] }
    case 'unknowns_omitted':
      return { name: t('More that isn’t clear: {count}', { count }), about: [] }
    default:
      return {
        name: t('Tests that call this code: {count}', { count }),
        about: [t('This comparison ran none of them')]
      }
  }
}

function captureText({ before, after }, language, t) {
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  return t(
    'These are two saved captures, from {before} and {after}. They can include other edits.',
    { before: time.format(before), after: time.format(after) }
  )
}

/** What a comparison left out or can't be sure of. It is said even when nothing changed. */
export function omissionTexts({ omitted, notCompared, partial, capturedAt }, language, t) {
  return [
    ...(capturedAt ? [captureText(capturedAt, language, t)] : []),
    ...(omitted > 0 ? [t('Changes that aren’t listed: {count}', { count: omitted })] : []),
    ...(notCompared > 0
      ? [t('Changed files that couldn’t be compared: {count}', { count: notCompared })]
      : []),
    ...(partial ? [t('Part of the code couldn’t be compared.')] : [])
  ]
}

/** What an item of a comparison says, or null for an item that isn't part of one. */
export function changeItemText(item, t) {
  switch (item.kind) {
    case 'change':
      return changeText(item, t)
    case 'side': {
      const { change, side } = item
      const other = change[side === 'before' ? 'after' : 'before']
      return {
        name: sideFacts(change[side], other, t),
        about: [t(side === 'before' ? 'Before' : 'After')]
      }
    }
    case 'outcome':
      return { name: item.outcome.name, about: [t(OUTCOMES[item.outcome.change])] }
    case 'evidence':
      return evidenceText(item, t)
    case 'omission':
      return { name: item.text, about: [] }
    default:
      return null
  }
}
