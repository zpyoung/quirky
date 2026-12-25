import {
  addError,
  encodedSize,
  isFiniteNumber,
  isPlainObject,
  newCheck,
  shorten,
  type Check
} from './view-spec-check-state'
import {
  MAX_VIEW_REPLY_BYTES,
  type ResolvedViewReply,
  type ViewInteractionState,
  type ViewReplyDraft,
  type ViewReplyField,
  type ViewReplyRefusalReason,
  type ViewReplyValue
} from './view-interaction-types'
import { isFieldType } from './view-spec-question-validation'
import { textAnswerError } from './view-spec-text-answer'
import type { ViewFieldQuestion, ViewNode, ViewSpec, ViewValidationError } from './view-spec-types'

/** Checks a reply against the tree it answers. Clients and the host run the same rules. */

/** The question of a `field` node, or undefined when it is not whole enough to answer. */
export function asFieldQuestion(value: unknown): ViewFieldQuestion | undefined {
  return isFieldQuestion(value) ? value : undefined
}

function isFieldQuestion(value: unknown): value is ViewFieldQuestion {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    typeof value.question === 'string' &&
    isFieldType(value.type) &&
    (value.options === undefined ||
      (Array.isArray(value.options) &&
        value.options.every(
          (option) =>
            isPlainObject(option) &&
            typeof option.value === 'string' &&
            typeof option.label === 'string'
        )))
  )
}

export type ViewControls = {
  actions: { id: string; label: string }[]
  questions: ViewFieldQuestion[]
}

function collectControls(node: ViewNode, into: ViewControls): ViewControls {
  if (node.type === 'button') {
    const { action, label } = node.props ?? {}
    if (typeof action === 'string' && typeof label === 'string') {
      into.actions.push({ id: action, label })
    }
  } else if (node.type === 'field') {
    const question = asFieldQuestion(node.props?.question)
    if (question) {
      into.questions.push(question)
    }
  }
  for (const child of node.children ?? []) {
    collectControls(child, into)
  }
  return into
}

/** Every button and question in a checked tree, in the order it shows them. */
export function viewControls(root: ViewNode): ViewControls {
  return collectControls(root, { actions: [], questions: [] })
}

/** Whether a tree draws any button or field, answerable or not. */
export function hasViewControls(node: ViewNode): boolean {
  return (
    node.type === 'button' || node.type === 'field' || (node.children ?? []).some(hasViewControls)
  )
}

function isReplyValue(value: unknown): value is ViewReplyValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    isFiniteNumber(value) ||
    (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
  )
}

/** Why `value` cannot answer `question`, else undefined. The message never repeats the value. */
export function replyValueError(question: ViewFieldQuestion, value: unknown): string | undefined {
  const isOption = (entry: unknown): boolean =>
    question.options?.some((option) => option.value === entry) === true
  switch (question.type) {
    case 'select':
      return isOption(value) ? undefined : 'must be one of the option values'
    case 'multiselect':
      if (!Array.isArray(value) || !value.every(isOption)) {
        return 'must be an array of option values'
      }
      return new Set(value).size === value.length ? undefined : 'must not repeat an option'
    case 'confirm':
      return typeof value === 'boolean' ? undefined : 'must be a boolean'
    case 'text':
      return typeof value === 'string' ? textAnswerError(question, value) : 'must be a string'
    case 'number':
      if (!isFiniteNumber(value)) {
        return 'must be a finite number'
      }
      if (question.integer === true && !Number.isInteger(value)) {
        return 'must be an integer'
      }
      if (question.min !== undefined && value < question.min) {
        return `must be at least ${question.min}`
      }
      return question.max !== undefined && value > question.max
        ? `must be at most ${question.max}`
        : undefined
  }
}

/** True when nothing was entered; `false`, `0` and an optional empty selection are answers. */
function isUnanswered(question: ViewFieldQuestion, value: unknown): boolean {
  if (typeof value === 'string' && question.type === 'text') {
    return question.required === true ? value.trim() === '' : value === ''
  }
  return (
    value === undefined ||
    (question.required === true && Array.isArray(value) && value.length === 0)
  )
}

