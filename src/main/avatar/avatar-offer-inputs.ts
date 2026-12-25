import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import {
  INBOX_ITEM_TITLE_MAX,
  type InboxItemAnswerOption,
  type InboxItemInput,
  type InboxItemKind
} from '../../shared/avatar/avatar-types'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { AgentType } from '../../shared/agent-status-types'
import { formatAgentTypeLabel } from '../../shared/agent-type-label'
type DecisionFloor = 'scope-change' | 'irreversible'
type Decision = {
  id: string
  floor: DecisionFloor | null
  source: { kind: string; workerSessionId: string | null; requestId: string | null }
  options?: { id: string; label: string; description?: string }[]
  presented?: { options?: { id: string; label: string; description?: string }[] } | null
}
import { clippedForNeedsYou } from '../../shared/needs-you/needs-you-text-clip'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { describeItemOrigin } from '../needs-you/sources/item-origin'

/**
 * One builder per offer site: each turns what its source already knows into the `InboxItemInput`
 * the hold records. They are pure, so the mapping of each site (kind, blocked, floor, hold key and
 * direct notice) reads in one place and is tested as a table.
 */

/** The first line of the words an item shows as its title. */
function titleOf(text: string): string {
  return (text.split('\n').find((line) => line.trim() !== '') ?? text)
    .trim()
    .slice(0, INBOX_ITEM_TITLE_MAX)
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
  decision: Pick<Decision, 'id' | 'floor' | 'source'> &
    Partial<Pick<Decision, 'options' | 'presented'>>
  /** The question as shown to you, with the liaison's rewording if it gave one. */
  question: string
  /** False when nothing in the workstream can move without you. */
  canMove: boolean
}

/** A decision the liaison passed to you. Delivered directly, it is sent at once by `DecisionAsks.sendNow`. */
export function decisionOfferInput(offer: DecisionOffer): InboxItemInput {
  const { workstreamId, decision } = offer
  const options = decision.presented?.options ?? decision.options ?? []
  return {
    kind: 'workstream-decision',
    source: {
      kind: 'workstream-decision',
      id: decision.id,
      workstreamId,
      worktreeId: offer.worktreeId
    },
    originalText: clippedForNeedsYou(offer.question),
    floor: decision.floor,
    blocked: !offer.canMove || decision.source.workerSessionId !== null,
    informational: false,
    holdKey: holdKeyOf({ kind: 'workstream-decision', workstreamId, decisionId: decision.id }),
    directNotice: {
      channel: 'workstream-decision',
      request: { workstreamId, decisionId: decision.id }
    },
    origin: describeItemOrigin({
      worktreeId: offer.worktreeId,
      workstreamId,
      agentLabel: 'liaison'
    }),
    title: titleOf(offer.question),
    ...(options.length === 0
      ? {}
      : { answerOptions: options.map(({ id, label }) => ({ id, label })) })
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
    originalText: clippedForNeedsYou(offer.question),
    floor: offer.floor,
    blocked: true,
    informational: false,
    holdKey: holdKeyOf({ kind: 'workstream-escalation', askId: offer.askId }),
    directNotice: { channel: 'delivery-service', request: offer.notice },
    origin: describeItemOrigin({
      worktreeId: offer.worktreeId,
      workstreamId: offer.workstreamId,
      agentLabel: 'worker'
    }),
    title: titleOf(offer.question)
  }
}

export type MilestoneOffer = {
  workstreamId: string
  worktreeId: string
  text: string
  at: number
}

/** An orchestrator's milestone or done report: an update, so it never notifies. */
export function milestoneOfferInput(offer: MilestoneOffer): InboxItemInput {
  return {
    kind: 'finished',
    source: {
      kind: 'workstream-milestone',
      id: `${offer.workstreamId}:${offer.at}`,
      workstreamId: offer.workstreamId,
      worktreeId: offer.worktreeId
    },
    originalText: clippedForNeedsYou(offer.text),
    floor: null,
    blocked: false,
    informational: true,
    holdKey: `wsmile:${offer.workstreamId}:${offer.at}`,
    directNotice: null,
    origin: describeItemOrigin({
      worktreeId: offer.worktreeId,
      workstreamId: offer.workstreamId,
      agentLabel: 'orchestrator'
    }),
    title: titleOf(offer.text)
  }
}

export type WatcherOfferSubject = {
  watcherId: string
  /** An escalation's id, shared by every ledger entry that folds or resolves it, or a terminal entry's event id. */
  entryId: string
  repoId: string | null
  worktreeId: string | null
}

