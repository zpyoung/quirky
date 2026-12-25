// The question under a report, as the one form a chat already knows how to answer. The values are the
// ids of the rows, so an answer means the same however the rows are ordered or worded.

import type { ViewInteraction } from '../../view-spec/view-interaction-types'
import type { ViewFieldQuestion, ViewNode } from '../../view-spec/view-spec-types'
import type { DecisionDescriptor } from './coding-template'

export const CHOICE_FIELD = 'choice'
export const NOTE_FIELD = 'note'
/** No row can have this id: one starts with a letter or a digit. */
const NONE = '-'

export type DecisionForm = {
  interaction: ViewInteraction
  nodes: ViewNode[]
  /** It asks in the report's own words, so the report needn't say them as well. */
  saysQuestion: boolean
}

/** What a chat shows for a row, and so what an answer to it says was chosen. */
export const rowLabel = ({ id, label }: { id: string; label: string }): string => `${id} · ${label}`

const field = (question: ViewFieldQuestion): ViewNode => ({
  type: 'field',
  id: `field-${question.id}`,
  props: { question }
})

function choiceField({ choose, options, recommended }: DecisionDescriptor, question: string) {
  const rows = options.map((option) => {
    const { id, needs } = option
    const says = [
      ...(id === recommended ? ['recommended by the agent'] : []),
      ...(needs.length > 0 ? [`needs ${needs.join(', ')}`] : [])
    ]
    return {
      value: id,
      label: rowLabel(option),
      ...(says.length > 0 ? { description: says.join('; ') } : {})
    }
  })
  return field(
    choose === 'one'
      ? {
          id: CHOICE_FIELD,
          type: 'select',
          question,
          required: true,
          options: [...rows, { value: NONE, label: 'None of these' }]
        }
      : // An empty start is sent as "None", so leaving everything out is an answer too.
        { id: CHOICE_FIELD, type: 'multiselect', question, options: rows, default: [] }
  )
}

function formFor(decision: DecisionDescriptor, question: string, takesNote: boolean): DecisionForm {
  const ids = decision.options.map(({ id }) => id).join(', ')
  const choose = decision.choose === 'one' ? 'Choose one of' : 'Choose any of'
  return {
    saysQuestion: question === decision.question,
    interaction: {
      version: 1,
      mode: 'form',
      text: `${question} ${choose} ${ids}, or none of these.`
    },
    nodes: [
      choiceField(decision, question),
      ...(takesNote
        ? [
            field({
              id: NOTE_FIELD,
              type: 'text',
              question: 'Changes, or another answer',
              multiline: true
            })
          ]
        : []),
      { type: 'button', id: 'submit', props: { label: 'Send this choice', action: 'submit' } }
    ]
  }
}

/** The forms that can ask this, best first. A view refuses questions and free text that could be read
 *  as asking for a password, so the later ones say less. */
export const decisionForms = (decision: DecisionDescriptor): DecisionForm[] => [
  formFor(decision, decision.question, true),
  formFor(decision, decision.question, false),
  formFor(decision, 'Which of the items above?', false)
]

/** The rows an answer to the form names, by id. */
export function chosenIds(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  return values.filter((id): id is string => typeof id === 'string' && id !== NONE)
}
