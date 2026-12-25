import {
  addError,
  checkKeys,
  isPlainObject,
  shorten,
  utf8Length,
  type Check,
  type VisitedNode
} from './view-spec-check-state'
import { mentionsCredential } from './view-spec-credential-text'
import { hasMarkdownLink } from './view-spec-markdown-links'
import {
  MAX_VIEW_INTERACTION_TEXT_BYTES,
  MAX_VIEW_REPLY_FIELDS,
  VIEW_DECISION_MODES,
  VIEW_INTERACTION_VERSION,
  type ViewDecisionMode,
  type ViewInteraction
} from './view-interaction-types'
import { asFieldQuestion, replyValueError } from './view-reply-validation'
import { MAX_OPTIONS, type ViewFieldQuestion, type ViewNodeType } from './view-spec-types'

/** A record over every kind, so a new kind must state whether an answerable view may hold it. */
const ALLOWED_IN_INTERACTIVE_VIEW: Record<ViewNodeType, boolean> = {
  stack: true,
  columns: true,
  section: true,
  markdown: true,
  kv: true,
  table: true,
  stat: true,
  'status-list': true,
  steps: true,
  code: true,
  'file-diff': true,
  'bar-chart': true,
  'line-chart': true,
  callout: true,
  button: true,
  field: true,
  diagram: true,
  image: true,
  html: false,
  'live-preview': false,
  timeline: true,
  board: true,
  matrix: true,
  'annotated-code': true,
  'file-map': true,
  plot: true,
  sketch: true
}

function isDecisionMode(value: unknown): value is ViewDecisionMode {
  return typeof value === 'string' && VIEW_DECISION_MODES.some((mode) => mode === value)
}

/** Checks a spec's `interaction` metadata; problems are added to `check`. */
export function readInteraction(raw: unknown, check: Check): ViewInteraction | undefined {
  if (!isPlainObject(raw)) {
    return void addError(check, 'interaction', 'must be an object')
  }
  // another version's fields cannot be judged by this one's rules
  if (raw.version !== VIEW_INTERACTION_VERSION) {
    return void addError(
      check,
      'interaction.version',
      raw.version === undefined
        ? 'is required'
        : `is not supported; the supported version is ${VIEW_INTERACTION_VERSION}`
    )
  }
  checkKeys(raw, ['version', 'mode', 'text'], 'interaction', check)
  const { mode, text } = raw
  if (!isDecisionMode(mode)) {
    addError(check, 'interaction.mode', `must be one of ${VIEW_DECISION_MODES.join(' | ')}`)
  }
  if (typeof text !== 'string' || text.trim() === '') {
    addError(check, 'interaction.text', 'must be a non-empty string')
  } else if (utf8Length(text) > MAX_VIEW_INTERACTION_TEXT_BYTES) {
    addError(check, 'interaction.text', `must be at most ${MAX_VIEW_INTERACTION_TEXT_BYTES} bytes`)
  }
  return isDecisionMode(mode) && typeof text === 'string'
    ? { version: VIEW_INTERACTION_VERSION, mode, text }
    : undefined
}

function checkQuestion(question: ViewFieldQuestion, path: string, check: Check): void {
  if (question.header !== undefined && mentionsCredential(question.header)) {
    addError(check, `${path}.header`, 'credential-shaped header is not permitted')
  }
  const values = new Set<string>()
  question.options?.forEach((option, index) => {
    if (values.has(option.value)) {
      addError(check, `${path}.options[${index}].value`, 'duplicate option value')
    }
    values.add(option.value)
  })
  const problem =
    question.default === undefined ? undefined : replyValueError(question, question.default)
  if (problem) {
    addError(check, `${path}.default`, problem)
  }
}

function checkControlCounts(
  mode: ViewDecisionMode,
  buttons: readonly VisitedNode[],
  fields: readonly VisitedNode[],
  check: Check
): void {
  if (mode === 'action') {
    if (buttons.length === 0) {
      addError(check, 'root', 'an action view needs at least one button')
    }
    for (const { path } of buttons.slice(MAX_OPTIONS)) {
      addError(check, path, `an action view allows at most ${MAX_OPTIONS} buttons`)
    }
    for (const { path } of fields) {
      addError(check, path, "a field needs interaction.mode 'form'")
    }
    return
  }
  if (fields.length === 0) {
    addError(check, 'root', 'a form view needs at least one field')
  }
  for (const { path } of fields.slice(MAX_VIEW_REPLY_FIELDS)) {
    addError(check, path, `a form view allows at most ${MAX_VIEW_REPLY_FIELDS} fields`)
  }
  if (buttons.length === 0) {
    addError(check, 'root', 'a form view needs one submit button after its fields')
  }
  for (const { path } of buttons.slice(1)) {
    addError(check, path, 'a form view allows only one submit button')
  }
  const last = fields.at(-1)
  if (buttons[0] && last && check.visited.indexOf(buttons[0]) < check.visited.indexOf(last)) {
    addError(check, buttons[0].path, 'the submit button must come after every field')
  }
}

/** Checks the rules a tree must meet before its controls can be answered. */
export function checkInteractiveTree(
  title: string,
  interaction: ViewInteraction,
  check: Check
): void {
  const buttons: VisitedNode[] = []
  const fields: VisitedNode[] = []
  const controlIds = new Map<string, 'button' | 'field'>()
  const prompts: { path: string; text: string }[] = [
    { path: 'title', text: title },
    { path: 'interaction.text', text: interaction.text }
  ]
  let takesText = false
  for (const visited of check.visited) {
    const { node, path } = visited
    if (!ALLOWED_IN_INTERACTIVE_VIEW[node.type]) {
      addError(check, `${path}.type`, `${node.type} is not allowed in an interactive view`)
    }
    const text = node.props?.text
    if (node.type === 'markdown' && typeof text === 'string' && hasMarkdownLink(text)) {
      addError(check, `${path}.props.text`, 'links are not allowed in an interactive view')
    }
    if (node.type === 'section' && typeof node.props?.title === 'string') {
      prompts.push({ path: `${path}.props.title`, text: node.props.title })
    }
    let control: { id: unknown; path: string }
    if (node.type === 'button') {
      buttons.push(visited)
      control = { id: node.props?.action, path: `${path}.props.action` }
    } else if (node.type === 'field') {
      fields.push(visited)
      const question = asFieldQuestion(node.props?.question)
      control = { id: question?.id, path: `${path}.props.question.id` }
      if (question) {
        takesText ||= question.type === 'text'
        checkQuestion(question, `${path}.props.question`, check)
      }
    } else {
      continue
    }
    if (typeof control.id !== 'string') {
      continue
    }
    const earlier = controlIds.get(control.id)
    // the question reader already refuses two fields with one id
    if (earlier && (earlier === 'button' || node.type === 'button')) {
      addError(check, control.path, `duplicate control id '${shorten(control.id)}'`)
    }
    controlIds.set(control.id, node.type)
  }
  checkControlCounts(interaction.mode, buttons, fields, check)
  if (takesText) {
    for (const { path, text } of prompts) {
      if (mentionsCredential(text)) {
        addError(check, path, 'credential-shaped text is not permitted with a text field')
      }
    }
  }
}