const WATCHER_AGENT_LABEL = 'Heimdall watcher'

function watcherOrigin(subject: WatcherOfferSubject): InboxItemInput['origin'] {
  return describeItemOrigin({ worktreeId: subject.worktreeId, agentLabel: WATCHER_AGENT_LABEL })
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
  text: { title: string; body: string; context?: string },
  notice: NotificationDispatchRequest
): InboxItemInput {
  return {
    kind: 'heimdall-approval',
    source: watcherSource(subject),
    originalText: clippedForNeedsYou(text.body),
    floor: 'approval',
    blocked: true,
    informational: false,
    holdKey: watcherHoldKey(subject),
    directNotice: { channel: 'native', request: withText(notice, text) },
    origin: watcherOrigin(subject),
    title: titleOf(text.title),
    ...(text.context === undefined ? {} : { context: text.context })
  }
}

/** A watcher reached its terminal state. It waits on nothing and is an update, so it never notifies. */
export function heimdallTerminalOfferInput(
  subject: WatcherOfferSubject,
  outcome: 'finished' | 'failed',
  text: { title: string; body: string }
): InboxItemInput {
  return {
    kind: outcome,
    source: watcherSource(subject),
    originalText: clippedForNeedsYou(text.body),
    floor: null,
    blocked: false,
    informational: true,
    holdKey: watcherHoldKey(subject),
    directNotice: null,
    origin: watcherOrigin(subject),
    title: titleOf(text.title)
  }
}

/**
 * A watcher's owner gave the deviation up to you. The source has never notified, so the direct
 * notice is new; direct delivery stamps its `notificationId` from the item id.
 */
export function heimdallEscalationOfferInput(
  subject: WatcherOfferSubject,
  reason: string,
  {
    takesAnswer = true,
    workerAwaitsReply = false
  }: { takesAnswer?: boolean; workerAwaitsReply?: boolean } = {}
): InboxItemInput {
  const note = workerAwaitsReply
    ? "A worker is waiting for a reply. Answer it in the watcher's worker list. Dismiss only closes this notice."
    : 'The watcher is not waiting for a reply. Dismiss this once you have read it.'
  const text = takesAnswer ? reason : `${reason}\n\n${note}`
  return {
    kind: 'heimdall-escalation',
    source: watcherSource(subject),
    originalText: clippedForNeedsYou(text),
    ...(takesAnswer ? {} : { answerOptions: [WATCHER_DISMISS_OPTION] }),
    floor: null,
    blocked: true,
    informational: false,
    holdKey: watcherHoldKey(subject),
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'avatar',
        title: 'A watcher needs you',
        body: clippedForNeedsYou(text),
        ...(subject.worktreeId ? { worktreeId: subject.worktreeId } : {}),
        isActiveWorktree: false
      }
    },
    origin: watcherOrigin(subject),
    title: titleOf(reason)
  }
}

/** The only answer to an escalation item that sends nothing to the watcher. */
export const WATCHER_DISMISS_OPTION: InboxItemAnswerOption = { id: 'dismiss', label: 'Dismiss' }

export type LoopOfferEvent = 'completed' | 'paused' | 'needs-you' | 'cap-reached'

const RESUME_OR_STOP: InboxItemAnswerOption[] = [
  { id: 'resume', label: 'Resume', recommended: true },
  { id: 'stop', label: 'Stop loop' }
]

const LOOP_EVENT_ITEMS: Record<
  LoopOfferEvent,
  { kind: InboxItemKind; blocked: boolean; answerOptions: InboxItemAnswerOption[] }
> = {
  'needs-you': { kind: 'loop-needs-you', blocked: true, answerOptions: RESUME_OR_STOP },
  paused: { kind: 'loop-paused', blocked: true, answerOptions: RESUME_OR_STOP },
  'cap-reached': {
    kind: 'loop-cap',
    blocked: true,
    answerOptions: [
      { id: 'raise', label: 'Raise the cap and resume', recommended: true },
      { id: 'stop', label: 'Stop loop' }
    ]
  },
  completed: { kind: 'finished', blocked: false, answerOptions: [] }
}

export function loopHoldKey(loopId: string, event: LoopOfferEvent): string {
  return holdKeyOf({ kind: 'loop', loopId, event })
}

/**
 * A loop stopped for you or hit its cap, with the native notice loops use today. A loop that
 * completed is an update: it never notifies, so it has no notice.
 */
