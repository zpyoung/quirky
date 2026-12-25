import type {
  BehaviorChange,
  BehaviorChangeKind,
  BehaviorReview,
  BehaviorRisk,
  BehaviorSide,
  BehaviorUnknown
} from './behavior-review'

type Delay = NonNullable<BehaviorSide['delay']>
type Handling = NonNullable<BehaviorSide['handling']>

/** The words a change is told in, so a host's text and a client's own language share one grammar. */
export type BehaviorWords = {
  kinds: Record<BehaviorChangeKind, string>
  risks: Record<BehaviorRisk, string>
  unknowns: Record<BehaviorUnknown, string>
  handling: Record<Handling, string>
  limit: (value: string) => string
  noLimit: string
  delay: (kind: Delay['kind'], ms: number | null) => string
  runsWhen: (conditions: string) => string
  always: string
  order: (names: string) => string
  absent: string
}

export const ENGLISH_BEHAVIOR_WORDS: BehaviorWords = {
  kinds: {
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
  },
  risks: {
    sustained_polling: 'It could keep repeating for as long as its condition holds',
    later_failures_reach_callers: 'Failures could now reach its callers',
    calls_can_overlap: 'Calls could now overlap',
    later_steps_can_start_first: 'Later steps could start before this one ends',
    write_newly_reachable: 'A write could now happen where it didn’t before',
    call_can_be_skipped: 'A call could now be skipped'
  },
  unknowns: {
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
  },
  handling: {
    awaited: 'Waits for the result',
    joined: 'Waits together with others',
    returned: 'Returns the promise',
    detached: 'Doesn’t wait for the result'
  },
  limit: (value) => `Limit ${value}`,
  noLimit: 'No limit found',
  delay: (kind, ms) =>
    ms === null
      ? 'Computed delay'
      : kind === 'capped'
        ? `Delay up to ${ms} ms`
        : kind === 'fixed'
          ? `Delay ${ms} ms`
          : `Computed delay, ${ms} ms`,
  runsWhen: (conditions) => `Runs when ${conditions}`,
  always: 'Runs every time',
  order: (names) => `Order: ${names}`,
  absent: 'Not there'
}

/** Whether both versions say the same about one property, which is then not what changed. */
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** What one version says, leading with what the other version says differently. */
export function behaviorSideText(
  change: BehaviorChange,
  name: 'before' | 'after',
  words: BehaviorWords
): string {
  const side = change[name]
  if (!side) {
    return words.absent
  }
  const other = change[name === 'before' ? 'after' : 'before']
  const differs = (property: keyof BehaviorSide) => !other || !same(side[property], other[property])
  const { limit, delay, handling, order, value, conditions } = side
  const facts: { text: string; differs: boolean }[] = []
  const add = (property: keyof BehaviorSide, text: string) =>
    facts.push({ text, differs: differs(property) })
  if (limit !== undefined) {
    add(
      'limit',
      limit === null
        ? words.noLimit
        : words.limit(limit.name ? `${limit.value} (${limit.name})` : String(limit.value))
    )
  }
  if (delay) {
    add('delay', words.delay(delay.kind, delay.ms ?? null))
  }
  if (value !== undefined) {
    add('value', value)
  }
  if (handling) {
    add('handling', words.handling[handling])
  }
  if (order && differs('order')) {
    add('order', words.order(order.join(', ')))
  }
  if (conditions.length > 0) {
    add('conditions', words.runsWhen(conditions.join(' && ')))
  } else if (differs('conditions')) {
    add('conditions', words.always)
  }
  const telling = facts.filter((fact) => fact.differs)
  return (telling.length > 0 ? telling : facts).map(({ text }) => text).join('. ')
}

/** The code a change is in, as `save in src/user.ts`. */
export function behaviorPlaceText({ path, symbol }: BehaviorChange['capability']): string {
  return symbol === null ? path : `${symbol} in ${path}`
}

const CHANGES_IN_SUMMARY = 5
const SUMMARY_NAME_LENGTH = 160

function shortened(text: string): string {
  return text.length > SUMMARY_NAME_LENGTH ? `${text.slice(0, SUMMARY_NAME_LENGTH - 1)}…` : text
}

/** What changed, in plain English that reads well without a list or a diff beside it. */
export function behaviorReviewSummary({
  changes,
  omitted,
  partial,
  basis
}: BehaviorReview): string {
  const total = changes.length + omitted
  const high = changes.filter(({ materiality }) => materiality === 'high').length
  const words = ENGLISH_BEHAVIOR_WORDS
  const headline =
    total === 0
      ? 'No behavioral changes were found. This doesn’t prove that nothing changed.'
      : `${total} behavioral ${total === 1 ? 'change' : 'changes'}${high > 0 ? `, ${high} likely to matter most` : ''}.`
  const lines = changes.slice(0, CHANGES_IN_SUMMARY).map((change, at) => {
    const [risk] = change.risks
    const [unknown] = change.unknowns
    const before = behaviorSideText(change, 'before', words)
    const after = behaviorSideText(change, 'after', words)
    return [
      `${at + 1}. ${words.kinds[change.kind]}: ${shortened(behaviorPlaceText(change.capability))}.`,
      ...(before === after ? [] : [`Before: ${shortened(before)}. After: ${shortened(after)}.`]),
      ...(risk ? [`${words.risks[risk.claim]}.`] : []),
      ...(unknown ? [`Unclear: ${words.unknowns[unknown.reason]}.`] : [])
    ].join(' ')
  })
  const left = total - lines.length
  return [
    headline,
    ...lines,
    ...(left > 0 ? [`${left} more ${left === 1 ? 'change' : 'changes'} not listed here.`] : []),
    ...(basis === 'folder-captures'
      ? [
          'No exact versions were kept. These are two saved captures, so they can include other edits.'
        ]
      : []),
    ...(partial ? ['Part of the code couldn’t be compared.'] : [])
  ].join('\n')
}
