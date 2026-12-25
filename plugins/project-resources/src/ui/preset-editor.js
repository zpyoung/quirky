import { opensFromPreset } from '../preset-source'
import { button, element } from './panel-element.js'
import { DELETED, stepName } from './preset-description.js'
import { nameOf } from './resource-name.js'
import { kindOf } from './resource-row.js'
import { editorKeys } from './row-prompts.js'
import { choice, picker, TARGETS, targetProblem } from './start-draft.js'

export const MAX_ENTRIES = 20
const FULL = 'A preset can have 20 entries.'

const hint = (text, attributes = {}) => element('p', { class: 'hint', ...attributes }, text)

function terminalField({ key, step }, { t, setTitle }) {
  const input = element('input', {
    type: 'text',
    maxlength: '200',
    autocomplete: 'off',
    'data-control': `preset-title:${key}`,
    input: () => setTitle(key, input.value)
  })
  input.value = step.title
  return element('label', { class: 'field' }, element('span', {}, t('Terminal title')), input)
}

/** Another agent or another way to start it is another entry, so nothing earlier passes for it. */
function agentFields({ key, step }, { t, options, agentName, setAgent }) {
  const agents = options?.agents ?? []
  const isKnown = agents.some(({ id }) => id === step.agent)
  const offered = [
    ...(isKnown ? [] : [{ id: step.agent, text: agentName(step.agent) }]),
    ...agents.map(({ id, label }) => ({ id, text: label }))
  ]
  const isTask = step.target === 'task'
  return [
    picker(
      t('Agent'),
      `preset-agent:${key}`,
      offered,
      step.agent,
      (agent) => setAgent(key, { agent }),
      // Only one agent can look into something without changing it.
      { disabled: isTask ? null : '' }
    ),
    picker(
      t('Start as'),
      `preset-target:${key}`,
      ['task', 'investigation'].map((target) => ({
        id: target,
        text: t(TARGETS[target]),
        disabled: target !== step.target && options && targetProblem(options, target, t) ? '' : null
      })),
      step.target,
      (target) => setAgent(key, { target })
    )
  ]
}

function entryRow(row, index, draft, view) {
  const { t, agentName, move, remove, require } = view
  const { key, step } = row
  const entry = step.kind === 'resource' ? draft.entries.get(step.resourceId) : null
  // Not read yet, which says nothing about whether it's still there.
  const isPending = step.kind === 'resource' && entry === undefined
  const name = isPending ? t('Loading…') : stepName({ step, entry }, { t, agentName })
  const quiet = (label, control, describe, click, attributes = {}) =>
    button(t(label), `preset-${control}:${key}`, click, {
      class: 'quiet',
      'aria-label': t(describe, { name }),
      ...attributes
    })
  const kind = step.kind === 'terminal' ? t('Terminal') : step.kind === 'agent' ? t('Agent') : null
  return element(
    'li',
    { 'data-step': key, tabindex: '-1' },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        element('strong', {}, name),
        kind || entry ? element('p', { class: 'meta' }, kind ?? kindOf(entry, t)) : null,
        entry === null && step.kind === 'resource'
          ? element('p', { class: 'problem' }, t(DELETED))
          : null
      ),
      element(
        'div',
        { class: 'actions' },
        ...choice({
          control: `preset-required:${key}`,
          type: 'checkbox',
          label: t('Required'),
          reason: null,
          checked: step.required,
          change: (required) => require(key, required),
          'aria-label': t('{name} is required', { name })
        }),
        quiet('Move up', 'up', 'Move {name} up', () => move(key, -1), {
          disabled: index === 0 ? '' : null
        }),
        quiet('Move down', 'down', 'Move {name} down', () => move(key, 1), {
          disabled: index === draft.rows.length - 1 ? '' : null
        }),
        quiet('Remove', 'remove', 'Remove {name}', () => remove(key))
      )
    ),
    step.kind === 'terminal' ? terminalField(row, view) : null,
    step.kind === 'agent' ? element('div', { class: 'columns' }, ...agentFields(row, view)) : null
  )
}

