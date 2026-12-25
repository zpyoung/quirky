import { healthProblem, shortRevision } from './health-description.js'
import { button, element } from './panel-element.js'
import { TARGETS } from './start-draft.js'

const PERMISSIONS = {
  'full-access': "Full access: it won't ask before it runs commands or changes files.",
  ask: 'Asks before it runs commands or changes files.',
  'accept-edits': 'Edits files without asking. Asks before other commands.',
  auto: 'Auto: it decides when to ask.',
  plan: 'Plan: it proposes a plan first.',
  'own-settings': "Its own settings. Quirky can't tell what it asks about."
}
/** Codex keeps its sandbox when it asks, and only asks about what lies outside of it. */
const CODEX_ASKS =
  'Asks before it goes outside its sandbox. In its workspace it can run commands and change files without asking.'
const EFFECTS = {
  task: 'Starts one agent in {workspace}.',
  investigation:
    "Claude starts in Plan mode, so it proposes a plan and doesn't edit until you approve it. After that its other permission settings apply. Quirky doesn't block changes itself.",
  loop: 'Opens New loop with these instructions. Nothing runs until you press Start loop.',
  workstream:
    'Creates a Workstream with its own folder and starts its coordinator, which can create worktrees and start more agents. It is told to run at most {limit} at a time. Provider charges may apply to each.'
}
const CONFIRMS = {
  task: 'Start agent',
  investigation: 'Start investigation',
  loop: 'Open in New loop',
  workstream: 'Create Workstream'
}
const SURFACES = { chat: 'Chat', terminal: 'Terminal' }
const CHOSEN_LATER = 'You choose this in New loop.'

const permissionOf = ({ agent, permissionMode }) =>
  agent === 'codex' && permissionMode === 'ask' ? CODEX_ASKS : PERMISSIONS[permissionMode]

const fact = (name, value, hint = null) => [
  element('dt', {}, name),
  element('dd', {}, value, hint && element('p', { class: 'hint' }, hint))
]

function facts(preview, view) {
  const { target, goal, workspace, agent, surface, title } = preview
  const { t, project, agentName } = view
  const isLoop = target === 'loop'
  return element(
    'dl',
    {},
    ...fact(t('Start as'), t(TARGETS[target])),
    ...fact(t('Goal'), goal),
    ...(target === 'workstream'
      ? fact(t('Workstream name'), title, t('This name is visible on paired devices.'))
      : []),
    ...fact(t('Project'), project),
    ...fact(t('Host'), t('This Mac')),
    ...(workspace ? fact(t('Workspace'), workspace.name) : []),
    ...fact(
      t(target === 'workstream' ? 'Coordinator' : 'Agent'),
      isLoop ? t(CHOSEN_LATER) : agentName(agent)
    ),
    ...fact(t('Opens as'), t(isLoop ? 'New loop' : SURFACES[surface])),
    ...fact(t('Permissions'), t(isLoop ? CHOSEN_LATER : permissionOf(preview)))
  )
}

function reviewedResource({ title, revision, includedText, health }, t) {
  const { observedRevision } = health
  return element(
    'li',
    {},
    element('strong', {}, title),
    element(
      'p',
      { class: 'meta' },
      [
        t('Revision {revision}', { revision }),
        observedRevision
          ? t('Version {version}', { version: shortRevision(observedRevision) })
          : null,
        healthProblem(health, t)
      ]
        .filter(Boolean)
        .join(' · ')
    ),
    includedText ? element('pre', { class: 'snippet', tabindex: '0' }, includedText) : null
  )
}

/** Exactly what was frozen, so nothing is sent that wasn't shown here. */
export function startPreview({ state, preview }, view) {
  const { t, confirm, edit, cancel, isSending } = view
  const { target, workspace, workerLimit, resources, prompt } = preview
  const instructions = t(
    target === 'workstream'
      ? 'Goal sent to the coordinator. Workstreams adds its own instructions.'
      : 'Exact instructions'
  )
  const waits = isSending ? '' : null
  return [
    element('h2', { tabindex: '-1' }, t('Preview')),
    facts(preview, view),
    element('h3', {}, t('Resources')),
    element('ul', {}, ...resources.map((resource) => reviewedResource(resource, t))),
    element('h3', {}, instructions),
    element(
      'pre',
      { class: 'snippet', tabindex: '0', role: 'region', 'aria-label': instructions },
      prompt
    ),
    element('h3', {}, t('What happens')),
    element(
      'p',
      { 'data-effect': '' },
      t(EFFECTS[target], { workspace: workspace?.name, limit: workerLimit })
    ),
    element(
      'div',
      { class: 'actions' },
      // It stays focusable while it is sent, so the keyboard doesn't lose its place.
      button(t(state === 'not_found' ? 'Send again' : CONFIRMS[target]), 'confirm', confirm, {
        class: 'primary',
        'aria-disabled': isSending ? 'true' : null
      }),
      button(t('Edit'), 'edit', edit, { disabled: waits }),
      button(t('Cancel'), 'cancel', cancel, { class: 'quiet', disabled: waits })
    )
  ]
}
