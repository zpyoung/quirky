import { shownPauseDetail } from './adaptive-iteration-detail'
import { personNeededIn, personNeededText } from './person-needed-text'
import type { ProgressVerdict } from './adaptive-observation'
import type { AdaptiveLoopStatus } from './adaptive-loop-status'
import type {
  AdaptiveBestEffort,
  AdaptiveCheckResult,
  AdaptiveLoopView,
  AdaptiveNextStepCode
} from './adaptive-loop-view'
import type { AllocationDecision } from './loop-budget-gate'
import type { AGENT_DID_NOT_STOP, OWN_AGENT_DID_NOT_START } from './loop-agent-change-detail'
import type { CRITIC_ROUNDS_USED, CRITIC_UNAVAILABLE } from './loop-critic-hold'
import type { LoopStrategyPauseDetail } from './loop-strategy-decision'
import type { LoopSnapshot } from './loop-types'

/** The English the CLI prints; the desktop translates the same strings. */
export const ADAPTIVE_STATUS_TEXT: Record<Exclude<AdaptiveLoopStatus, 'best-effort'>, string> = {
  working: 'Working',
  checking: 'Checking the result',
  waiting: 'Waiting',
  healthy: 'Healthy, waiting',
  decision: 'Decision needed',
  blocked: 'Blocked',
  paused: 'Paused',
  'result-unknown': 'Result unknown',
  verified: 'Verified complete',
  stopped: 'Stopped'
}

export const ADAPTIVE_BEST_EFFORT_TEXT: Record<AdaptiveBestEffort, string> = {
  'target-not-met': 'Best effort, target not met',
  'result-unknown': 'Best effort, result unknown',
  'no-target': 'Best effort'
}

export function adaptiveStatusText({
  status,
  bestEffort
}: Pick<AdaptiveLoopView, 'status' | 'bestEffort'>): string {
  return status === 'best-effort'
    ? ADAPTIVE_BEST_EFFORT_TEXT[bestEffort ?? 'result-unknown']
    : ADAPTIVE_STATUS_TEXT[status]
}

export const ADAPTIVE_PROGRESS_TEXT: Record<ProgressVerdict, string> = {
  progress: 'Better',
  'no-material-change': 'No real change',
  regression: 'Worse',
  unknown: 'Unknown'
}

export const ADAPTIVE_CHECK_TEXT: Record<AdaptiveCheckResult, string> = {
  pass: 'Pass',
  fail: 'Fail',
  unknown: 'Not measured',
  unclaimed: 'Waiting for the agent to say it is done'
}

export const ADAPTIVE_NEXT_STEP_TEXT: Record<AdaptiveNextStepCode, string> = {
  'reconnect-agent': "The loop continues when its agent's host answers.",
  'answer-decision': 'Answer the pending decision.',
  'answer-race': 'Answer the race, then resume.',
  'applying-decision': 'Quirky is applying the change you approved.',
  'check-files':
    "Quirky can't confirm whether the approved change finished. Check the files before you resume.",
  'raise-limit': 'Raise the limit to continue, or stop the loop.',
  'accept-usage': "Say what to count for the usage that wasn't measured, then resume.",
  'answer-agent': "Answer the agent's question.",
  'review-paths': 'Review the protected files, then resume.',
  'fix-agent': "Check why the agent can't run, then resume.",
  'fix-measurement': "Fix the check Quirky couldn't run, then resume.",
  'keep-files': 'Resume to keep the current files.',
  'choose-result': 'Choose the result you prefer.',
  resume: 'Resume when you are ready.',
  measure: 'Quirky is measuring the result.',
  'finish-iteration': 'Quirky measures the result when the agent finishes.',
  sample: 'Quirky takes the next sample.',
  'next-iteration': 'The next iteration starts.',
  none: 'Nothing. This loop has ended.'
}

export const ADAPTIVE_UNKNOWN_GOAL_TEXT =
  "This loop uses settings this version of Quirky can't show. Update Quirky."