function readReplyFields(
  questions: readonly ViewFieldQuestion[],
  values: Record<string, unknown>,
  check: Check
): ViewReplyField[] {
  for (const key of Object.keys(values)) {
    if (!questions.some((question) => question.id === key)) {
      addError(check, `values.${shorten(key)}`, 'is not a field of this view')
    }
  }
  const fields: ViewReplyField[] = []
  for (const question of questions) {
    const path = `values.${question.id}`
    const value = Object.hasOwn(values, question.id) ? values[question.id] : undefined
    if (isUnanswered(question, value)) {
      if (question.required === true) {
        addError(check, path, 'is required')
      }
      continue
    }
    const problem = replyValueError(question, value)
    if (problem !== undefined || !isReplyValue(value)) {
      addError(check, path, problem ?? 'is not a supported value')
      continue
    }
    const chosen = Array.isArray(value) ? value : [value]
    fields.push({
      id: question.id,
      question: question.question,
      value,
      ...(question.options
        ? {
            optionLabels: chosen.flatMap(
              (entry) => question.options?.find((option) => option.value === entry)?.label ?? []
            )
          }
        : {})
    })
  }
  return fields
}

/** Reads each answer on its own: the ones that can be sent, and why each of the others cannot. */
export function readViewAnswers(
  questions: readonly ViewFieldQuestion[],
  values: Record<string, unknown>
): { fields: ViewReplyField[]; errors: ViewValidationError[] } {
  const check = newCheck()
  const fields = readReplyFields(questions, values, check)
  return { fields, errors: check.errors }
}

/** Why submitted values are too large to accept, else undefined. */
export function replySizeError(values: unknown): string | undefined {
  const size = encodedSize(values)
  if (size === 'unserializable') {
    return 'must be plain JSON'
  }
  return size > MAX_VIEW_REPLY_BYTES
    ? `is ${size} bytes; at most ${MAX_VIEW_REPLY_BYTES} bytes allowed`
    : undefined
}

export type ViewReplyCheckResult =
  | { ok: true; reply: ResolvedViewReply }
  | { ok: false; reason: 'not-interactive' | 'unknown-action' }
  | { ok: false; reason: 'invalid-values'; errors: ViewValidationError[] }

/**
 * Checks an untrusted reply against `spec`, which must already have passed `checkViewSpec`. Never
 * throws, and reports every bad value at once. On success the labels come from `spec`.
 */
export function checkViewReply(
  spec: ViewSpec,
  input: { actionId: unknown; values: unknown }
): ViewReplyCheckResult {
  if (!spec.interaction) {
    return { ok: false, reason: 'not-interactive' }
  }
  const { actions, questions } = viewControls(spec.root)
  const action = actions.find((each) => each.id === input.actionId)
  if (!action) {
    return { ok: false, reason: 'unknown-action' }
  }
  if (!isPlainObject(input.values)) {
    return {
      ok: false,
      reason: 'invalid-values',
      errors: [{ path: 'values', message: 'must be an object' }]
    }
  }
  const tooLarge = replySizeError(input.values)
  if (tooLarge) {
    return {
      ok: false,
      reason: 'invalid-values',
      errors: [{ path: 'values', message: tooLarge }]
    }
  }
  const { fields, errors } = readViewAnswers(questions, input.values)
  return errors.length > 0
    ? { ok: false, reason: 'invalid-values', errors }
    : { ok: true, reply: { actionId: action.id, actionLabel: action.label, fields } }
}

/** Why a view in `state` takes no reply written against `expectedVersion`, else undefined. */
export function viewReplyRefusal(
  state: ViewInteractionState | null,
  expectedVersion: number
): ViewReplyRefusalReason | undefined {
  if (state === null) {
    return 'not-interactive'
  }
  if (state.status !== 'available') {
    return state.status
  }
  return state.version === expectedVersion ? undefined : 'stale-version'
}

/** A client's starting edits. The host never applies defaults, so only what is shown is submitted. */
export function initialViewReplyDraft(spec: ViewSpec, viewVersion: number): ViewReplyDraft {
  const { questions } = viewControls(spec.root)
  const values = Object.fromEntries(
    questions.flatMap((question) =>
      question.default === undefined ? [] : [[question.id, question.default]]
    )
  )
  return { viewVersion, values }
}
