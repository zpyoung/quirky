import { element } from './panel-element.js'
import { nameOf } from './resource-name.js'
import { kindOf } from './resource-row.js'
import { TARGETS } from './start-draft.js'
import { statusOf } from './start-history.js'

export const DELETED = 'The saved resource was deleted.'

const OUTCOMES = {
  reuse: 'Already open',
  open: 'Will open',
  show: 'Will show here',
  permission: 'Needs your permission',
  skipped: 'Skipped. {reason}',
  missing: 'Missing. {reason}'
}
const REASONS = {
  other_workspace: 'This file is in {name}.',
  remote: "This can't be opened on a remote host from here.",
  offline: "This disk or host isn't answering.",
  unsupported: "This version can't show it.",
  provider_off: 'Its plugin is off or has no access to this project.',
  no_answer: "It didn't answer in time.",
  no_window: 'Quirky has no window on this host.',
  agent_unavailable: "{agent} can't be started in this workspace.",
  deleted: DELETED,
  source_missing: 'The source is gone.',
  ambiguous: 'More than one item matches. Repair it in Details.',
  replaced: 'Something else is there now. Check it in Details.',
  never_opened: 'Open {workspace} once first, so its setup and default tabs come first.',
  not_owned: 'Another Quirky keeps the tabs of this workspace.',
  preset_changed: 'It points somewhere else now. Preview the preset again.'
}
const MAYBE_STARTED = {
  terminal: "It isn't known if this terminal started. Look in {workspace}.",
  agent:
    "It isn't known if this agent started or is still open. Check it, or use Start work to start another."
}
const NOTES = {
  rebound: 'Now points to {name}',
  changed: 'Changed since it was saved',
  unsure: "Quirky can't tell if this is open",
  elsewhere: 'This tab now shows another page'
}
const RESULTS = {
  pending: 'Not opened yet',
  reused: 'Already open',
  opened: 'Opened',
  shown: 'Shown here',
  skipped: 'Skipped. {reason}',
  missing: 'Missing. {reason}',
  failed: "Didn't open. {reason}",
  review: 'Not started',
  started: 'Terminal started',
  closed: 'This terminal is closed. Open the preset again for a new one.'
}
const UNKNOWN = {
  resource: "It isn't known if this opened. Try again opens it if it isn't open now.",
  terminal: "It isn't known if this terminal started.",
  agent: MAYBE_STARTED.agent
}

/** A deleted resource leaves no name behind, because a preset never keeps a copy. */
export function stepName({ step, entry }, { t, agentName }) {
  if (step.kind === 'resource') {
    return entry ? nameOf(entry) : t('Deleted resource')
  }
  return step.kind === 'terminal' ? step.title : agentName(step.agent)
}

/** What it is, and whether the rest waits for it. */
export function stepFacts({ step, entry }, { t }) {
  const kind =
    step.kind === 'terminal'
      ? t('Terminal')
      : step.kind === 'agent'
        ? `${t('Agent')} · ${t(TARGETS[step.target])}`
        : entry && kindOf(entry, t)
  return element(
    'p',
    { class: 'meta' },
    [kind, t(step.required ? 'Required' : 'Optional')].filter(Boolean).join(' · ')
  )
}

/** `view.workspace` is where the preset is opened, and `placeName` names any other one. */
function reasonText(row, { t, workspace, agentName, placeName }) {
  const { step, entry, reason, otherWorkspace } = row
  if (reason === 'other_workspace') {
    const name = otherWorkspace ?? placeName(entry?.source.workspaceKey)
    return name ? t(REASONS[reason], { name }) : t('This file is in another workspace.')
  }
  const text = reason === 'start_unresolved' ? MAYBE_STARTED[step.kind] : REASONS[reason]
  return text ? t(text, { workspace, agent: agentName(step.agent) }) : ''
}

/** What opening the preset would do with one entry now. */
export const outcomeText = (row, view) =>
  view.t(OUTCOMES[row.outcome], { reason: reasonText(row, view) }).trim()

export const noteTexts = ({ notes, entry }, { t }) =>
  notes.map((note) => t(NOTES[note], { name: entry ? nameOf(entry) : '' }))

/** What became of one entry, and never that something still works on it. */
export function resultText(row, view) {
  const { step, status, reason, start, isTooOld } = row
  const { t } = view
  if (step.kind === 'agent' && start && ['unknown', 'started'].includes(status)) {
    return statusOf(start, t)
  }
  if (status === 'review' && ['refused', 'canceled'].includes(start?.state)) {
    return `${t(RESULTS.review)}. ${statusOf(start, t)}`
  }
  if (isTooOld) {
    return t("This can't be checked anymore. Open the preset again for a new terminal.")
  }
  if (status === 'sending') {
    return t('Asked for it. Waiting for an answer.')
  }
  if (status === 'unknown') {
    return t(UNKNOWN[step.kind])
  }
  if (status === 'reused' && reason === 'elsewhere') {
    return t('Already open. This tab now shows another page.')
  }
  return t(RESULTS[status], { reason: reasonText(row, view) }).trim()
}
