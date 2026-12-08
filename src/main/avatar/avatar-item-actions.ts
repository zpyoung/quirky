import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import type { InboxItem } from '../../shared/avatar/avatar-types'
import { CHAT_PROMPT_APPROVAL_SOURCE_KIND } from '../../shared/needs-you/needs-you-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import type { AskAnswer } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import { ApprovalScopeSchema } from '../../shared/fork-heimdall/ledger-types'
import {
  structuredAgentSessionPayloadFingerprint,
  createStructuredAgentSessionOperationId
} from '../../shared/structured-agent-session-mutation'

/** Runs one method on a host and returns its result; throws on a failed result. */
export type AvatarItemActionRunner = (
  hostId: string,
  method: string,
  params: unknown
) => Promise<unknown>

export type AvatarItemAnswer = { optionId?: string; text?: string }

/** Why an item's action couldn't be built from what it names or from the answer given. */
export class AvatarItemActionError extends Error {
  constructor(
    readonly reason: string,
    message: string
  ) {
    super(message)
    this.name = 'AvatarItemActionError'
  }
}

/** Kinds whose action may be forwarded to a paired host. Everything else is answered on its source host. */
export const AVATAR_FORWARDED_KINDS = [
  'ask',
  'heimdall-escalation',
  'loop-needs-you',
  'loop-paused',
  'loop-cap'
] as const

export function isForwardedKind(kind: InboxItem['kind']): boolean {
  return AVATAR_FORWARDED_KINDS.some((forwarded) => forwarded === kind)
}

const ASK_SNAPSHOT = z.looseObject({
  asks: z.array(
    z.looseObject({
      askId: z.string(),
      spec: z
        .looseObject({
          questions: z.array(
            z.looseObject({
              id: z.string(),
              type: z.string(),
              options: z.array(z.looseObject({ value: z.string(), label: z.string() })).optional()
            })
          )
        })
        .optional()
    })
  )
})
const ASK_ANSWER_RESULT = z.looseObject({ committed: z.boolean() })
const WATCHER_DETAIL = z.looseObject({
  watcher: z.looseObject({ ownerFence: z.looseObject({}) }),
  ledger: z.looseObject({
    entries: z.array(
      z.looseObject({
        kind: z.string(),
        escalationId: z.string().optional(),
        approvalScope: ApprovalScopeSchema.optional()
      })
    )
  })
})
const LOOP_SNAPSHOT = z.looseObject({
  pauseReason: z.string().optional(),
  config: z.looseObject({
    caps: z.looseObject({
      maxIterations: z.number().optional(),
      maxActiveMinutes: z.number().optional(),
      maxCostUsd: z.number().optional()
    })
  })
})

function fail(reason: string, message: string): never {
  throw new AvatarItemActionError(reason, message)
}

function holdKeyOf(item: InboxItem) {
  return (
    parseHoldKey(item.holdKey) ?? fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  )
}

function positiveNumber(text: string | undefined): number | null {
  if (text === undefined) {
    return null
  }
  const value = Number(text.trim())
  return Number.isFinite(value) && value > 0 ? value : null
}

function confirmValue(answer: AvatarItemAnswer): boolean | null {
  const raw = (answer.optionId ?? answer.text ?? '').trim().toLowerCase()
  if (raw === 'yes' || raw === 'true' || raw === 'confirm') {
    return true
  }
  return raw === 'no' || raw === 'false' ? false : null
}

/** True for approve, allow and the confirm words; false for reject, deny and their opposites; null otherwise. */
export function decisionValue(answer: AvatarItemAnswer): boolean | null {
  const raw = (answer.optionId ?? answer.text ?? '').trim().toLowerCase()
  if (raw === 'approve' || raw === 'allow') {
    return true
  }
  if (raw === 'reject' || raw === 'deny') {
    return false
  }
  return confirmValue(answer)
}

type SnapshotQuestion = NonNullable<
  z.infer<typeof ASK_SNAPSHOT>['asks'][number]['spec']
>['questions'][number]

function askAnswerFor(question: SnapshotQuestion, answer: AvatarItemAnswer): AskAnswer | null {
  const option = question.options?.find((candidate) => candidate.value === answer.optionId)
  switch (question.type) {
    case 'select':
      return option ? { value: option.value, label: option.label, source: 'option' } : null
    case 'multiselect':
      return option ? { values: [option.value], labels: [option.label], source: 'options' } : null
    case 'text':
      return answer.text ? { value: answer.text, source: 'input' } : null
    case 'number': {
      const value = Number(answer.text)
      return answer.text !== undefined && Number.isFinite(value) ? { value, source: 'input' } : null
    }
    case 'date':
      return answer.text && /^\d{4}-\d{2}-\d{2}$/.test(answer.text)
        ? { value: answer.text, source: 'input' }
        : null
    case 'confirm': {
      const value = confirmValue(answer)
      return value === null ? null : { value, source: 'input' }
    }
    default:
      return null
  }
}

