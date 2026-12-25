import { stripUnsafeDisplayCharacters } from '../skill-display-text'
import type { LoopObservation, ObjectiveExplanation } from './adaptive-observation'
import { redactLoopAttemptText } from './loop-attempt'
import type { AllocationDecision } from './loop-budget-gate'
import type { LoopRubricJudgmentView } from './loop-rubric-judgment'
import type { LoopSnapshot, PauseReason } from './loop-types'

/** What the host measured after one iteration and what it then did about it. */
export type AdaptiveIterationDetail = {
  observations: (Pick<
    LoopObservation,
    'seq' | 'at' | 'signalId' | 'objectiveRevision' | 'value' | 'reliability'
  > &
    /** What was measured, for a check the goal no longer has. Absent on an older host. */
    Partial<Pick<LoopObservation, 'source'>>)[]
  /** The last decision made from this iteration's evidence; null when none was recorded. */
  decision: { at: number; explanation: ObjectiveExplanation } | null
  /** What the budget rules advised before that decision. Absent when no budget was asked. */
  recommendation?: AllocationDecision
  /** Absent when the loop has no rubric. */
  judgments?: LoopRubricJudgmentView[]
}

/** Check output and an evaluator's reason can both quote the worker, so neither is shown raw. */
export function redactObservationValue(value: LoopObservation['value']): LoopObservation['value'] {
  switch (value.kind) {
    case 'pass':
    case 'reading':
    case 'comparison':
      return value
    case 'fail': {
      const detail = redactLoopAttemptText(value.detail ?? null)
      return { kind: 'fail', ...(detail === null ? {} : { detail }) }
    }
    case 'unknown':
      return {
        kind: 'unknown',
        reason: redactLoopAttemptText(value.reason) ?? 'no reason recorded'
      }
  }
}

export function redactObjectiveExplanation(
  explanation: ObjectiveExplanation
): ObjectiveExplanation {
  return {
    ...explanation,
    detail: redactLoopAttemptText(explanation.detail) ?? '',
    unmet: explanation.unmet.map(({ detail, ...item }) => {
      const shown = redactLoopAttemptText(detail ?? null)
      return { ...item, ...(shown === null ? {} : { detail: shown }) }
    })
  }
}

/** An adaptive loop's pause can quote an evaluator; a Standard loop's detail is shown as it is. */
export function shownPauseDetail({
  config,
  pauseReason,
  pauseDetail
}: Pick<LoopSnapshot, 'config'> & {
  pauseReason?: PauseReason | null
  pauseDetail?: string | null
}): string | undefined {
  if (!config.adaptive || !pauseDetail) {
    return pauseDetail ?? undefined
  }
  // a person has to review every path, so a list of them is never cut short
  return pauseReason === 'protected-path' || pauseReason === 'checkpoint-recovery'
    ? stripUnsafeDisplayCharacters(pauseDetail)
    : (redactLoopAttemptText(pauseDetail) ?? undefined)
}

const AGENT_QUESTION_MAX_LENGTH = 500

/** The agent's own words, which can quote a secret; a Standard loop shows them as they are. */
export function shownAgentQuestion(
  config: Pick<LoopSnapshot['config'], 'adaptive'>,
  text: string
): string {
  return config.adaptive ? (redactLoopAttemptText(text, AGENT_QUESTION_MAX_LENGTH) ?? '') : text
}