export function loopOfferInput(
  loop: { id: string; worktreeId: string; name?: string; waitsForDecision?: boolean },
  event: LoopOfferEvent,
  text: { title: string; body: string },
  notice: NotificationDispatchRequest
): InboxItemInput {
  const { kind, blocked, answerOptions: usualOptions } = LOOP_EVENT_ITEMS[event]
  // only the loop's own view shows its question, so nothing here can resume it
  const answerOptions = usualOptions.filter(({ id }) => !loop.waitsForDecision || id === 'stop')
  return {
    kind,
    source: { kind: 'loop', id: loop.id, worktreeId: loop.worktreeId },
    originalText: clippedForNeedsYou(text.body),
    floor: null,
    blocked,
    informational: !blocked,
    holdKey: loopHoldKey(loop.id, event),
    directNotice: blocked ? { channel: 'native', request: withText(notice, text) } : null,
    origin: describeItemOrigin({ worktreeId: loop.worktreeId, loopLabel: loop.name ?? null }),
    title: titleOf(text.title),
    ...(answerOptions.length === 0 ? {} : { answerOptions })
  }
}

export function askHoldKey(hostId: string, askId: string): string {
  return holdKeyOf({ kind: 'ask', hostId, askId })
}

export function askNotificationIdOf(askId: string): string {
  return `ask-pending-${askId}`
}

function askTitle(spec: AskSpec): string {
  const [first, ...rest] = spec.questions
  if (first === undefined) {
    return 'An agent has a question'
  }
  return titleOf(rest.length === 0 ? first.question : `${first.question} (+${rest.length} more)`)
}

/** The choices a row can answer in place: a single select, or a single yes/no question. */
function askAnswerOptions(spec: AskSpec): InboxItemAnswerOption[] {
  const [question, ...rest] = spec.questions
  if (question === undefined || rest.length > 0) {
    return []
  }
  if (question.type === 'select') {
    return question.options.map((option) => ({
      id: option.value,
      label: option.label,
      ...(option.value === question.default ? { recommended: true } : {})
    }))
  }
  if (question.type === 'confirm') {
    return [
      { id: 'yes', label: 'Yes', ...(question.default === true ? { recommended: true } : {}) },
      { id: 'no', label: 'No', ...(question.default === false ? { recommended: true } : {}) }
    ]
  }
  return []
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
  sessionId?: string
  botItemId?: string
}): InboxItemInput {
  const answerOptions = askAnswerOptions(ask.spec)
  return {
    kind: 'ask',
    source: {
      kind: 'ask',
      id: ask.askId,
      ...(ask.botItemId === undefined ? {} : { botItemId: ask.botItemId }),
      ...(ask.worktreeId ? { worktreeId: ask.worktreeId } : {})
    },
    originalText: clippedForNeedsYou(
      ask.spec.questions.map((question) => question.question).join('\n')
    ),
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
    },
    origin: describeItemOrigin({
      worktreeId: ask.worktreeId,
      paneKey: ask.paneKey,
      sessionId: ask.sessionId
    }),
    title: askTitle(ask.spec),
    ...(answerOptions.length === 0 ? {} : { answerOptions })
  }
}

/** A report for the avatar alone, without a question or notification for the person. */
export function finishedTurnOfferInput(
  turn: { turnId: string; workspaceId: string } & (
    | { sessionId: string; reply?: string; replyInText?: boolean }
    | {
        terminalHandle: string
        paneKey: string
        lastAssistantMessage?: string
        agentType?: AgentType
      }
  )
): InboxItemInput {
  const chat = 'sessionId' in turn
  const id = chat ? turn.sessionId : turn.terminalHandle
  const report = (chat ? turn.reply : turn.lastAssistantMessage)?.trim() ?? ''
  const body = chat
    ? `Chat ${id} finished a turn. Read its report and follow up on any work waiting for it.${turn.replyInText === true && report !== '' ? `\n${report}` : ''}`
    : `Terminal ${id} finished a turn. Read its report and follow up on any work waiting for it.\n${turn.lastAssistantMessage ?? ''}`
  return {
    kind: 'finished',
    source: { kind: chat ? 'agent-session' : 'terminal', id, worktreeId: turn.workspaceId },
    originalText: clippedForNeedsYou(body),
    floor: null,
    blocked: false,
    informational: false,
    holdKey: holdKeyOf({
      kind: 'session',
      sessionId: chat ? id : `terminal-${id}`,
      turnId: turn.turnId
    }),
    directNotice: null,
    origin: describeItemOrigin(
      chat
        ? { worktreeId: turn.workspaceId, sessionId: id }
        : { worktreeId: turn.workspaceId, agentLabel: 'Terminal', paneKey: turn.paneKey }
    ),
    title: reportTitle(chat ? null : formatAgentTypeLabel(turn.agentType), report),
    ...(report === '' ? {} : { context: clippedForNeedsYou(report) })
  }
}

