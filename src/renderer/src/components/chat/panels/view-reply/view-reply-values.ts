import type {
  ViewReplyDraft,
  ViewReplyField,
  ViewReplyValue,
  ViewReplyValues
} from '../../../../../../shared/view-spec/view-interaction-types'
import {
  initialViewReplyDraft,
  readViewAnswers,
  replyValueError,
  viewControls
} from '../../../../../../shared/view-spec/view-reply-validation'
import type {
  ViewFieldQuestion,
  ViewSpec,
  ViewValidationError
} from '../../../../../../shared/view-spec/view-spec-types'

const FIELD_PATH_PREFIX = 'values.'

/** The fields that errors from a reply check name. */
export function viewReplyErrorFieldIds(errors: readonly ViewValidationError[]): string[] {
  return errors.flatMap(({ path }) =>
    path.startsWith(FIELD_PATH_PREFIX) ? [path.slice(FIELD_PATH_PREFIX.length)] : []
  )
}

/** What an entry submits as: a number field holds the text as typed until then. */
function submittedValue(
  question: ViewFieldQuestion,
  entry: ViewReplyValue
): ViewReplyValue | undefined {
  if (typeof entry !== 'string') {
    return entry
  }
  if (question.type !== 'number') {
    return entry === '' ? undefined : entry
  }
  const text = entry.trim()
  const parsed = Number(text)
  return text === '' ? undefined : Number.isFinite(parsed) ? parsed : entry
}

/** The values a submit sends for what the fields show. */
export function submittedValues(spec: ViewSpec, entries: ViewReplyValues): ViewReplyValues {
  return Object.fromEntries(
    viewControls(spec.root).questions.flatMap((question) => {
      const entry = entries[question.id]
      const value = entry === undefined ? undefined : submittedValue(question, entry)
      return value === undefined ? [] : [[question.id, value]]
    })
  )
}

/** The person's entries moved to a newer version: each one that still fits its question is kept. */
export function carriedDraft(
  spec: ViewSpec,
  viewVersion: number,
  entries: ViewReplyValues
): ViewReplyDraft {
  const fresh = initialViewReplyDraft(spec, viewVersion)
  const values = { ...fresh.values }
  for (const question of viewControls(spec.root).questions) {
    const entry = entries[question.id]
    const value = entry === undefined ? undefined : submittedValue(question, entry)
    if (entry !== undefined && value !== undefined && !replyValueError(question, value)) {
      values[question.id] = entry
    }
  }
  return { viewVersion, values }
}

export type OutgoingAnswer = {
  id: string
  question: string
  /** Undefined while the entry is missing or cannot be sent. */
  field: ViewReplyField | undefined
}

/** Every question with what a submit would send for it now, and the ids that stop a submit. */
export function outgoingAnswers(
  spec: ViewSpec,
  entries: ViewReplyValues
): { answers: OutgoingAnswer[]; problemIds: string[] } {
  const { questions } = viewControls(spec.root)
  const { fields, errors } = readViewAnswers(questions, submittedValues(spec, entries))
  return {
    answers: questions.map(({ id, question }) => ({
      id,
      question,
      field: fields.find((field) => field.id === id)
    })),
    problemIds: viewReplyErrorFieldIds(errors)
  }
}