async function answerAsk(
  run: AvatarItemActionRunner,
  item: InboxItem,
  askId: string,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const snapshot = ASK_SNAPSHOT.safeParse(await run(item.hostId, 'ask.snapshot', {}))
  const ask = snapshot.success ? snapshot.data.asks.find((row) => row.askId === askId) : undefined
  const questions = ask?.spec?.questions ?? []
  if (ask === undefined) {
    fail('ask-gone', 'That question is no longer waiting.')
  }
  const [question] = questions
  if (question === undefined || questions.length !== 1) {
    fail('ask-needs-its-card', 'Answer a multi-part question on its own card.')
  }
  const built = askAnswerFor(question, answer)
  if (built === null) {
    fail('answer-does-not-fit', `That answer doesn't fit a ${question.type} question.`)
  }
  const result = ASK_ANSWER_RESULT.safeParse(
    await run(item.hostId, 'ask.answer', { askId, answers: { [question.id]: built }, skipped: [] })
  )
  if (!result.success || !result.data.committed) {
    fail('ask-gone', 'That question is no longer waiting.')
  }
  return ['ask.answer']
}

async function watcherDetail(run: AvatarItemActionRunner, item: InboxItem, watcherId: string) {
  const detail = WATCHER_DETAIL.safeParse(
    await run(item.hostId, 'heimdall:detail', localWatcherTarget(watcherId))
  )
  return detail.success
    ? detail.data
    : fail('watcher-unreadable', `Couldn't read watcher ${watcherId}.`)
}

async function answerEscalation(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const key = holdKeyOf(item)
  if (key.kind !== 'heimdall') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  const body = (answer.text ?? answer.optionId ?? '').trim()
  if (body.length === 0) {
    fail('answer-does-not-fit', 'An escalation needs a written answer.')
  }
  const detail = await watcherDetail(run, item, key.watcherId)
  await run(item.hostId, 'heimdall:command', {
    target: localWatcherTarget(key.watcherId),
    expectedOwner: detail.watcher.ownerFence,
    command: { kind: 'answer-escalation', escalationId: key.entryId, body }
  })
  return ['heimdall:command answer-escalation']
}

async function approveWatcher(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const key = holdKeyOf(item)
  if (key.kind !== 'heimdall') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  if (decisionValue({ optionId: answer.optionId ?? 'yes', text: answer.text }) !== true) {
    fail('answer-does-not-fit', 'A watcher approval is answered by approving it.')
  }
  const detail = await watcherDetail(run, item, key.watcherId)
  const scope = detail.ledger.entries.find(
    (entry) => entry.kind === 'escalation' && entry.escalationId === key.entryId
  )?.approvalScope
  if (scope === undefined) {
    fail('approval-gone', 'That approval is no longer waiting.')
  }
  await run(item.hostId, 'heimdall:command', {
    target: localWatcherTarget(key.watcherId),
    expectedOwner: detail.watcher.ownerFence,
    command: { kind: 'approve', scope }
  })
  return ['heimdall:command approve']
}

const CAP_BY_PAUSE_REASON = {
  'cap-iterations': 'maxIterations',
  'cap-time': 'maxActiveMinutes',
  'cap-cost': 'maxCostUsd'
} as const

/**
 * Raises the cap the loop stopped at by the amount given, or by the cap's own size, then resumes.
 * Settling under a rule never raises by more than the cap's configured size; only you do.
 */
