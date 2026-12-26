export const RECOVERY_STATE_VERSION = 1
export const RECOVERY_LIMITS = {
  items: 20,
  evidence: 8,
  commits: 8,
  idChars: 200,
  textChars: 300,
  bytes: 32 * 1024
}
export const RECOVERY_ACTIONS = ['inspect', 'reconcile', 'cancel', 'retry']

const CAUSE_TEXT = {
  launch_pending: 'This stage is waiting for its agent to start.',
  launch_unconfirmed:
    "Quirky asked for this stage's agent and never heard whether it started. One may be at work.",
  launch_refused: "This stage's agent did not start. Quirky asks again.",
  launch_unreadable:
    "Quirky can't read what it asked for when it started this stage's agent. One may be at work.",
  launch_copies_unconfirmed:
    "Quirky never heard whether an agent started, and can't ask again until Project Resources confirms that the exact copies it would get are still allowed. One may be at work. Check that Project Resources is on for this project.",
  start_not_confirmed:
    "Quirky could not confirm that this stage's agent started. Answer in Needs You.",
  question_sending: "Quirky has no confirmation that this stage's question reached its workstream.",
  question_answered: "This stage's question was answered. The run hasn't taken the answer in yet.",
  question_with_liaison:
    "The liaison has this stage's question. It goes to you if there is no answer in time.",
  question_open: 'This stage is waiting for an answer. Answer in Needs You.',
  question_not_allowed:
    'This stage is waiting for an answer. You need to allow Workstreams to ask you.',
  question_in_workstreams: 'This stage is waiting for an answer. Answer in Workstreams.',
  question_unsent:
    "This stage is waiting for an answer. Its question couldn't reach Needs You. Quirky will try again.",
  question_unreadable:
    "This stage is waiting for an answer, and Quirky can't read who has the question.",
  check_running: "This stage's check is running.",
  check_interrupted: "This stage's check stopped before it saved a result.",
  check_unreported:
    "A person ran this stage's check again and it did not pass. The stage's agent has not been told.",
  recheck_running: "Quirky is running an earlier stage's check again on this work.",
  rechecks_exhausted:
    "This work needs an earlier stage's check again, and that check has been repeated as often as this pipeline allows. Answer in Needs You.",
  earlier_check_failed:
    "An earlier stage's check no longer passes on this work. Answer in Needs You.",
  earlier_check_unconfirmed:
    "Quirky can't confirm that an earlier stage's check still counts for this work. Answer in Needs You.",
  earlier_check_unreported:
    "A person ran this stage's check again, and an earlier stage's check doesn't hold for this work. The stage's agent has not been told.",
  earlier_launch_unconfirmed:
    "Quirky never heard whether an earlier stage's agent started, and asks again before it starts this stage's agent. One may be at work.",
  earlier_start_not_confirmed:
    "Quirky could not confirm that an earlier stage's agent started. One may be at work. Answer in Needs You.",
  workspace_release_pending: 'This run ended, but its workspace is still held.',
  child_not_started: 'A required child task has not started.',
  child_running: 'A required child task is still running.',
  child_waiting: 'A required child task is waiting for a person.',
  child_idle: 'A required child task is idle and has not reported a result.',
  child_unverifiable: "Quirky can't tell whether a child task is still running.",
  child_outcome_unknown: 'A child task ended, and its result is unknown.',
  child_delegated_work: 'A child task is waiting for work it started.',
  child_not_stopped: 'A child task was asked to stop, and Quirky has no proof that it did.'
}

const REASON_TEXT = {
  'answer-in-needs-you': 'Answer in Needs You.',
  'in-progress': 'Quirky is still working on this.',
  'needs-proof':
    'A second agent could start. Quirky needs proof that the first one is not at work.',
  'nothing-to-check': 'There is nothing Quirky can check again.',
  'not-offered': "This isn't available for this work.",
  'run-ended': 'This run has ended.',
  'owner-computer-only': 'Stop this run from the computer it runs on.',
  'person-only': 'Only a person can try this again. Open the run in Pipelines.',
  'read-only': 'This run can only be read from here.',
  'use-runs-stop': 'Use runs_stop to stop this run.',
  'use-loop-resume': 'Use quirky loop resume with this revision, or open the loop.',
  'use-loop-stop': 'Use quirky loop stop with this revision, or open the loop.',
  'answer-loop-decision': 'Answer the pending decision first.',
  'answer-loop-race': 'Answer the race first.',
  'answer-loop-usage': 'Say what to count for the unmeasured usage first.',
  'raise-loop-limit': 'The loop reached a limit. Raise that limit first.'
}

const DONE_ELSEWHERE = ['use-runs-stop', 'use-loop-resume', 'use-loop-stop']

const CHANGED = 'This has already changed. Showing the current state.'
const REFUSAL_TEXT = {
  'wrong-scope': "This work isn't in this project.",
  'stale-occurrence': CHANGED,
  'stale-revision': CHANGED,
  'not-permitted': "You can't do this from here.",
  'unsupported-capability': "This isn't available for this work.",
  'owner-unreachable': 'Quirky could not reach the workstream, so nothing was sent.',
  'in-progress': 'Quirky is already working on this run.',
  'recently-tried': 'This was tried a moment ago. Wait 30 seconds, then try again.',
  'lease-lost': 'This run no longer holds its workstream, so nothing was sent.'
}

export const RECOVERY_REFUSALS = Object.keys(REFUSAL_TEXT)

export function recoveryRefusalText(reason) {
  return REFUSAL_TEXT[reason]
}

const REFUSED_FOR_CALLER = ['owner-computer-only', 'person-only', 'read-only']

