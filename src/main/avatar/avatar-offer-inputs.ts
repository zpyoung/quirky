import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  type InboxItemInput,
  type InboxItemKind
} from '../../shared/avatar/avatar-types'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type {
  Decision,
  DecisionFloor
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'

/**
 * One builder per offer site: each turns what its source already knows into the `InboxItemInput`
 * the hold records. They are pure, so the mapping of each site (kind, blocked, floor, hold key and
 * direct notice) reads in one place and is tested as a table.
 */

function verbatim(text: string): string {
  return text.length > AVATAR_ORIGINAL_TEXT_MAX ? text.slice(0, AVATAR_ORIGINAL_TEXT_MAX) : text
}

function withText(
  request: NotificationDispatchRequest,
  text: { title: string; body: string }
): NotificationDispatchRequest {
  return { ...request, title: text.title, body: text.body }
}

export type DecisionOffer = {
  workstreamId: string
  worktreeId: string
  decision: Pick<Decision, 'id' | 'floor' | 'source'>
  /** The question as shown to you, with the liaison's rewording if it gave one. */
  question: string
  /** False when nothing in the workstream can move without you. */
  canMove: boolean
}

/** A decision the liaison passed to you. Delivered directly, it is sent at once by `DecisionAsks.sendNow`. */
export function decisionOfferInput(offer: DecisionOffer): InboxItemInput {
  const { workstreamId, decision } = offer
  return {
    kind: 'workstream-decision',
    source: {
      kind: 'workstream-decision',
      id: decision.id,
      workstreamId,
      worktreeId: offer.worktreeId
    },
    originalText: verbatim(offer.question),
    floor: decision.floor,
    blocked: !offer.canMove || decision.source.workerSessionId !== null,
    informational: false,
    holdKey: holdKeyOf({ kind: 'workstream-decision', workstreamId, decisionId: decision.id }),
    directNotice: {
      channel: 'workstream-decision',
      request: { workstreamId, decisionId: decision.id }
    }
  }
}

export type EscalationOffer = {
  askId: string
  workstreamId: string
  worktreeId: string
  question: string
  floor: DecisionFloor | null
  notice: NotificationDispatchRequest
}

/** A worker's escalation, which blocks it until you answer. */
export function escalationOfferInput(offer: EscalationOffer): InboxItemInput {
  return {
    kind: 'workstream-escalation',
    source: {
      kind: 'workstream-escalation',
      id: offer.askId,
      workstreamId: offer.workstreamId,
      worktreeId: offer.worktreeId
    },
    originalText: verbatim(offer.question),
    floor: offer.floor,
    blocked: true,
    informational: false,
    holdKey: holdKeyOf({ kind: 'workstream-escalation', askId: offer.askId }),
    directNotice: { channel: 'delivery-service', request: offer.notice }
  }
}

export type MilestoneOffer = {
  workstreamId: string
  worktreeId: string
  text: string
  at: number
  notice: NotificationDispatchRequest
}

/** An orchestrator's milestone or done report. */
export function milestoneOfferInput(offer: MilestoneOffer): InboxItemInput {
  return {
    kind: 'finished',
    source: {
      kind: 'workstream-milestone',
      id: `${offer.workstreamId}:${offer.at}`,
      workstreamId: offer.workstreamId,
      worktreeId: offer.worktreeId
    },
    originalText: verbatim(offer.text),
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `wsmile:${offer.workstreamId}:${offer.at}`,
    directNotice: { channel: 'delivery-service', request: offer.notice }
  }
}

export type WatcherOfferSubject = {
  watcherId: string
  /** An escalation's id, shared by every ledger entry that folds or resolves it, or a terminal entry's event id. */
  entryId: string
  repoId: string | null
  worktreeId: string | null
}

function watcherSource(subject: WatcherOfferSubject): InboxItemInput['source'] {
  return {
    kind: 'watcher',
    id: subject.watcherId,
    ...(subject.repoId ? { repoId: subject.repoId } : {}),
    ...(subject.worktreeId ? { worktreeId: subject.worktreeId } : {})
  }
}

export function watcherHoldKey(
  subject: Pick<WatcherOfferSubject, 'watcherId' | 'entryId'>
): string {
  return holdKeyOf({ kind: 'heimdall', watcherId: subject.watcherId, entryId: subject.entryId })
}

/** A watcher action waiting on your approval; native notice, the path Heimdall uses today. */
export function heimdallApprovalOfferInput(
  subject: WatcherOfferSubject,
  text: { title: string; body: string },
  notice: NotificationDispatchRequest
): InboxItemInput {
  return {
    kind: 'heimdall-approval',
    source: watcherSource(subject),
    originalText: verbatim(text.body),
    floor: 'approval',
    blocked: true,
    informational: false,
    holdKey: watcherHoldKey(subject),
    directNotice: { channel: 'native', request: withText(notice, text) }
  }
}

/**
 * A watcher reached its terminal state. It waits on nothing, so it isn't blocked; held, it
 * notifies natively at its deadline with the request the remote-mirror path would have sent.
 */
export function heimdallTerminalOfferInput(
  subject: WatcherOfferSubject,
  outcome: 'finished' | 'failed',
  text: { title: string; body: string },
  notice: NotificationDispatchRequest
): InboxItemInput {
  return {
    kind: outcome,
    source: watcherSource(subject),
    originalText: verbatim(text.body),
    floor: null,
    blocked: false,
    informational: false,
    holdKey: watcherHoldKey(subject),
    directNotice: { channel: 'native', request: withText(notice, text) }
  }
}

/**
 * A watcher's owner gave the deviation up to you. The source has never notified, so the direct
 * notice is new; direct delivery stamps its `notificationId` from the item id.
 */
export function heimdallEscalationOfferInput(
  subject: WatcherOfferSubject,
  reason: string
): InboxItemInput {
  return {
    kind: 'heimdall-escalation',
    source: watcherSource(subject),
    originalText: verbatim(reason),
    floor: null,
    blocked: true,
    informational: false,
    holdKey: watcherHoldKey(subject),
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'avatar',
        title: 'A watcher needs you',
        body: verbatim(reason),
        ...(subject.worktreeId ? { worktreeId: subject.worktreeId } : {}),
        isActiveWorktree: false
      }
    }
  }
}

