import {
  PROGRESS_MATCHER_THRESHOLDS,
  type ProgressFinding
} from '../../packages/plugin-sdk/progress-matcher'

/** The exact words progress recovery shows; kept apart so the recovery owner stays lean. */

export const PATTERN_TEXT: Record<ProgressFinding['pattern'], string> = {
  'identical-failure-retry': 'the same command keeps failing the same way',
  'unchanged-read': 'the same content was read again without changes',
  alternation: 'work keeps switching back and forth between approaches',
  'spend-without-gain': 'time or spend is growing without a verified gain',
  'overlapping-delegation': 'overlapping delegations are running on the same input',
  regression: 'the result got worse after a gain'
}

export const NEXT_STEP: Record<string, string> = {
  advice:
    'Try a different approach instead of repeating this one. If a check is still running, wait for its result first.',
  alternative:
    'Change one thing about the approach — the files involved, the command, or what you compare against — and see whether the failure changes.'
}

export const CONSULT_OFFER =
  'Progress recovery: an independent consult is available in this chat if you want a second view. Ask for a consult and it starts through the consult surface; recovery sent nothing.'
export const CONSULT_UNAVAILABLE =
  'Progress recovery: no consult surface is installed on this host, so recovery sticks to the advice shown here.'
export const FRESH_CONTEXT_OFFER =
  'Progress recovery: a fresh context is available without ending this chat — compact this chat context from the chat menu when you are ready. Recovery will not compact it for you.'
export const NO_CHECKPOINT =
  'Progress recovery: no candidate checkpoint is recorded for this objective yet, so there is nothing to preview or restore.'
export const CHECKPOINT_SURFACE_UNAVAILABLE =
  'Progress recovery: checkpoint preview is not available on this host surface.'

/** Minimum repeats before a finding pattern may drive guidance. */
export function thresholdOf(pattern: ProgressFinding['pattern']): number {
  if (pattern === 'identical-failure-retry') {
    return PROGRESS_MATCHER_THRESHOLDS.identicalFailures
  }
  if (pattern === 'unchanged-read') {
    return PROGRESS_MATCHER_THRESHOLDS.unchangedReads
  }
  return 3
}

export const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 } as const