/** Names the agent when known and leads with its report's first line, without markdown markers. */
function reportTitle(agent: string | null, report: string): string {
  const line = titleOf(report)
    .replace(/^(?:#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    .replace(/\*\*|`/g, '')
    .trim()
  if (line === '') {
    return `${agent ?? 'An agent'} has a report ready`
  }
  return agent === null ? titleOf(line) : titleOf(`${agent}: ${line}`)
}

/**
 * A failed turn of a session the avatar started: recorded for the recap, never held. It carries the
 * chat's own error line when one was recorded, so the update says what failed.
 */
export function failedTurnOfferInput(turn: {
  sessionId: string
  turnId: string
  workspaceId: string
  reason?: string
}): InboxItemInput {
  const reason = turn.reason?.trim() ?? ''
  const context =
    reason === ''
      ? "The chat didn't record why. Open it to see whether the agent carried on."
      : reason
  return {
    kind: 'failed',
    source: { kind: 'agent-session', id: turn.sessionId, worktreeId: turn.workspaceId },
    originalText: clippedForNeedsYou(reason === '' ? 'A turn failed.' : `A turn failed: ${reason}`),
    context: clippedForNeedsYou(context),
    floor: null,
    blocked: false,
    informational: true,
    holdKey: holdKeyOf({ kind: 'session', sessionId: turn.sessionId, turnId: turn.turnId }),
    directNotice: null,
    origin: describeItemOrigin({ worktreeId: turn.workspaceId, agentLabel: 'Chat' }),
    title: 'A turn failed'
  }
}

export type AutomationRunSubject = {
  runId: string
  automationId: string
  title: string
  workspaceId: string | null
  failed: boolean
  error: string | null
}

function automationRunFields(
  run: AutomationRunSubject
): Pick<InboxItemInput, 'source' | 'holdKey' | 'origin'> {
  return {
    source: {
      kind: 'automation',
      id: run.automationId,
      ...(run.workspaceId ? { worktreeId: run.workspaceId } : {})
    },
    holdKey: holdKeyOf({ kind: 'automation', runId: run.runId }),
    origin: describeItemOrigin({ worktreeId: run.workspaceId, agentLabel: 'Automation' })
  }
}

function automationRunFailure(run: AutomationRunSubject): string {
  return clippedForNeedsYou(run.error ? `${run.title}: ${run.error}` : run.title)
}

/**
 * An avatar-started automation run ended. A failure waits on you, with a new notice since the
 * source never notified; a finish is recorded for the recap and never held.
 */
export function automationRunOfferInput(run: AutomationRunSubject): InboxItemInput {
  const fields = automationRunFields(run)
  if (!run.failed) {
    return {
      ...fields,
      kind: 'finished',
      originalText: clippedForNeedsYou(`${run.title} finished.`),
      floor: null,
      blocked: false,
      informational: true,
      directNotice: null,
      title: titleOf(`${run.title} finished`)
    }
  }
  const body = automationRunFailure(run)
  return {
    ...fields,
    kind: 'failed',
    originalText: body,
    floor: null,
    blocked: true,
    informational: false,
    directNotice: {
      channel: 'delivery-service',
      request: {
        source: 'avatar',
        title: 'An automation failed',
        body,
        ...(run.workspaceId ? { worktreeId: run.workspaceId } : {}),
        isActiveWorktree: false
      }
    },
    title: titleOf(`${run.title} failed`)
  }
}

/** An automation run that ended on its own, whoever started it: an update, so it never notifies. */
export function automationRunUpdateInput(run: AutomationRunSubject): InboxItemInput {
  const fields = automationRunFields(run)
  const body = run.failed ? automationRunFailure(run) : clippedForNeedsYou(`${run.title} finished.`)
  return {
    ...fields,
    kind: run.failed ? 'failed' : 'finished',
    originalText: body,
    floor: null,
    blocked: false,
    informational: true,
    directNotice: null,
    title: titleOf(`${run.title} ${run.failed ? 'failed' : 'finished'}`)
  }
}
