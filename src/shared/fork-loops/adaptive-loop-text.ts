import type { ProgressVerdict } from './adaptive-observation'
import type { AdaptiveLoopStatus } from './adaptive-loop-status'
import type {
  AdaptiveBestEffort,
  AdaptiveCheckResult,
  AdaptiveLoopView,
  AdaptiveNextStepCode
} from './adaptive-loop-view'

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
  'applying-decision': 'Quirky is applying the change you approved.',
  'check-files':
    "Quirky can't confirm whether the restore finished. Check the files before you resume.",
  'raise-limit': 'Raise the limit to continue, or stop the loop.',
  'answer-agent': "Answer the agent's question.",
  'review-paths': 'Review the protected files, then resume.',
  'fix-agent': "Check why the agent can't run, then resume.",
  'fix-measurement': "Fix the check Quirky couldn't run, then resume.",
  resume: 'Resume when you are ready.',
  measure: 'Quirky is measuring the result.',
  'finish-iteration': 'Quirky measures the result when the agent finishes.',
  sample: 'Quirky takes the next sample.',
  'next-iteration': 'The next iteration starts.',
  none: 'Nothing. This loop has ended.'
}

export const ADAPTIVE_UNKNOWN_GOAL_TEXT =
  "This loop uses settings this version of Quirky can't show. Update Quirky."
