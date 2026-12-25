/**
 * What a trace of each tested Pi-Bolt build says about every signal of the adapter conformance suite
 * (docs/reference/agent-trajectory-adapters.md), and why one isn't fully covered. It holds only what
 * Pi itself records, so change it with the extension's trajectory module, never to pass a check.
 * run-trajectory-checks.mjs compares the partial ones with the fields a build leaves unknown, and
 * run-trajectory-conformance.mjs which are claimed at all. Nothing checks the wording of a reason.
 */
const SIGNALS = {
  'turn-outcome': ['supported', null],
  'tool-outcome': ['supported', null],
  'tool-duration': ['partial', 'unknown_when_the_process_dies_or_the_call_never_ran'],
  'tool-retry': ['partial', 'only_the_same_input_with_no_other_call_between'],
  edit: ['partial', 'only_edit_and_write_and_write_hides_the_kind'],
  'child-outcome': ['partial', 'only_children_of_the_agent_tool'],
  usage: ['partial', 'a_failed_or_stopped_request_can_have_none'],
  model: ['partial', 'a_compaction_summary_does_not_name_it'],
  cost: ['partial', 'pi_estimates_it_for_models_with_a_price']
}

const TRAJECTORY_SIGNALS = { '1.5.0': SIGNALS, '1.6.0': SIGNALS, '1.7.2': SIGNALS }

/** The signals with one of `statuses` on this build. A build nobody listed has no answer. */
export function signalsWith(build, ...statuses) {
  const signals = TRAJECTORY_SIGNALS[build]
  if (!signals) {
    throw new Error(`trajectory-signals.mjs doesn't say what Pi-Bolt ${build} reports`)
  }
  return Object.keys(signals).filter((signal) => statuses.includes(signals[signal][0]))
}

/** The field that carries each signal, named as in `trajectory-gaps`. */
const CARRIED_BY = {
  'turn-outcome': 'settlement.outcome',
  'tool-outcome': 'tool ended.outcome',
  'tool-duration': 'tool ended.durationMs',
  'tool-retry': 'tool started.retryOf',
  edit: 'edit.change',
  'child-outcome': 'child ended.outcome',
  usage: 'usage.tokens.input',
  model: 'usage.model',
  cost: 'usage.cost'
}
/** A trace can't show a child it never noticed, so no field of it says that some are left out. */
const PARTIAL_UNSEEN = ['child-outcome']

/** The signals `unknown`, a build's list in `trajectory-gaps`, proves to be partial. */
export function signalsLeftPartial(unknown) {
  const fields = new Set(unknown.map((gap) => gap.slice(0, gap.lastIndexOf(': '))))
  return Object.keys(CARRIED_BY).filter(
    (signal) => PARTIAL_UNSEEN.includes(signal) || fields.has(CARRIED_BY[signal])
  )
}