export type LoopOfferEvent = 'completed' | 'paused' | 'needs-you' | 'cap-reached'

const LOOP_EVENT_ITEMS: Record<LoopOfferEvent, { kind: InboxItemKind; blocked: boolean }> = {
  'needs-you': { kind: 'loop-needs-you', blocked: true },
  paused: { kind: 'loop-paused', blocked: true },
  'cap-reached': { kind: 'loop-cap', blocked: true },
  completed: { kind: 'finished', blocked: false }
}

export function loopHoldKey(loopId: string, event: LoopOfferEvent): string {
  return holdKeyOf({ kind: 'loop', loopId, event })
}

/** A loop stopped for you, hit its cap, or completed; native notice, the path loops use today. */
export function loopOfferInput(
  loop: { id: string; worktreeId: string },
  event: LoopOfferEvent,
  text: { title: string; body: string },
  notice: NotificationDispatchRequest
): InboxItemInput {
  const { kind, blocked } = LOOP_EVENT_ITEMS[event]
  return {
    kind,
    source: { kind: 'loop', id: loop.id, worktreeId: loop.worktreeId },
    originalText: verbatim(text.body),
    floor: null,
    blocked,
    informational: false,
    holdKey: loopHoldKey(loop.id, event),
    directNotice: { channel: 'native', request: withText(notice, text) }
  }
}

export function askHoldKey(hostId: string, askId: string): string {
  return holdKeyOf({ kind: 'ask', hostId, askId })
}

export function askNotificationIdOf(askId: string): string {
  return `ask-pending-${askId}`
}

/**
 * An agent's `quirky ask`. Delivered directly it is dispatched from main, because the renderer's
 * one-shot escalation timer has already been skipped while the item was held.
 */
export function askOfferInput(ask: {
  hostId: string
  askId: string
  spec: AskSpec
  worktreeId: string | null
  paneKey: string | null
}): InboxItemInput {
  return {
    kind: 'ask',
    source: {
      kind: 'ask',
      id: ask.askId,
      ...(ask.worktreeId ? { worktreeId: ask.worktreeId } : {})
    },
    originalText: verbatim(ask.spec.questions.map((question) => question.question).join('\n')),
    floor: null,
    blocked: true,
    informational: false,
    holdKey: askHoldKey(ask.hostId, ask.askId),
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'pending-ask',
        notificationId: askNotificationIdOf(ask.askId),
        title: 'Pending question',
        body: 'Waiting for your answer.',
        ...(ask.worktreeId ? { worktreeId: ask.worktreeId } : {}),
        ...(ask.paneKey ? { paneKey: ask.paneKey } : {}),
        isActiveWorktree: false
      }
    }
  }
}

/** A failed turn of a session the avatar started: recorded for the recap, never held. */
export function failedTurnOfferInput(turn: {
  sessionId: string
  turnId: string
  workspaceId: string
}): InboxItemInput {
  return {
    kind: 'failed',
    source: { kind: 'agent-session', id: turn.sessionId, worktreeId: turn.workspaceId },
    originalText: 'A turn failed.',
    floor: null,
    blocked: false,
    informational: true,
    holdKey: holdKeyOf({ kind: 'session', sessionId: turn.sessionId, turnId: turn.turnId }),
    directNotice: null
  }
}

/**
 * An avatar-started automation run ended. A failure waits on you, with a new notice since the
 * source never notified; a finish is recorded for the recap and never held.
 */
export function automationRunOfferInput(run: {
  runId: string
  automationId: string
  title: string
  workspaceId: string | null
  failed: boolean
  error: string | null
}): InboxItemInput {
  const source = {
    kind: 'automation',
    id: run.automationId,
    ...(run.workspaceId ? { worktreeId: run.workspaceId } : {})
  }
  const holdKey = holdKeyOf({ kind: 'automation', runId: run.runId })
  if (!run.failed) {
    return {
      kind: 'finished',
      source,
      originalText: verbatim(`${run.title} finished.`),
      floor: null,
      blocked: false,
      informational: true,
      holdKey,
      directNotice: null
    }
  }
  const body = verbatim(run.error ? `${run.title}: ${run.error}` : run.title)
  return {
    kind: 'failed',
    source,
    originalText: body,
    floor: null,
    blocked: true,
    informational: false,
    holdKey,
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'avatar',
        title: 'An automation failed',
        body,
        ...(run.workspaceId ? { worktreeId: run.workspaceId } : {}),
        isActiveWorktree: false
      }
    }
  }
}
