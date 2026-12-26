import { translate } from '@/i18n/i18n'
import type { AdaptivePauseDetailCode } from '../../../shared/fork-loops/adaptive-loop-text'
import type { PauseReason } from '../../../shared/fork-loops/loop-types'
import { pauseReasonSentence } from '../../../shared/fork-loops/pause-reason-text'

export function pauseReasonLabel(reason: PauseReason): string {
  switch (reason) {
    case 'user':
      return translate('fork.loops.rail.pause.user', 'Paused by you')
    case 'cap-iterations':
      return translate('fork.loops.rail.pause.capIterations', 'Iteration cap reached')
    case 'cap-time':
      return translate('fork.loops.rail.pause.capTime', 'Time cap reached')
    case 'cap-cost':
      return translate('fork.loops.rail.pause.capCost', 'Cost cap reached')
    case 'no-progress':
      return translate('fork.loops.rail.pause.noProgress', 'No progress in recent iterations')
    case 'protected-path':
      return translate('fork.loops.rail.pause.protectedPath', 'Touched a protected path')
    case 'agent-blocked':
      return translate('fork.loops.rail.pause.agentBlocked', 'The agent is blocked')
    case 'agent-decide':
      return translate('fork.loops.rail.pause.agentDecide', 'The agent needs a decision')
    case 'crashed':
      return translate('fork.loops.rail.pause.crashed', 'The agent kept crashing')
    case 'usage-limit':
      return translate('fork.loops.rail.pause.usageLimit', 'Agent usage limit reached')
    case 'interrupted-by-restart':
      return translate(
        'fork.loops.rail.pause.interruptedByRestart',
        'Interrupted by an app restart'
      )
    case 'unverifiable':
      return translate('fork.loops.rail.pause.unverifiable', 'Lost contact with the agent host')
    case 'ask-before-next':
      return translate('fork.loops.rail.pause.askBeforeNext', 'Waiting for your go-ahead')
    case 'queue-exhausted':
      return translate('fork.loops.rail.pause.queueExhausted', 'The queue is empty')
    case 'measurement-unavailable':
      return translate(
        'fork.loops.rail.pause.measurementUnavailable',
        'The goal could not be measured'
      )
    case 'checkpoint-recovery':
      return translate('fork.loops.rail.pause.checkpointRecovery', 'An earlier result was better')
    case 'handoff':
      return translate('fork.loops.rail.pause.handoff', 'A new session could not take over')
    default:
      // only a newer host has it
      return pauseReasonSentence(reason)
  }
}

/** A pause can carry a code for its reason, which people shouldn't have to read. */
export function pauseDetailLabel(code: AdaptivePauseDetailCode): string {
  switch (code) {
    case 'usage-unmeasured':
      return translate(
        'fork.loops.adaptive.pauseDetail.usageUnmeasured',
        "Some usage wasn't measured. Say what to count, then resume."
      )
    case 'bound-unavailable':
      return translate(
        'fork.loops.adaptive.pauseDetail.boundUnavailable',
        "Quirky can't tell how much the next step could use."
      )
    case 'final-check-reserve':
      return translate(
        'fork.loops.adaptive.pauseDetail.finalCheckReserve',
        'What is left is kept back for the final check.'
      )
    case 'turn-stopped-at-limit':
      return translate(
        'fork.loops.adaptive.pauseDetail.turnStoppedAtLimit',
        'The agent ignored the interrupt, so Quirky closed its terminal at the time limit.'
      )
    case 'turn-did-not-stop':
      return translate(
        'fork.loops.adaptive.pauseDetail.turnDidNotStop',
        "The agent was still working at the time limit and Quirky couldn't confirm it stopped. Check its terminal before you resume."
      )
    case 'low-value-retries':
      return translate(
        'fork.loops.adaptive.pauseDetail.lowValueRetries',
        'Recent retries used the allowance without improving the result.'
      )
    case 'approaches-tried':
      return translate(
        'fork.loops.adaptive.pauseDetail.approachesTried',
        "A new session and a new approach didn't help. Add a note, change the level or stop."
      )
    case 'changes-used-up':
      return translate(
        'fork.loops.adaptive.pauseDetail.changesUsedUp',
        'All allowed changes of session, approach or agent are used.'
      )
    case 'no-eligible-agent':
      return translate(
        'fork.loops.adaptive.pauseDetail.noEligibleAgent',
        'None of the other agents can take over. Open Agents to see why.'
      )
    case 'agent-did-not-stop':
      return translate(
        'fork.loops.adaptive.pauseDetail.agentDidNotStop',
        "Quirky couldn't confirm that the old agent stopped. Unpin or close its tab, then resume. Resuming confirms that it stopped."
      )
    case 'own-agent-did-not-start':
      return translate(
        'fork.loops.adaptive.pauseDetail.ownAgentDidNotStart',
        "The loop's own agent didn't start. Check why it can't run, then resume."
      )
    case 'critic-rounds-used':
      return translate(
        'fork.loops.adaptive.pauseDetail.criticRoundsUsed',
        'The critic still has open findings after the last allowed review.'
      )
    case 'critic-unavailable':
      return translate(
        'fork.loops.adaptive.pauseDetail.criticUnavailable',
        "The critic couldn't give a usable answer. Open Agents to see why."
      )
  }
}
