import { button, element } from './panel-element.js'
import { nameOf } from './resource-name.js'
import { textOf } from './resource-row.js'

export const MAX_CHOSEN = 20
const MAX_GOAL = 4000

export const TARGETS = {
  task: 'Task',
  investigation: 'Read-only investigation',
  loop: 'Loop',
  workstream: 'Workstream'
}

const PLACE_PROBLEMS = {
  no_workspace: 'This project has no folder or worktree to start in.',
  remote: "Agents can't be started in this workspace from here.",
  missing: "The folder of this workspace isn't there now.",
  no_answer: "This couldn't be checked. Refresh to try again."
}
const TARGET_PROBLEMS = {
  ...PLACE_PROBLEMS,
  no_agent: 'No agent was found on this Mac.',
  no_claude: "This needs Claude, which wasn't found on this Mac.",
  not_enabled: 'Turn on Workstreams to use this.',
  incompatible: 'Update Workstreams to use this.',
  not_granted: "Workstreams doesn't have access to this project."
}

/** What the target can start with here. An investigation has one agent and a loop asks later. */
export const agentsFor = ({ agents, coordinators }, target) =>
  target === 'task' ? agents : target === 'workstream' ? coordinators : []

/** Why an agent can't be given this one where the work would start, or null when it can. */
export function refusalOf({ source, visibility }, { draft, options }, t) {
  if (visibility !== 'agents') {
    return t('Only people can use this. Choose Let agents use this first.')
  }
  if (source.kind === 'external-item') {
    return t("This file is outside the project, so an agent can't be told where it is.")
  }
  if (
    source.kind !== 'workspace-path' ||
    (draft.target !== 'workstream' && source.workspaceKey === draft.workspaceId)
  ) {
    return null
  }
  const place = options?.workspaces.find(({ id }) => id === source.workspaceKey)
  return place
    ? t('This file is in {name}. Start there, or save the project file.', { name: place.name })
    : t('This file is in another workspace. Start there, or save the project file.')
}

/** What the preview would be of. A choice that doesn't fit the place or the target is left out. */
export const chosenIn = (open, t) =>
  open.choices.filter(
    ({ entry }) => open.draft.chosen.has(entry.id) && refusalOf(entry, open, t) === null
  )

/** The first thing that is missing and the control that it belongs to, or null. */
export function missingIn(open, t) {
  const { draft, options } = open
  const count = chosenIn(open, t).length
  return (
    [
      [count === 0, 'use', 'Choose at least one resource.'],
      [count > MAX_CHOSEN, 'use', 'Choose up to 20 resources.'],
      [!draft.target || options.targets[draft.target], 'target', 'Choose what to start.'],
      [!draft.goal.trim(), 'goal', 'Say what this work should do.']
    ].find(([fails]) => fails) ?? null
  )
}

const hint = (id, text) => element('p', { class: 'hint', id }, text)

/** A box or a radio button with its reason, which a screen reader reads with it. */
function choice({ control, label, reason, checked, change, ...attributes }) {
  const why = reason ? `why-${control}` : null
  const input = element('input', {
    'data-control': control,
    disabled: reason ? '' : null,
    'aria-describedby': why,
    change: () => change(input.checked),
    ...attributes
  })
  input.checked = checked
  return [
    element('label', { class: 'choice' }, input, element('span', {}, label)),
    why ? hint(why, reason) : null
  ]
}

function resourceChoice({ entry }, open, { t, choose, include, share }) {
  const { id } = entry
  const { chosen } = open.draft
  const name = nameOf(entry)
  const reason = refusalOf(entry, open, t)
  const isChosen = reason === null && chosen.has(id)
  return element(
    'li',
    { 'data-choice': id },
    ...choice({
      control: `use-${id}`,
      type: 'checkbox',
      label: name,
      reason,
      checked: isChosen,
      change: (checked) => choose(id, checked)
    }),
    entry.visibility === 'agents'
      ? null
      : button(t('Let agents use this'), `share-${id}`, () => share(entry), {
          class: 'quiet',
          'aria-label': t('Let agents use {name}', { name })
        }),
    ...(isChosen && textOf(entry)
      ? choice({
          control: `text-${id}`,
          type: 'checkbox',
          label: t('Include saved text'),
          reason: null,
          checked: chosen.get(id),
          change: (checked) => include(id, checked),
          'aria-label': t('Include saved text of {name}', { name })
        })
      : [])
  )
}

