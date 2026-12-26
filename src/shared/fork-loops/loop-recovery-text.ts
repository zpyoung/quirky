import type { RecoveryItem, RecoveryState } from '../../packages/plugin-sdk/recovery-state'
import { ADAPTIVE_NEXT_STEP_TEXT, ADAPTIVE_PAUSE_DETAIL_TEXT } from './adaptive-loop-text'
import { LOOPS_DECISIONS_RUNTIME_CAPABILITY, LOOPS_RECOVERY_RUNTIME_CAPABILITY } from './capability'
import type { LoopSnapshot } from './loop-types'

/** What the host sends for each cause and the desktop translates; a plain pause has its own label. */
export const LOOP_WAIT_TEXT = {
  loop_decision_open: ADAPTIVE_NEXT_STEP_TEXT['answer-decision'],
  loop_decision_applying: ADAPTIVE_NEXT_STEP_TEXT['applying-decision'],
  loop_decision_unconfirmed: ADAPTIVE_NEXT_STEP_TEXT['check-files'],
  loop_host_unreachable: 'The agent host is unreachable, so the loop is not advancing.',
  loop_race_waiting: 'The last race needs your answer',
  loop_race_worker_unverified:
    "Quirky can't tell whether an agent from the last race is still running.",
  loop_usage_unmeasured: ADAPTIVE_PAUSE_DETAIL_TEXT['usage-unmeasured'],
  loop_turn_unconfirmed:
    "Quirky can't confirm what the agent did with its last prompt. Check its tab first, because resuming may send the same prompt again.",
  loop_agent_waiting: 'The agent is waiting for you in its tab.',
  loop_started_agent_unverified:
    "Quirky can't tell whether an agent that this loop started is still running.",
  loop_started_agent_not_stopped:
    "An agent that this loop started was asked to stop, and Quirky can't confirm that it did."
} as const
export type LoopWaitCause = keyof typeof LOOP_WAIT_TEXT

export const LOOP_RECOVERY_UNSUPPORTED_TEXT =
  "This host's Quirky version can't say why this loop waits or what is uncertain. Update Quirky on the host."

export function isLoopWaitCause(cause: string): cause is LoopWaitCause {
  return Object.hasOwn(LOOP_WAIT_TEXT, cause)
}

// the decision, the next step or the host line already says these
const SHOWN_ELSEWHERE: ReadonlySet<string> = new Set<LoopWaitCause>([
  'loop_decision_open',
  'loop_decision_applying',
  'loop_decision_unconfirmed',
  'loop_host_unreachable'
])

/** Null `capabilities` is a host that can't be asked now, whose last answer still stands. */
export function loopRecoveryOf(
  loop: LoopSnapshot,
  capabilities: readonly string[] | null
): RecoveryState | undefined {
  return capabilities === null || capabilities.includes(LOOPS_RECOVERY_RUNTIME_CAPABILITY)
    ? loop.recovery
    : undefined
}

/** What a person still has to be told, one item for each cause. */
export function shownLoopWaits({ items }: Pick<RecoveryState, 'items'>): RecoveryItem[] {
  return items.filter(
    ({ cause }, index) =>
      !SHOWN_ELSEWHERE.has(cause) && items.findIndex((item) => item.cause === cause) === index
  )
}

/** Whether a shown wait already says what the pause detail says. The CLI and the panel both ask. */
export function waitsCoverPauseDetail(
  waits: readonly Pick<RecoveryItem, 'cause'>[],
  { pauseReason }: Pick<LoopSnapshot, 'pauseReason'>
): boolean {
  return (
    pauseReason === 'unverifiable' && waits.some(({ cause }) => cause === 'loop_turn_unconfirmed')
  )
}

/** Whether the shown waits already name an agent the loop started that may still run. */
export function waitsNameStartedAgents(
  recovery: Pick<RecoveryState, 'items'> | undefined
): boolean {
  return Boolean(
    recovery?.items.some(
      ({ cause }) =>
        cause === 'loop_started_agent_unverified' || cause === 'loop_started_agent_not_stopped'
    )
  )
}

/** Whether to say that this host is too old to explain a wait. A decision it can't take says so itself. */
export function lacksLoopRecovery(
  { config, state, ownerDecisions }: LoopSnapshot,
  capabilities: readonly string[] | null
): boolean {
  return (
    config.adaptive !== undefined &&
    (state === 'paused' || state === 'needs-you') &&
    capabilities !== null &&
    !capabilities.includes(LOOPS_RECOVERY_RUNTIME_CAPABILITY) &&
    (ownerDecisions?.pending === undefined ||
      capabilities.includes(LOOPS_DECISIONS_RUNTIME_CAPABILITY))
  )
}