function resourceChoice({ entry }, draft, { t, includeResource }) {
  const { id } = entry
  const isUsed = draft.rows.some(({ step }) => step.resourceId === id)
  const reason = isUsed
    ? null
    : !opensFromPreset(entry.source)
      ? t("This can't be opened from a preset.")
      : draft.rows.length >= MAX_ENTRIES
        ? t(FULL)
        : null
  return element(
    'li',
    {},
    ...choice({
      control: `preset-use:${id}`,
      type: 'checkbox',
      label: nameOf(entry),
      reason,
      checked: isUsed,
      change: (checked) => includeResource(entry, checked)
    })
  )
}

function resourceChoices(draft, view) {
  const { t, more } = view
  const { rows, cursor, isFailed } = draft.choices
  return element(
    'div',
    { id: 'preset-resources', role: 'group', 'aria-label': t('Saved resources to add') },
    rows === null
      ? hint(t(isFailed ? "Couldn't read this now." : 'Loading…'))
      : rows.length > 0
        ? element(
            'ul',
            { class: 'choices' },
            ...rows.map((row) => resourceChoice(row, draft, view))
          )
        : hint(t('Save a resource first, then add it here.')),
    cursor
      ? button(t('Load more resources'), 'preset-more-resources', more, { class: 'quiet' })
      : null
  )
}

/** Null when an agent can be added. */
function whyNoAgent({ options, isOptionsFailed, t }) {
  if (!options) {
    return t(isOptionsFailed ? "Couldn't read which agents can be started." : 'Loading…')
  }
  return options.agents.length > 0 ? null : targetProblem(options, 'task', t)
}

function addButtons(draft, view) {
  const { t, chooseResources, addTerminal, addAgent } = view
  const isFull = draft.rows.length >= MAX_ENTRIES
  const noAgent = isFull ? null : whyNoAgent(view)
  return [
    element(
      'div',
      { class: 'actions' },
      button(t('Add resource'), 'preset-add-resource', chooseResources, {
        'aria-expanded': String(Boolean(draft.choices)),
        'aria-controls': draft.choices ? 'preset-resources' : null
      }),
      button(t('Add terminal'), 'preset-add-terminal', addTerminal, {
        disabled: isFull ? '' : null
      }),
      button(t('Add agent'), 'preset-add-agent', addAgent, {
        disabled: isFull || noAgent ? '' : null,
        'aria-describedby': noAgent ? 'preset-no-agent' : null
      })
    ),
    isFull ? hint(t(FULL)) : null,
    noAgent ? hint(noAgent, { id: 'preset-no-agent' }) : null
  ]
}

/** Everything that a preset holds, as someone changes it. */
export function presetEditor(draft, view) {
  const { t, setName, save, cancel } = view
  const name = element('input', {
    type: 'text',
    maxlength: '100',
    autocomplete: 'off',
    'data-control': 'preset-name',
    input: () => setName(name.value),
    keydown: editorKeys(save, view.leaveUnchanged)
  })
  name.value = draft.name
  return [
    element('h3', { tabindex: '-1' }, t(draft.id ? 'Edit preset' : 'New preset')),
    element('label', { class: 'field' }, element('span', {}, t('Name')), name),
    draft.rows.length > 0
      ? element(
          'ol',
          { 'aria-label': t('Entries') },
          ...draft.rows.map((row, index) => entryRow(row, index, draft, view))
        )
      : hint(t('No entries yet. They open in the order that you add them.')),
    ...addButtons(draft, view),
    draft.choices ? resourceChoices(draft, view) : null,
    hint(t('A preset never keeps commands, terminal history, goals or passwords.')),
    draft.notice ? element('p', { class: 'problem', role: 'alert' }, t(draft.notice)) : null,
    element(
      'div',
      { class: 'actions' },
      button(t('Save preset'), 'preset-save', save, { class: 'primary' }),
      button(t('Cancel'), 'preset-cancel', cancel, { class: 'quiet' })
    )
  ].filter(Boolean)
}