async function extendLoop(
  run: AvatarItemActionRunner,
  item: InboxItem,
  loopId: string,
  answer: AvatarItemAnswer,
  mode: 'settle' | 'user'
): Promise<string[]> {
  const loop = LOOP_SNAPSHOT.safeParse(await run(item.hostId, 'loops:get', { loopId }))
  if (!loop.success) {
    fail('loop-unreadable', `Couldn't read loop ${loopId}.`)
  }
  const { caps } = loop.data.config
  const { pauseReason } = loop.data
  const capField =
    pauseReason === 'cap-iterations' || pauseReason === 'cap-time' || pauseReason === 'cap-cost'
      ? CAP_BY_PAUSE_REASON[pauseReason]
      : null
  if (capField === null) {
    fail('cap-unknown', `Loop ${loopId} isn't stopped at a cap.`)
  }
  const capSize = caps[capField]
  const amount = positiveNumber(answer.text)
  if (mode === 'settle') {
    if (capSize === undefined) {
      fail('cap-unknown', `Loop ${loopId} has no configured ${capField} to raise by.`)
    }
    if (amount !== null && amount > capSize) {
      fail('raise-above-cap', `A rule may raise the cap by at most its size, ${capSize}.`)
    }
  }
  // iterations are granted on resume because a granted total overrides the configured cap
  if (capField === 'maxIterations') {
    const addIterations = Math.max(1, Math.round(amount ?? capSize ?? 1))
    await run(item.hostId, 'loops:resume', { loopId, addIterations })
    return ['loops:resume']
  }
  if (capSize === undefined) {
    fail('cap-unknown', `Loop ${loopId} isn't stopped at a cap.`)
  }
  const raisedBy = amount ?? capSize
  const raised = {
    ...caps,
    [capField]:
      capField === 'maxActiveMinutes' ? Math.round(capSize + raisedBy) : capSize + raisedBy
  }
  await run(item.hostId, 'loops:edit', { loopId, patch: { caps: raised } })
  await run(item.hostId, 'loops:resume', { loopId })
  return ['loops:edit', 'loops:resume']
}

async function loopAction(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer,
  mode: 'settle' | 'user'
): Promise<string[]> {
  const key = holdKeyOf(item)
  if (key.kind !== 'loop') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  if (mode === 'user' && answer.optionId === 'stop') {
    await run(item.hostId, 'loops:stop', { loopId: key.loopId, mode: 'after-iteration' })
    return ['loops:stop']
  }
  if (item.kind === 'loop-cap') {
    return extendLoop(run, item, key.loopId, answer, mode)
  }
  await run(item.hostId, 'loops:resume', { loopId: key.loopId })
  return ['loops:resume']
}

/** A watcher approval is approved, or rejected with a reason the watcher reads as the answer to its escalation. */
async function answerWatcherApproval(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer
): Promise<string[]> {
  if (decisionValue(answer) !== false) {
    return approveWatcher(run, item, answer)
  }
  const reason = answer.text?.trim() ?? ''
  if (reason.length === 0) {
    fail('answer-does-not-fit', 'Rejecting an approval needs a reason.')
  }
  return answerEscalation(run, item, { text: reason })
}

/** An approval ask is a confirm question only you may answer; `ask.answer` refuses any caller but you. */
async function answerApproval(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const key = holdKeyOf(item)
  if (key.kind !== 'approval') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  const approved = decisionValue(answer)
  if (approved === null) {
    fail('answer-does-not-fit', 'An approval is answered by approving or rejecting it.')
  }
  return answerAsk(run, item, key.askId, { optionId: approved ? 'yes' : 'no' })
}

const CHAT_PAGE = z.looseObject({
  fence: z.number().int().positive().optional(),
  hasOlder: z.boolean().optional(),
  window: z
    .looseObject({
      nextCursor: z.looseObject({ epoch: z.string(), sequence: z.number().int().nonnegative() })
    })
    .optional(),
  items: z.array(
    z.looseObject({
      itemId: z.string(),
      revision: z.number().int().positive(),
      body: z.looseObject({
        kind: z.string(),
        resolution: z.looseObject({ state: z.string() }).optional()
      })
    })
  )
})
const CHAT_WRITE_RESULT = z.looseObject({
  ok: z.boolean(),
  refusal: z.looseObject({ message: z.string().optional() }).optional()
})
const CHAT_PAGE_LIMIT = 200

type ChatPage = z.infer<typeof CHAT_PAGE>
type ChatRow = ChatPage['items'][number]

/** Walks history backward from the newest page until the named row turns up or history runs out. */
async function findChatPrompt(
  run: AvatarItemActionRunner,
  hostId: string,
  sessionId: string,
  newest: ChatPage,
  itemId: string
): Promise<ChatRow | undefined> {
  let page = newest
  for (;;) {
    const row = page.items.find((candidate) => candidate.itemId === itemId)
    if (row !== undefined || page.hasOlder !== true || page.window === undefined) {
      return row
    }
    const older = CHAT_PAGE.safeParse(
      await run(hostId, 'agentSession.history', {
        sessionId,
        direction: 'before',
        cursor: page.window.nextCursor,
        limit: CHAT_PAGE_LIMIT
      })
    )
    if (!older.success) {
      fail('chat-unreadable', `Couldn't read chat ${sessionId}.`)
    }
    page = older.data
  }
}

/**
 * Sends one fenced mutation to a chat on its host, as the chat's own client would: it reads the
 * session's current fence and the prompt it names from the tail of its history, and signs the
 * fields the way every client does so the host accepts the write.
 */