function resourceChoices(open, actions) {
  const { t, more } = actions
  const { choices, cursor, collection } = open
  return element(
    'fieldset',
    {},
    element(
      'legend',
      {},
      collection ? t('Resources in “{name}”', { name: collection.name }) : t('Resources')
    ),
    choices === null
      ? element('p', { class: 'hint' }, t(open.choicesProblem ?? 'Loading…'))
      : choices.length > 0
        ? element(
            'ul',
            { class: 'choices' },
            ...choices.map((row) => resourceChoice(row, open, actions))
          )
        : element('p', { class: 'hint' }, t('Save a resource first. Work starts from those.')),
    cursor ? button(t('Load more resources'), 'more-choices', more, { class: 'quiet' }) : null
  )
}

const targetChoices = ({ draft, options }, { t, change }) =>
  element(
    'fieldset',
    {},
    element('legend', {}, t('Start as')),
    ...Object.entries(TARGETS).flatMap(([target, label]) => {
      const problem = options?.targets[target]
      return choice({
        control: `target-${target}`,
        type: 'radio',
        name: 'start-as',
        label: t(label),
        reason: problem ? t(TARGET_PROBLEMS[problem]) : null,
        checked: draft.target === target,
        change: () => change({ target })
      })
    })
  )

function picker(label, control, options, value, change, attributes = {}) {
  const select = element(
    'select',
    { 'data-control': control, change: () => change(select.value), ...attributes },
    ...options.map(({ id, text, disabled = null }) =>
      element('option', { value: id, disabled }, text)
    )
  )
  select.value = value ?? ''
  return element('label', { class: 'field' }, element('span', {}, label), select)
}

const placeChoice = ({ draft, options }, { t, change }) =>
  picker(
    t('Where'),
    'where',
    options.workspaces.map(({ id, name, disabled }) => ({
      id,
      text: disabled ? `${name} · ${t(PLACE_PROBLEMS[disabled])}` : name,
      disabled: disabled ? '' : null
    })),
    draft.workspaceId,
    (workspaceId) => change({ workspaceId })
  )

function agentChoice({ draft, options }, { t, change }) {
  const { target } = draft
  if (target === 'investigation') {
    const claude = options.agents.find(({ id }) => id === 'claude') ?? { label: 'Claude' }
    return picker(t('Agent'), 'agent', [{ id: '', text: claude.label }], '', () => {}, {
      disabled: ''
    })
  }
  return picker(
    t(target === 'workstream' ? 'Coordinator' : 'Agent'),
    'agent',
    agentsFor(options, target).map(({ id, label }) => ({ id, text: label })),
    draft.agent,
    (agent) => change({ agent })
  )
}

/** Everything someone chooses before they see the preview. */
export function startForm(open, actions) {
  const { t, setGoal, preview, cancel } = actions
  const { draft, options } = open
  const goal = element('textarea', {
    'data-control': 'goal',
    rows: '4',
    maxlength: String(MAX_GOAL),
    input: () => setGoal(goal.value)
  })
  goal.value = draft.goal
  const { target } = draft
  return element(
    'div',
    { class: 'form' },
    resourceChoices(open, actions),
    targetChoices(open, actions),
    element('label', { class: 'field' }, element('span', {}, t('Goal')), goal),
    options && target !== 'workstream' ? placeChoice(open, actions) : null,
    options && target && target !== 'loop' ? agentChoice(open, actions) : null,
    open.isAsking ? hint(null, t('Loading…')) : null,
    element(
      'div',
      { class: 'actions' },
      button(t('Preview'), 'preview', preview, {
        class: 'primary',
        disabled: options && open.choices && !open.isAsking ? null : ''
      }),
      button(t('Cancel'), 'cancel', cancel, { class: 'quiet' })
    )
  )
}
