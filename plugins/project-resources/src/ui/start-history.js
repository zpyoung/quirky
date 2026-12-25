import { button, element } from './panel-element.js'
import { TARGETS } from './start-draft.js'

const STATES = {
  draft: 'Draft. Nothing was started.',
  sending: 'Asked to start. Waiting for an answer.',
  unknown: 'Not known whether this started. Check before you start it again.',
  opened: 'Sent to New loop. Not started.',
  not_found: "It wasn't started.",
  refused: 'Not started.',
  canceled: 'Canceled. Nothing was started.'
}
const REASONS = {
  workspace_not_found: "Its folder or worktree wasn't there.",
  lease_denied: 'The host no longer allowed it.',
  worker_cap_reached: 'The limit for agents was reached.',
  peer_offline: "The computer with this workspace couldn't start it.",
  agent_unavailable: "This agent couldn't start that way any more.",
  scope_denied: 'Project Resources lost access to this project.',
  launch_failed: "The agent couldn't be started.",
  window_unavailable: "New loop couldn't be opened.",
  not_enabled: 'Workstreams is turned off.',
  incompatible: 'Workstreams needs an update.',
  refused: "Workstreams didn't accept it."
}
const COORDINATORS = {
  started: 'Workstream created. Its coordinator started.',
  not_started: "Workstream created. Its coordinator didn't start."
}
const INSTRUCTIONS = {
  missed: "Agent started, but it didn't get its instructions.",
  unconfirmed: "Agent started. It isn't confirmed that it got its instructions."
}

function appliedText({ target, worker, instructions }) {
  if (target === 'loop') {
    return 'Loop started.'
  }
  if (target === 'workstream') {
    return COORDINATORS[worker] ?? "Workstream created. Its coordinator hasn't been confirmed."
  }
  return worker === 'stopped'
    ? 'Agent started, then Quirky stopped it because access changed.'
    : (INSTRUCTIONS[instructions] ?? 'Agent started.')
}

/** What is known, and never that something still works on it. */
export function statusOf(start, t) {
  const { state, reason } = start
  if (state === 'applied') {
    return t(appliedText(start))
  }
  const why = state === 'refused' ? REASONS[reason] : null
  return why ? `${t(STATES[state])} ${t(why)}` : t(STATES[state])
}

const isCoordinatorOpen = ({ state, target, worker }) =>
  state === 'applied' && target === 'workstream' && (worker === 'pending' || worker === 'unknown')

/** Its owner may still answer without anyone pressing Check. */
export const isWatched = ({ state, target, worker }) =>
  state === 'sending' ||
  state === 'opened' ||
  (state === 'applied' && target === 'workstream' && worker === 'pending')

const isOpenable = ({ state, target, worker, reference }) =>
  state === 'applied' && target !== 'loop' && worker !== 'stopped' && Boolean(reference)

/** Only what helps with the state that it is in. */
export function startButtons(start, { t, open, check, confirm, preview, cancel }) {
  const { id, state, canSend, summary } = start
  const act = (label, control, run) =>
    button(t(label), `${control}-${id}`, () => run(start), {
      class: 'quiet',
      'aria-label': `${t(label)}: ${summary}`
    })
  return [
    isOpenable(start) ? act('Open', 'open', open) : null,
    ['sending', 'unknown'].includes(state) || isCoordinatorOpen(start)
      ? act('Check', 'check', check)
      : null,
    state === 'draft' ? act('Preview', 'preview', preview) : null,
    state === 'opened' && canSend ? act('Open again', 'again', confirm) : null,
    state === 'not_found' && canSend ? act('Send again', 'again', preview) : null,
    ['draft', 'opened', 'not_found'].includes(state) ? act('Cancel', 'cancel', cancel) : null
  ].filter(Boolean)
}

function startRow(start, view) {
  const { t, canEdit, at } = view
  const { id, target, placeName, state, sentAt, createdAt, summary } = start
  const buttons = canEdit ? startButtons(start, view) : []
  const facts = [canEdit ? t(TARGETS[target]) : null, placeName, at(sentAt ?? createdAt)]
  return element(
    'li',
    { 'data-start': id, 'data-state': state, tabindex: '-1' },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        element('strong', {}, canEdit ? summary : t(TARGETS[target])),
        element('p', { class: 'meta' }, facts.filter(Boolean).join(' · ')),
        element('p', { 'data-status': '' }, statusOf(start, t))
      ),
      buttons.length > 0 ? element('div', { class: 'actions' }, ...buttons) : null
    )
  )
}

/** Everything that was planned or started here, newest first. */
export function startHistory({ starts, startsCursor }, view) {
  const { t, canEdit, more } = view
  return [
    element('h2', { tabindex: '-1' }, t('Started work')),
    canEdit
      ? null
      : element('p', { class: 'hint' }, t('Start work on the computer that has this project.')),
    starts === null
      ? element('p', { class: 'hint' }, t('Loading…'))
      : starts.length > 0
        ? element(
            'ul',
            { 'aria-label': t('Started work') },
            ...starts.map((start) => startRow(start, view))
          )
        : element('p', { class: 'hint' }, t('Nothing was started from resources here yet.')),
    startsCursor ? button(t('Load more'), 'more-starts', more, { class: 'quiet' }) : null
  ].filter(Boolean)
}