export async function writeChatSession(
  run: AvatarItemActionRunner,
  hostId: string,
  sessionId: string,
  write: {
    method: string
    fingerprintMethod: string
    fields: Record<string, unknown>
    /** The pending prompt the write answers; its current revision joins the signed fields. */
    prompt?: { itemId: string; kinds: readonly string[] }
  }
): Promise<void> {
  const page = CHAT_PAGE.safeParse(
    await run(hostId, 'agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: CHAT_PAGE_LIMIT
    })
  )
  if (!page.success || page.data.fence === undefined) {
    fail('chat-unreadable', `Couldn't read chat ${sessionId}.`)
  }
  const fence = page.data.fence
  let fields = write.fields
  let fingerprintMethod = write.fingerprintMethod
  if (write.prompt !== undefined) {
    const { itemId, kinds } = write.prompt
    const prompt = await findChatPrompt(run, hostId, sessionId, page.data, itemId)
    if (
      prompt === undefined ||
      !kinds.includes(prompt.body.kind) ||
      prompt.body.resolution?.state !== 'pending'
    ) {
      fail('prompt-gone', 'That prompt is no longer waiting.')
    }
    fields = { ...fields, itemId, expectedRevision: prompt.revision }
    fingerprintMethod = `${fingerprintMethod}:${prompt.body.kind}`
  }
  const result = CHAT_WRITE_RESULT.safeParse(
    await run(hostId, write.method, {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: fingerprintMethod,
          sessionId,
          fields
        })
      },
      ...fields
    })
  )
  if (!result.success || !result.data.ok) {
    fail(
      'chat-refused',
      (result.success ? result.data.refusal?.message : undefined) ?? 'The chat refused the answer.'
    )
  }
}

/** A native chat's approval or question is answered through the chat's own respond methods, by option. */
async function answerChatPrompt(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const key = holdKeyOf(item)
  if (key.kind !== 'chat-prompt') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  const optionId = answer.optionId?.trim() ?? ''
  if (optionId.length === 0) {
    fail('answer-does-not-fit', 'A chat prompt is answered by choosing one of its options.')
  }
  const isApproval = item.source.kind === CHAT_PROMPT_APPROVAL_SOURCE_KIND
  const method = isApproval ? 'agentSession.respondToApproval' : 'agentSession.respondToQuestion'
  await writeChatSession(run, item.hostId, key.sessionId, {
    method,
    fingerprintMethod: 'agentSession.respondTo',
    fields: { optionId },
    prompt: { itemId: key.promptId, kinds: [isApproval ? 'approval' : 'question'] }
  })
  return [method]
}

/**
 * Runs the action an answer to this item means, by kind, and returns what ran. `settle` is the
 * avatar under a confirmed rule and never covers your kinds; `user` is your answer. Throws
 * `AvatarItemActionError` when the item or answer can't be turned into an action.
 */
export async function runItemAction(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer,
  mode: 'settle' | 'user'
): Promise<string[]> {
  switch (item.kind) {
    case 'ask': {
      const key = holdKeyOf(item)
      return key.kind === 'ask'
        ? answerAsk(run, item, key.askId, answer)
        : fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
    }
    case 'heimdall-escalation':
      return answerEscalation(run, item, answer)
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return loopAction(run, item, answer, mode)
    case 'failed':
    case 'finished':
      return []
    case 'workstream-decision': {
      const key = holdKeyOf(item)
      if (mode !== 'user' || key.kind !== 'workstream-decision') {
        return fail('kind-is-yours', 'Only you answer a workstream decision.')
      }
      await run(item.hostId, 'workstream.decisionAnswer', {
        id: key.workstreamId,
        decisionId: key.decisionId,
        ...answer
      })
      return ['workstream.decisionAnswer']
    }
    case 'workstream-escalation': {
      const key = holdKeyOf(item)
      if (mode !== 'user' || key.kind !== 'workstream-escalation') {
        return fail('kind-is-yours', 'Only you answer a workstream escalation.')
      }
      await run(item.hostId, 'workstream.escalationAnswer', { escalationId: key.askId, ...answer })
      return ['workstream.escalationAnswer']
    }
    case 'heimdall-approval':
      return mode === 'user'
        ? answerWatcherApproval(run, item, answer)
        : fail('kind-is-yours', 'Only you approve a watcher.')
    case 'approval':
      return mode === 'user'
        ? answerApproval(run, item, answer)
        : fail('kind-is-yours', 'Only you answer an approval.')
    case 'chat-prompt':
      return mode === 'user'
        ? answerChatPrompt(run, item, answer)
        : fail('kind-is-yours', 'Only you answer a chat prompt.')
    case 'permission':
      return fail('not-answerable', 'A terminal agent asks for its permission in its terminal.')
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
    case 'reopened':
      return []
  }
}