function boundText(value) {
  return value.length > RECOVERY_LIMITS.textChars
    ? `${value.slice(0, RECOVERY_LIMITS.textChars - 1)}…`
    : value
}

// a workspace ID ends in its folder, and its start lets a host path in it be found and hidden.
function boundId(value) {
  const kept = RECOVERY_LIMITS.idChars / 2
  return value !== null && value.length > RECOVERY_LIMITS.idChars
    ? `${value.slice(0, kept - 1)}…${value.slice(-kept)}`
    : value
}

function describeAction(action, reason) {
  if (action === 'inspect' || reason === null) {
    return { action, available: true }
  }
  return { action, available: DONE_ELSEWHERE.includes(reason), reason, text: REASON_TEXT[reason] }
}

function describeItem({ blocked, text, ...item }) {
  return {
    ...item,
    id: boundId(item.id),
    subject: { ...item.subject, id: boundId(item.subject.id) },
    scope: { ...item.scope, workspaceIds: item.scope.workspaceIds?.map(boundId) ?? null },
    evidence: item.evidence
      .slice(0, RECOVERY_LIMITS.evidence)
      .map((entry) => ({ ...entry, id: boundId(entry.id) })),
    decisionId: boundId(item.decisionId),
    actions: RECOVERY_ACTIONS.map((action) => describeAction(action, blocked[action] ?? null)),
    text: boundText(CAUSE_TEXT[item.cause] ?? text ?? 'This work is waiting.')
  }
}

export function describeRecoveryState(draft) {
  const items = draft.items.slice(0, RECOVERY_LIMITS.items).map(describeItem)
  const { fileRecovery } = draft
  const described = (kept) => ({
    version: RECOVERY_STATE_VERSION,
    ...draft,
    fileRecovery: {
      ...fileRecovery,
      commits: fileRecovery.commits
        .slice(0, RECOVERY_LIMITS.commits)
        .map((commit) => ({ ...commit, workspaceId: boundId(commit.workspaceId) }))
    },
    items: kept,
    omitted: (draft.omitted ?? 0) + draft.items.length - kept.length
  })
  let state = described(items)
  while (
    state.items.length > 0 &&
    new TextEncoder().encode(JSON.stringify(state)).length > RECOVERY_LIMITS.bytes
  ) {
    state = described(state.items.slice(0, -1))
  }
  return state
}

export function judgeRecoveryAction(state, { itemId, version, action }) {
  const refuse = (reason) => ({ ok: false, reason })
  const item = state.items.find(({ id }) => id === itemId)
  if (!item) {
    return refuse('stale-occurrence')
  }
  if (item.version !== version) {
    return refuse('stale-revision')
  }
  const offered = item.actions.find((candidate) => candidate.action === action)
  if (!offered?.available) {
    return refuse(
      offered?.reason === 'in-progress'
        ? 'in-progress'
        : REFUSED_FOR_CALLER.includes(offered?.reason)
          ? 'not-permitted'
          : 'unsupported-capability'
    )
  }
  return { ok: true, item }
}

const UNPROVEN = ['unverifiable', 'outcome-unknown', 'not-stopped']

function isoTime(at) {
  return typeof at === 'number' ? new Date(at).toISOString() : null
}

function childItem(view, { childId, attempt, reason }) {
  const child = view.children.find(({ id }) => id === childId)
  // an older attempt that never stopped can block a newer one, whose times are not its own.
  const current = child?.attempt === attempt ? child : null
  const isUnproven = UNPROVEN.includes(reason)
  const since =
    reason === 'not-stopped'
      ? current?.cancelRequestedAt
      : (current?.endedAt ?? current?.observedAt)
  const sessionId = current?.sessionId ?? null
  return {
    id: `child:${childId}:${attempt}:${reason}`,
    version: JSON.stringify([view.generation, attempt, reason, since ?? null, sessionId]),
    cause: `child_${reason.replaceAll('-', '_')}`,
    subject: { kind: 'child-task', id: childId },
    attempt,
    since: isoTime(since),
    uncertainty: isUnproven ? 'outcome-unknown' : 'none',
    nextWake: { kind: 'unknown' },
    scope: {
      workspaceIds: child?.workspaceId ? [child.workspaceId] : [],
      held: view.heldWorkspaces.some((held) => held.childId === childId)
    },
    retryPolicy: isUnproven ? 'after-proof' : 'never',
    tries: null,
    evidence: [
      {
        kind: 'session',
        id: sessionId,
        state: sessionId === null ? 'missing' : isUnproven ? 'inaccessible' : 'available'
      }
    ],
    decisionId: null,
    blocked: {
      reconcile: 'not-offered',
      cancel: 'not-offered',
      retry: isUnproven ? 'needs-proof' : 'not-offered'
    }
  }
}

export function recoveryItemsFromChildren(view) {
  if (!view) {
    const unknown = { state: 'unknown' }
    return { items: [], requiredChildren: unknown, orphanedChildren: unknown }
  }
  const blockers = [...view.completion.blockers]
  for (const stop of view.pendingStops) {
    if (
      !blockers.some(
        ({ childId, attempt, reason }) =>
          childId === stop.childId && attempt === stop.attempt && reason === stop.reason
      )
    ) {
      blockers.push(stop)
    }
  }
  const required = view.children.filter(({ role }) => role === 'required')
  const isOpen = ({ id }) => blockers.some(({ childId }) => childId === id)
  const unproven = blockers.filter(({ reason }) => UNPROVEN.includes(reason))
  return {
    items: blockers.map((blocker) => childItem(view, blocker)),
    requiredChildren: {
      state: 'tracked',
      open: required.filter(isOpen).length,
      total: required.length
    },
    orphanedChildren: {
      state: 'counted',
      value: new Set(unproven.map(({ childId }) => childId)).size
    }
  }
}
