import { translate } from '@/i18n/i18n'
import type { RecoveryItem } from '../../../../packages/plugin-sdk/recovery-state'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { pauseDetailLabel, pauseReasonLabel } from '../pause-reason-label'

/** `LOOP_WAIT_TEXT` in the user's language. A newer host's cause comes with its own English. */
export function loopWaitLabel(
  { cause, text }: Pick<RecoveryItem, 'cause' | 'text'>,
  { pauseReason }: Pick<LoopSnapshot, 'pauseReason'>
): string {
  switch (cause) {
    case 'loop_paused':
      return pauseReason ? pauseReasonLabel(pauseReason) : text
    case 'loop_race_waiting':
      return translate('fork.loops.adaptive.races.pause', 'The last race needs your answer')
    case 'loop_race_worker_unverified':
      return translate(
        'fork.loops.adaptive.wait.raceWorkerUnverified',
        "Quirky can't tell whether an agent from the last race is still running."
      )
    case 'loop_usage_unmeasured':
      return pauseDetailLabel('usage-unmeasured')
    case 'loop_turn_unconfirmed':
      return translate(
        'fork.loops.adaptive.wait.turnUnconfirmed',
        "Quirky can't confirm what the agent did with its last prompt. Check its tab first, because resuming may send the same prompt again."
      )
    case 'loop_agent_waiting':
      return translate(
        'fork.loops.adaptive.wait.agentWaiting',
        'The agent is waiting for you in its tab.'
      )
    case 'loop_started_agent_unverified':
      return translate(
        'fork.loops.adaptive.wait.startedAgentUnverified',
        "Quirky can't tell whether an agent that this loop started is still running."
      )
    case 'loop_started_agent_not_stopped':
      return translate(
        'fork.loops.adaptive.wait.startedAgentNotStopped',
        "An agent that this loop started was asked to stop, and Quirky can't confirm that it did."
      )
    default:
      return text
  }
}
