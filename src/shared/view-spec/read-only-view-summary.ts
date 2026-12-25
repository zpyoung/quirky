import type { StoredViewInteraction, ViewReplyField } from './view-interaction-types'
import { asFieldQuestion, viewControls, type ViewControls } from './view-reply-validation'
import { isPlainObject } from './view-spec-check-state'
import {
  MAX_NODES,
  MAX_TITLE_LENGTH,
  type ViewFieldQuestion,
  type ViewNode,
  type ViewSpec
} from './view-spec-types'
import { checkViewSpec } from './view-spec-validation'

const ANSWER_IN_CHAT = 'Answer in a message. This card cannot take an answer here.'
const CLOSED = 'This question is closed.'
const NO_TITLE = 'Decision'

export type InteractiveViewSummaryInput = {
  /** The stored spec payload, parsed. Unchecked content gives only its title and choices. */
  content: unknown
  interaction: StoredViewInteraction
  title?: string
  closed?: boolean
}

type KeyValue = { key: string; value: string }

/** The tree without its buttons and fields, or undefined when nothing else is in it. */
function withoutControls(node: ViewNode): ViewNode | undefined {
  if (node.type === 'button' || node.type === 'field') {
    return undefined
  }
  if (!node.children) {
    return node
  }
  const children = node.children.flatMap((child) => withoutControls(child) ?? [])
  return children.length > 0 ? { ...node, children } : undefined
}

function choicesOf(question: ViewFieldQuestion): string {
  if (question.options) {
    return question.options.map((option) => option.label).join(' / ')
  }
  switch (question.type) {
    case 'confirm':
      return 'Yes / No'
    case 'number':
      return 'A number'
    default:
      return 'Text'
  }
}

function choiceRows(
  { mode }: StoredViewInteraction,
  { actions, questions }: ViewControls
): KeyValue[] {
  return mode === 'form'
    ? questions.map((question) => ({ key: question.question, value: choicesOf(question) }))
    : [{ key: 'Options', value: actions.map((action) => action.label).join(' / ') }]
}

/** An answer as a person reads it: its option labels, never their stored values. */
export function viewAnswerText({ value, optionLabels }: ViewReplyField): string {
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }
  return (optionLabels?.join(', ') ?? String(value)).trim() || 'None'
}

function answerRows(reply: NonNullable<StoredViewInteraction['reply']>): KeyValue[] {
  return [
    { key: 'Answer', value: reply.actionLabel },
    ...reply.fields.map((field) => ({ key: field.question, value: viewAnswerText(field) }))
  ]
}

function callout(text: string): ViewNode {
  return { type: 'callout', props: { tone: 'info', text } }
}

function rowsNode(items: KeyValue[]): ViewNode {
  return { type: 'kv', props: { items } }
}

/** The title of content this build cannot check, unless it is one no spec may have. */
function legibleTitle(content: unknown): string | undefined {
  const title = isPlainObject(content) ? content.title : undefined
  return typeof title === 'string' && title.length <= MAX_TITLE_LENGTH ? title.trim() : undefined
}

/** The choices named in content this build cannot check, such as a card with a newer kind of node. */
function legibleControls(content: unknown): ViewControls {
  const found: ViewControls = { actions: [], questions: [] }
  const pending: unknown[] = isPlainObject(content) ? [content.root] : []
  // nothing has checked how large it is
  for (let seen = 0; pending.length > 0 && seen < MAX_NODES; seen += 1) {
    const node = pending.shift()
    if (!isPlainObject(node)) {
      continue
    }
    const props = isPlainObject(node.props) ? node.props : {}
    const question = node.type === 'field' ? asFieldQuestion(props.question) : undefined
    if (question) {
      found.questions.push(question)
    } else if (
      node.type === 'button' &&
      typeof props.label === 'string' &&
      typeof props.action === 'string'
    ) {
      found.actions.push({ id: props.action, label: props.label })
    }
    pending.unshift(...(Array.isArray(node.children) ? node.children.slice(0, MAX_NODES) : []))
  }
  return found
}

/** An interactive view as a passive spec that any reader of views can draw: the decision as text,
 *  its choices or its answer, then the content without the controls. */
export function readOnlyViewSummary(input: InteractiveViewSummaryInput): ViewSpec {
  const { interaction } = input
  const { reply } = interaction
  const checked = checkViewSpec(input.content)
  const title = checked.ok
    ? checked.spec.title
    : input.title?.trim() || legibleTitle(input.content) || NO_TITLE
  const standing = callout(input.closed ? CLOSED : ANSWER_IN_CHAT)
  const textOnly: ViewSpec = {
    title,
    root: {
      type: 'stack',
      children: [callout(interaction.text), reply ? rowsNode(answerRows(reply)) : standing]
    }
  }
  const controls = checked.ok ? viewControls(checked.spec.root) : legibleControls(input.content)
  const choices = choiceRows(interaction, controls).filter(({ value }) => value !== '')
  const rest = checked.ok ? withoutControls(checked.spec.root) : undefined
  const summary = checkViewSpec({
    title,
    root: {
      type: 'stack',
      children: [
        callout(interaction.text),
        ...(reply
          ? [rowsNode(answerRows(reply))]
          : [...(choices.length > 0 ? [rowsNode(choices)] : []), standing]),
        // a stack's children move up a level, so the summary is no deeper than the view was
        ...(rest?.type === 'stack' ? (rest.children ?? []) : rest ? [rest] : [])
      ]
    }
  })
  return summary.ok ? summary.spec : textOnly
}
