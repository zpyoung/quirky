import type { AskQuestion, AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { DecisionOption } from '../../shared/fork-workstreams/workstream-decision-types'
import { ANSWER_QUESTION_ID } from './workstream-escalation'

/** A decision's question as an ask shows it, with the worker who waits on it if one does. */
export type ShownQuestion = {
  question: string
  options: DecisionOption[]
  workerSessionId?: string | undefined
}

/** The one-question ask a decision is registered as: a select over its options, or free text. */
export function buildAskSpec(shown: ShownQuestion): AskSpec {
  const common = {
    id: ANSWER_QUESTION_ID,
    question: shown.question,
    header: shown.workerSessionId === undefined ? 'A decision needs you' : 'A worker needs you',
    required: true
  }
  const asked: AskQuestion =
    shown.options.length > 0
      ? {
          ...common,
          type: 'select',
          options: shown.options.map((option) => ({
            value: option.id,
            label: option.label,
            ...(option.description ? { description: option.description } : {})
          }))
        }
      : { ...common, type: 'text', multiline: true }
  return { questions: [asked] }
}
