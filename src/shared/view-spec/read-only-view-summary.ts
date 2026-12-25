import type { StoredViewInteraction, ViewReplyField } from './view-interaction-types'
import { viewControls, type ViewControls } from './view-reply-validation'
import type { ViewFieldQuestion, ViewNode, ViewSpec } from './view-spec-types'
import { checkViewSpec } from './view-spec-validation'

const ANSWER_IN_CHAT = 'Answer in a message. This card cannot take an answer here.'
const CLOSED = 'This question is closed.'
const NO_TITLE = 'Decision'

export type InteractiveViewSummaryInput = {
  /** The stored spec payload, parsed; anything unreadable leaves only the text. */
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

/** An interactive view as a passive spec that any reader of views can draw: the decision as text,
 *  its choices or its answer, then the content without the controls. */
export function readOnlyViewSummary(input: InteractiveViewSummaryInput): ViewSpec {
  const { interaction } = input
  const { reply } = interaction
  const checked = checkViewSpec(input.content)
  const title = checked.ok ? checked.spec.title : input.title?.trim() || NO_TITLE
  const standing = callout(input.closed ? CLOSED : ANSWER_IN_CHAT)
  const textOnly: ViewSpec = {
    title,
    root: {
      type: 'stack',
      children: [callout(interaction.text), reply ? rowsNode(answerRows(reply)) : standing]
    }
  }
  if (!checked.ok) {
    return textOnly
  }
  const rest = withoutControls(checked.spec.root)
  const summary = checkViewSpec({
    title,
    root: {
      type: 'stack',
      children: [
        callout(interaction.text),
        ...(reply
          ? [rowsNode(answerRows(reply))]
          : [rowsNode(choiceRows(interaction, viewControls(checked.spec.root))), standing]),
        // a stack's children move up a level, so the summary is no deeper than the view was
        ...(rest?.type === 'stack' ? (rest.children ?? []) : rest ? [rest] : [])
      ]
    }
  })
  return summary.ok ? summary.spec : textOnly
}
