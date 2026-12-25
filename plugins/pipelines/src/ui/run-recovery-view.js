import { pickRecoveryLocale } from './run-recovery-locales.js'
import { pickWaitLocale } from './stage-wait-view.js'
import { fillText } from './test-commands-view.js'

const recoveryTime = (at) => new Date(at).toLocaleString()

function placeName(workspaceId) {
  return workspaceId.split(/[/:]/).findLast(Boolean) || workspaceId
}

function waitedFor(lang, state) {
  const since = state.counters.blockedSince.value
  const minutes = Math.max(0, Math.floor((Date.parse(state.asOf) - Date.parse(since)) / 60_000))
  const [value, unit] = minutes < 120 ? [minutes, 'minute'] : [Math.floor(minutes / 60), 'hour']
  return new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short' }).format(value)
}

function progressLines(text, state, stageName) {
  const { taskProgress: progress, fileRecovery: files, conversation } = state
  return [
    fillText(text.progress, {
      stage: progress.stageId === null ? state.owner.runId : stageName(progress.stageId),
      status: progress.status.replaceAll('-', ' '),
      time: recoveryTime(progress.savedAt)
    }),
    [
      ...(files.commits.length === 0
        ? [text.filesNone]
        : files.commits.map(({ workspaceId, head, changes, at }) =>
            fillText(text.files, {
              commit: head?.slice(0, 12) ?? text.unknown,
              workspace: placeName(workspaceId),
              changes: text[changes] ?? text.changesUnknown,
              time: recoveryTime(at)
            })
          )),
      text.filesNote
    ].join(' '),
    fillText(text.conversation[conversation.state] ?? text.conversation['not-tracked'], {
      id: conversation.sessionId ?? ''
    })
  ]
}

function timingLine(text, item) {
  const { nextWake: wake, since, tries, scope } = item
  return [
    since ? fillText(text.since, { time: recoveryTime(since) }) : '',
    wake.kind === 'scheduled' ? fillText(text.scheduled, { time: recoveryTime(wake.at) }) : '',
    wake.kind === 'overdue' ? fillText(text.overdue, { time: recoveryTime(wake.since) }) : '',
    wake.kind === 'unknown' ? text.wakeUnknown : '',
    tries ? fillText(text.tries, tries) : '',
    scope.held
      ? scope.workspaceIds?.length
        ? fillText(text.held, { workspace: scope.workspaceIds.map(placeName).join(', ') })
        : text.heldElsewhere
      : ''
  ]
    .filter(Boolean)
    .join(' ')
}

function evidenceLines(lang, text, item) {
  const lines = item.evidence.map(({ kind, id, state }) =>
    fillText(text.evidenceState[state] ?? '{name}', {
      name: [text.evidence[kind] ?? kind, id].filter(Boolean).join(' ')
    })
  )
  return item.decisionId
    ? [...lines, fillText(pickWaitLocale(lang).decisionId, { id: item.decisionId })]
    : lines
}

const PRESSED_HERE = ['reconcile', 'retry']
const SAID_ELSEWHERE = [
  'answer-in-needs-you',
  'in-progress',
  'not-offered',
  'owner-computer-only',
  'run-ended'
]

function itemRow({ el, lang, text, isDisabled, onAct }, item) {
  const pressed = item.actions.filter(({ action }) => PRESSED_HERE.includes(action))
  const blocked = pressed.filter(
    ({ available, reason }) => !available && !SAID_ELSEWHERE.includes(reason)
  )
  return el('div', { className: 'run-recovery-item' }, [
    el('div', { text: text.causes[item.cause] ?? item.text }),
    el('div', { text: timingLine(text, item) }),
    ...evidenceLines(lang, text, item).map((line) =>
      el('div', { className: 'run-wait-id', text: line })
    ),
    ...blocked.map(({ reason, text: said }) =>
      el('div', { text: text.reasons[reason] ?? said ?? '' })
    ),
    el(
      'div',
      { className: 'row-actions' },
      pressed
        .filter(({ available }) => available)
        .map(({ action }) =>
          el('button', {
            type: 'button',
            'data-recovery': `${action} ${item.id}`,
            disabled: isDisabled || undefined,
            text: text[action],
            onClick: () => onAct(item, action)
          })
        )
    )
  ])
}

function counterLine(lang, text, state) {
  const { blockedSince, orphanedChildren, unknownEffects, duplicateSignals } = state.counters
  const shown = (counter) =>
    counter.state === 'counted'
      ? String(counter.value)
      : counter.state === 'not-tracked'
        ? text.notTracked
        : text.unknown
  const age =
    blockedSince.state === 'counted' && blockedSince.value
      ? waitedFor(lang, state)
      : blockedSince.state === 'counted'
        ? null
        : shown(blockedSince)
  return [
    age === null ? null : fillText(text.blockedFor, { value: age }),
    fillText(text.unknownEffects, { value: shown(unknownEffects) }),
    fillText(text.duplicates, { value: shown(duplicateSignals) }),
    fillText(text.orphaned, { value: shown(orphanedChildren) })
  ]
    .filter(Boolean)
    .join(' · ')
}

function needsExplaining({ items, omitted, counters }) {
  return items.length > 0 || omitted > 0 || counters.unknownEffects.value > 0
}

/** What a device reads in place of Stop, when only the computer that runs the work may stop it. */
export function stopElsewhereText(lang, recovery) {
  const reason = 'owner-computer-only'
  const blocked = recovery?.items
    .flatMap(({ actions }) => actions)
    .find((action) => action.reason === reason)
  return blocked ? (pickRecoveryLocale(lang).reasons[reason] ?? blocked.text) : null
}

/** Why a run waits and what can be done about it. Nothing at all when it isn't waiting. */
export function renderRunRecovery(view, { recovery, staleSince, notice, isActing }) {
  const { el, lang, stageName } = view
  const text = pickRecoveryLocale(lang)
  const isWaiting = recovery && needsExplaining(recovery)
  if (!isWaiting && !notice && staleSince === null) {
    return []
  }
  const isDisabled = view.isBusy || isActing || staleSince !== null
  return [
    isWaiting ? el('strong', { text: text.title }) : null,
    staleSince === null
      ? null
      : el('p', {
          role: 'status',
          className: 'notice-banner',
          text: fillText(text.stale, {
            time: new Date(staleSince).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit'
            })
          })
        }),
    notice
      ? el('p', { role: 'status', tabindex: '-1', className: 'run-recovery-notice', text: notice })
      : null,
    ...(isWaiting
      ? [
          ...progressLines(text, recovery, stageName).map((line) => el('div', { text: line })),
          ...recovery.items.map((item) => itemRow({ ...view, text, isDisabled }, item)),
          recovery.omitted > 0
            ? el('div', { text: fillText(text.omitted, { count: recovery.omitted }) })
            : null,
          el('div', { className: 'run-wait-id', text: counterLine(lang, text, recovery) })
        ]
      : [])
  ].filter(Boolean)
}

/** What to say about an attempt, in the reader's language where there are words for it. */
export function recoveryOutcomeText(lang, action, outcome) {
  const text = pickRecoveryLocale(lang)
  if (outcome.status === 'applied') {
    return text.applied[action] ?? outcome.text
  }
  return outcome.reason?.startsWith('stale-')
    ? text.changed
    : (text.refused[outcome.reason] ?? outcome.text)
}
