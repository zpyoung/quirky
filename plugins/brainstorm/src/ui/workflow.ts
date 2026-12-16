import type { ChatBlock, ChatField, ChatValues, ChatView } from '@quirky/plugin-sdk'
import {
  onWorkflowPanel,
  type WorkflowPanelControls,
  type WorkflowPanelState
} from '@quirky/plugin-sdk/panel'
import { workflowMarkdown } from './workflow-markdown.ts'

type FieldValue = ChatValues[string]
type Change = (id: string, value: FieldValue) => void
type SyncWorkflow = (state: WorkflowPanelState, controls: WorkflowPanelControls) => void
type FieldBinding = {
  node: HTMLElement
  apply: (value: FieldValue | undefined) => void
}

let nextId = 0
const elementId = () => `workflow-${++nextId}`

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className?: string,
  text?: string
): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag)
  if (className) {
    node.className = className
  }
  if (text !== undefined) {
    node.textContent = text
  }
  return node
}

function renderField(field: ChatField, change: Change): FieldBinding {
  const hint = field.hint ? element('p', 'workflow-hint', field.hint) : undefined
  if (hint) {
    hint.id = elementId()
  }
  if (field.kind === 'text') {
    const node = element('div', 'workflow-field')
    const label = element('label', undefined, field.label)
    const input = element('textarea')
    input.id = elementId()
    input.name = field.id
    input.rows = 2
    input.maxLength = 65536
    input.required = Boolean(field.required)
    label.htmlFor = input.id
    node.append(label)
    if (hint) {
      input.setAttribute('aria-describedby', hint.id)
      node.append(hint)
    }
    node.append(input)
    input.addEventListener('input', () => change(field.id, input.value))
    return {
      node,
      apply(value = field.initial) {
        const text = typeof value === 'string' ? value : ''
        if (input.value !== text) {
          input.value = text
        }
      }
    }
  }

  const node = element('fieldset', 'workflow-field')
  node.append(element('legend', undefined, field.label + (field.required ? ' (required)' : '')))
  if (hint) {
    node.setAttribute('aria-describedby', hint.id)
    node.append(hint)
  }
  const choices = element('div', 'workflow-choices')
  node.append(choices)
  const multi = field.kind === 'multi'
  const inputs: HTMLInputElement[] = []
  let selected: readonly string[] = []
  for (const choice of field.choices ?? []) {
    const option = element('div', 'workflow-option')
    const label = element('label')
    const input = element('input')
    input.type = multi ? 'checkbox' : 'radio'
    input.name = field.id
    input.value = choice.id
    input.required = !multi && Boolean(field.required)
    const words = element('span')
    const name = element('span', undefined, choice.label)
    name.id = elementId()
    words.append(name)
    input.setAttribute('aria-labelledby', name.id)
    const descriptions: string[] = []
    if (choice.recommended) {
      const badge = element('span', 'workflow-recommended', 'Recommended')
      badge.id = elementId()
      words.append(badge)
      descriptions.push(badge.id)
    }
    label.append(input, words)
    option.append(label)
    if (choice.detail) {
      const detail = workflowMarkdown(choice.detail)
      detail.id = elementId()
      option.append(detail)
      descriptions.push(detail.id)
    }
    if (descriptions.length) {
      input.setAttribute('aria-describedby', descriptions.join(' '))
    }
    input.addEventListener('change', () => {
      if (multi) {
        const next = input.checked
          ? [...selected, choice.id]
          : selected.filter((id) => id !== choice.id)
        selected = next
        change(field.id, next)
      } else if (input.checked) {
        change(field.id, choice.id)
      }
    })
    inputs.push(input)
    choices.append(option)
  }
  return {
    node,
    apply(value = field.initial) {
      selected = Array.isArray(value) ? value : []
      for (const input of inputs) {
        const checked = multi ? selected.includes(input.value) : value === input.value
        if (input.checked !== checked) {
          input.checked = checked
        }
      }
    }
  }
}

function renderBlock(
  block: ChatBlock,
  fields: Map<string, FieldBinding>,
  change: Change,
  act: (id: string) => void
) {
  const card = element(block.collapsed ? 'details' : 'section', 'workflow-card')
  card.dataset.blockId = block.id
  card.dataset.layout = block.layout ?? 'stack'
  if (block.collapsed) {
    card.append(element('summary', undefined, block.title ?? block.id))
  } else if (block.title) {
    card.append(element('h2', undefined, block.title))
  }
  const content = element('fieldset', 'workflow-card__content')
  if (block.body) {
    content.append(workflowMarkdown(block.body))
  }
  for (const message of block.messages ?? []) {
    const row = element('div', 'workflow-message')
    row.append(element('strong', undefined, message.author), workflowMarkdown(message.text))
    content.append(row)
  }
  for (const field of block.fields ?? []) {
    const binding = renderField(field, change)
    fields.set(field.id, binding)
    content.append(binding.node)
  }
  if (block.actions?.length) {
    const actions = element('div', 'workflow-actions')
    for (const action of block.actions) {
      const button = element('button', 'workflow-action', action.label)
      button.type = 'button'
      button.dataset.style = action.style ?? 'secondary'
      button.addEventListener('click', () => act(action.id))
      actions.append(button)
    }
    content.append(actions)
  }
  card.append(content)
  return { card, content }
}

