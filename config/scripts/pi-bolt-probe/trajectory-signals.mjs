/**
 * What a trace of each tested Pi-Bolt build says about every signal of the adapter conformance suite
 * (docs/reference/agent-trajectory-adapters.md), and why one isn't fully covered. It holds only what
 * Pi itself records, so change it with the extension's trajectory module, never to pass a check.
 * `trajectory-gaps` lists the single fields a build leaves unknown.
 */
const SIGNALS = {
  'turn-outcome': ['supported', null],
  'tool-outcome': ['supported', null],
  'tool-duration': ['partial', 'unknown_when_the_process_dies_or_the_call_never_ran'],
  'tool-retry': ['partial', 'only_the_same_input_with_no_other_call_between'],
  edit: ['partial', 'only_edit_and_write_and_write_hides_the_kind'],
  'child-outcome': ['partial', 'only_children_of_the_agent_tool'],
  usage: ['supported', null],
  model: ['supported', null],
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