/** Why the budget rules advised for or against another attempt. The loop decides by itself. */
export const ALLOCATION_RULE_TEXT: Record<AllocationDecision['rule'], string> = {
  B1: 'The allowance has no room for another attempt.',
  B2: 'Only the amount kept for final checks is left.',
  B3: 'There are too few attempts to judge yet.',
  B4: 'The last measured attempt made verified progress.',
  B5: "The last attempt wasn't measured, so nothing says it was low value.",
  B6: 'The last measured attempts used one approach and gained nothing.',
  B7: 'Nothing shows this work is low value yet.'
}
export const ALLOCATION_ADVICE_TEXT = {
  granted: 'Start another attempt.',
  refused: "Don't start another attempt."
} as const

export function recommendationText({ granted, rule }: AllocationDecision): string {
  return `${ALLOCATION_ADVICE_TEXT[granted ? 'granted' : 'refused']} ${ALLOCATION_RULE_TEXT[rule]}`
}

type AgentPauseDetail =
  | LoopStrategyPauseDetail
  | typeof AGENT_DID_NOT_STOP
  | typeof OWN_AGENT_DID_NOT_START
  | typeof CRITIC_ROUNDS_USED
  | typeof CRITIC_UNAVAILABLE

/** The CLI names its command instead. */
export const SEE_WHY_IN_AGENTS = 'Open Agents to see why.'

const AGENT_PAUSE_DETAIL_TEXT: Record<AgentPauseDetail, string> = {
  'approaches-tried':
    "A new session and a new approach didn't help. Add a note, change the level or stop.",
  'changes-used-up': 'All allowed changes of session, approach or agent are used.',
  'no-eligible-agent': `None of the other agents can take over. ${SEE_WHY_IN_AGENTS}`,
  'agent-did-not-stop':
    "Quirky couldn't confirm that the old agent stopped. Unpin or close its tab, then resume. Resuming confirms that it stopped.",
  'own-agent-did-not-start':
    "The loop's own agent didn't start. Check why it can't run, then resume.",
  'critic-rounds-used': 'The critic still has open findings after the last allowed review.',
  'critic-unavailable': `The critic couldn't give a usable answer. ${SEE_WHY_IN_AGENTS}`
}

/** What the codes a pause carries mean. Other details are already sentences. */
export const ADAPTIVE_PAUSE_DETAIL_TEXT = {
  'usage-unmeasured': "Some usage wasn't measured. Say what to count, then resume.",
  'bound-unavailable': "Quirky can't tell how much the next step could use.",
  'final-check-reserve': 'What is left is kept back for the final check.',
  'turn-stopped-at-limit':
    'The agent ignored the interrupt, so Quirky closed its terminal at the time limit.',
  'turn-did-not-stop':
    "The agent was still working at the time limit and Quirky couldn't confirm it stopped. Check its terminal before you resume.",
  'low-value-retries': 'Recent retries used the allowance without improving the result.',
  ...AGENT_PAUSE_DETAIL_TEXT
} as const
type AdaptivePauseDetailCode = keyof typeof ADAPTIVE_PAUSE_DETAIL_TEXT

function isPauseDetailCode(detail: string): detail is AdaptivePauseDetailCode {
  return Object.hasOwn(ADAPTIVE_PAUSE_DETAIL_TEXT, detail)
}

type PausedLoop = Pick<LoopSnapshot, 'config' | 'pauseReason' | 'pauseDetail'>

export function adaptivePauseDetailCode({
  config,
  pauseDetail
}: Pick<PausedLoop, 'config'> & {
  pauseDetail?: string | null
}): AdaptivePauseDetailCode | null {
  // a loop can lose its goal while another agent still works on it
  const isKnown =
    Boolean(config.adaptive) || Object.hasOwn(AGENT_PAUSE_DETAIL_TEXT, pauseDetail ?? '')
  return pauseDetail && isKnown && isPauseDetailCode(pauseDetail) ? pauseDetail : null
}

export function pauseDetailText(loop: PausedLoop): string | undefined {
  const code = adaptivePauseDetailCode(loop)
  if (code !== null) {
    return ADAPTIVE_PAUSE_DETAIL_TEXT[code]
  }
  const shown = shownPauseDetail(loop)
  return loop.config.adaptive ? (personNeededIn(shown, personNeededText) ?? shown) : shown
}