function renderProgress(progress: NonNullable<ChatView['progress']>) {
  const list = element('ol', 'workflow-progress')
  list.setAttribute('role', 'list')
  list.setAttribute('aria-label', 'Workflow progress')
  for (const stage of progress) {
    const row = element('li')
    const mark = element(
      'span',
      'workflow-progress__mark',
      stage.state === 'past' ? '✓' : stage.state === 'current' ? '●' : '○'
    )
    mark.setAttribute('aria-hidden', 'true')
    row.append(mark)
    if (stage.state === 'current') {
      row.setAttribute('aria-current', 'step')
    } else {
      row.append(
        element('span', 'workflow-sr-only', stage.state === 'past' ? 'Completed: ' : 'Upcoming: ')
      )
    }
    row.append(stage.label)
    list.append(row)
  }
  return list
}

function sameValue(a: FieldValue, b: FieldValue | undefined) {
  return (
    a === b ||
    (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]))
  )
}

function mountWorkflow(state: WorkflowPanelState, bridge: WorkflowPanelControls): SyncWorkflow {
  const root = element('main', 'quirky-panel')
  root.id = 'workflow'
  const fields = new Map<string, FieldBinding>()
  const groups: HTMLFieldSetElement[] = []
  const drafts = new Map<string, { value: FieldValue; accepted: boolean }>()
  let controls = bridge
  let values = state.values
  let hostBusy = state.busy
  let acting = false
  let disabled: boolean | undefined
  const notice = element('p', 'workflow-notice')
  notice.setAttribute('role', 'status')

  function syncDisabled() {
    const next = hostBusy || acting
    if (disabled === next) {
      return
    }
    disabled = next
    root.setAttribute('aria-busy', String(next))
    for (const group of groups) {
      group.disabled = next
    }
  }

  function change(id: string, value: FieldValue) {
    const draft = { value, accepted: false }
    drafts.set(id, draft)
    notice.textContent = ''
    void controls.update(id, value).then(
      () => {
        draft.accepted = true
      },
      () => {
        if (drafts.get(id) === draft) {
          drafts.delete(id)
          fields.get(id)?.apply(values[id])
          notice.textContent = 'Couldn’t update this draft.'
        }
      }
    )
  }

  function act(id: string) {
    if (hostBusy || acting) {
      return
    }
    notice.textContent = ''
    acting = true
    syncDisabled()
    void controls
      .act(id)
      .catch(() => {
        notice.textContent = 'Couldn’t run that action. Try again.'
      })
      .finally(() => {
        acting = false
        syncDisabled()
      })
  }

  root.dataset.surface = state.surface
  root.setAttribute(
    'aria-label',
    state.surface === 'sidePanel' ? 'Brainstorm side panel' : 'Brainstorm transcript'
  )
  if (state.surface === 'sidePanel' && state.progress?.length) {
    root.append(renderProgress(state.progress))
  }
  for (const block of state.blocks) {
    const { card, content } = renderBlock(block, fields, change, act)
    root.append(card)
    groups.push(content)
  }
  root.append(notice)
  document.body.append(root)

  let height = 0
  function reportHeight() {
    const next = Math.ceil(root.getBoundingClientRect().height)
    if (next > 0 && next !== height) {
      height = next
      void controls.resize(height).catch(() => observer.disconnect())
    }
  }
  const observer = new ResizeObserver(reportHeight)
  observer.observe(root)
  // An offscreen frame can wait indefinitely for its first animation frame.
  reportHeight()

  return (next: WorkflowPanelState, latest: WorkflowPanelControls) => {
    controls = latest
    values = next.values
    hostBusy = next.busy
    syncDisabled()
    for (const [id, binding] of fields) {
      const draft = drafts.get(id)
      const value = values[id]
      if (draft && (!draft.accepted || !sameValue(draft.value, value))) {
        continue
      }
      drafts.delete(id)
      binding.apply(value)
    }
  }
}

let sync: SyncWorkflow | undefined
onWorkflowPanel((state, controls) => {
  // Each frame is bound to a snapshot revision. Draft echoes must not reset focus or disclosures.
  sync ??= mountWorkflow(state, controls)
  sync(state, controls)
})
