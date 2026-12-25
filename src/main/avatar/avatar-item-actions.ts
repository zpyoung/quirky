import { z } from 'zod'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import type { InboxItem } from '../../shared/avatar/avatar-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import type { AskAnswer } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import { validateAskAnswerSubmission } from '../../shared/fork-ask-question-tool/ask-answer-validation'
import { buildResultSummary } from '../../shared/fork-ask-question-tool/ask-answer-value-parsing'
import { validateAskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { ApprovalScopeSchema } from '../../shared/fork-heimdall/ledger-types'
import { answerWaitingEscalation } from './avatar-escalation-answer'
import { assertMayResumeLoop } from './avatar-loop-resume-check'
import { WATCHER_DISMISS_OPTION } from './avatar-offer-inputs'
import {
  AvatarItemActionError,
  type AvatarItemActionRunner,
  type AvatarItemAnswer
} from './avatar-item-action-errors'

export { AvatarItemActionError, type AvatarItemActionRunner, type AvatarItemAnswer }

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
              required: z.boolean().optional(),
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
/** Cap pauses that a higher cap doesn't end. */
const NOT_FIXED_BY_RAISING = new Set(['usage-unavailable', 'deadline-passed'])
const LOOP_SNAPSHOT = z.looseObject({
  pauseReason: z.string().optional(),
  pauseDetail: z.string().optional(),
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

function askAnswerFor(
  question: SnapshotQuestion,
  answer: AvatarItemAnswer,
  yourWords: boolean
): AskAnswer | null {
  const option = question.options?.find((candidate) => candidate.value === answer.optionId)
  const ownWords = yourWords && answer.optionId === undefined ? answer.text?.trim() : undefined
  switch (question.type) {
    case 'select':
      if (option) {
        return { value: option.value, label: option.label, source: 'option' }
      }
      return ownWords ? { value: ownWords, source: 'other' } : null
    case 'multiselect':
      if (option) {
        return { values: [option.value], labels: [option.label], source: 'options' }
      }
      return ownWords ? { values: [], labels: [], other: ownWords, source: 'options' } : null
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

/** Describes every submitted pick or skip from the source host, falling back to the full submission. */
export async function askAnswerDetails(
  run: AvatarItemActionRunner,
  item: InboxItem | null,
  answer: AvatarItemAnswer
): Promise<string[]> {
  const fallback = [JSON.stringify(answer, null, 2)]
  const key = item === null ? null : parseHoldKey(item.holdKey)
  if (item === null || key?.kind !== 'ask' || answer.answers === undefined) {
    return fallback
  }
  try {
    const snapshot = ASK_SNAPSHOT.safeParse(await run(item.hostId, 'ask.snapshot', {}))
    const ask = snapshot.success
      ? snapshot.data.asks.find((row) => row.askId === key.askId)
      : undefined
    const spec = validateAskSpec(ask?.spec)
    if (!spec.ok) {
      return fallback
    }
    const submission = validateAskAnswerSubmission(spec.spec, answer.answers, answer.skipped ?? [])
    if (!submission.ok) {
      return fallback
    }
    return spec.spec.questions.map((question) => {
      if (submission.skipped.includes(question.id)) {
        return `${question.question}: skipped`
      }
      const line = buildResultSummary(
        { questions: [{ ...question, header: undefined }] },
        submission.answers
      )
      const pick = submission.answers[question.id]
      return 'note' in pick && pick.note ? `${line} (note: ${pick.note})` : line
    })
  } catch {
    return fallback
  }
}

async function answerAsk(
  run: AvatarItemActionRunner,
  item: InboxItem,
  askId: string,
  answer: AvatarItemAnswer,
  yourWords = false
): Promise<string[]> {
  const snapshot = ASK_SNAPSHOT.safeParse(await run(item.hostId, 'ask.snapshot', {}))
  const ask = snapshot.success ? snapshot.data.asks.find((row) => row.askId === askId) : undefined
  const questions = ask?.spec?.questions ?? []
  if (ask === undefined) {
    fail('ask-gone', 'That question is no longer waiting.')
  }
  let answers = answer.answers
  let skipped = answer.skipped ?? []
  if (answers === undefined) {
    const [question, ...notes] = questions
    if (
      question === undefined ||
      notes.some((note) => note.type !== 'text' || note.required === true)
    ) {
      fail(
        'ask-needs-its-card',
        'For a multi-part CLI ask, supply answers keyed by question id and optional skipped ids.'
      )
    }
    const built = askAnswerFor(question, answer, yourWords)
    if (built === null) {
      fail('answer-does-not-fit', `That answer doesn't fit a ${question.type} question.`)
    }
    answers = { [question.id]: built }
    skipped = notes.map((note) => note.id)
  }
  const result = ASK_ANSWER_RESULT.safeParse(
    await run(item.hostId, 'ask.answer', { askId, answers, skipped })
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

function offersDismiss(item: Pick<InboxItem, 'kind' | 'answerOptions'>): boolean {
  return (
    item.kind === 'heimdall-escalation' &&
    item.answerOptions?.some((option) => option.id === WATCHER_DISMISS_OPTION.id) === true
  )
}

/** Closes a watcher escalation as read; nothing reaches the watcher. */
export function isWatcherDismissal(
  item: Pick<InboxItem, 'kind' | 'answerOptions'>,
  answer: AvatarItemAnswer
): boolean {
  const text = answer.text?.trim().toLowerCase()
  // the desktop avatar pane has only a text box for this kind
  const chosen =
    answer.optionId === undefined
      ? text === WATCHER_DISMISS_OPTION.label.toLowerCase()
      : answer.optionId === WATCHER_DISMISS_OPTION.id && !text
  return offersDismiss(item) && chosen
}

async function answerEscalation(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer,
  yourWords = true
): Promise<string[]> {
  if (offersDismiss(item)) {
    if (!yourWords) {
      fail('kind-is-yours', 'Only you dismiss a watcher escalation.')
    }
    if (!isWatcherDismissal(item, answer)) {
      fail(
        'answer-does-not-fit',
        `This item sends no reply. Choose ${WATCHER_DISMISS_OPTION.label} to close this notice.`
      )
    }
    return []
  }
  const key = holdKeyOf(item)
  if (key.kind !== 'heimdall') {
    fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
  }
  const body = (answer.text ?? answer.optionId ?? '').trim()
  if (body.length === 0) {
    fail('answer-does-not-fit', 'An escalation needs a written answer.')
  }
  // a rejected approval reuses this command but names no owner escalation
  if (item.kind === 'heimdall-escalation') {
    const guarded = await answerWaitingEscalation(
      (method, params) => run(item.hostId, method, params),
      {
        watcherId: key.watcherId,
        escalationId: key.entryId,
        body,
        operationId: `avatar:${item.id}`,
        shownAtMs: item.createdAt
      }
    )
    if (guarded.status === 'not-waiting') {
      fail('escalation-gone', guarded.detail)
    }
    if (guarded.status === 'sent') {
      if (guarded.outcome.status !== 'applied') {
        fail('escalation-gone', guarded.outcome.detail)
      }
      return ['heimdall:answerBlockedOperation']
    }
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
  if (NOT_FIXED_BY_RAISING.has(loop.data.pauseDetail ?? '')) {
    fail('cap-not-reached', `Raising a cap won't continue loop ${loopId}. Check it in the app.`)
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
  await assertMayResumeLoop(run, item.hostId, key.loopId, mode)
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

/**
 * Runs the action an answer to this item means, by kind, and returns what ran. `settle` is the
 * avatar under a confirmed rule and never covers your kinds; `user` is your answer. Throws
 * `AvatarItemActionError` when the item or answer can't be turned into an action. Free text on a
 * choice question goes through only as `yourWords`: an answer you typed or approved, never a rule's.
 */
export async function runItemAction(
  run: AvatarItemActionRunner,
  item: InboxItem,
  answer: AvatarItemAnswer,
  mode: 'settle' | 'user',
  yourWords = mode === 'user'
): Promise<string[]> {
  if (answer.answers !== undefined && item.kind !== 'ask') {
    return fail('answer-does-not-fit', 'Per-question answers are only for CLI ask cards.')
  }
  // it borrows the approval and reopened kinds, so the kind alone would let another path end it
  if (parseHoldKey(item.holdKey)?.kind === 'plugin-approval') {
    return fail('kind-is-yours', 'A plugin approval is answered in Needs you.')
  }
  switch (item.kind) {
    case 'ask': {
      const key = holdKeyOf(item)
      return key.kind === 'ask'
        ? answerAsk(run, item, key.askId, answer, yourWords)
        : fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
    }
    case 'heimdall-escalation':
      return answerEscalation(run, item, answer, yourWords)
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return loopAction(run, item, answer, mode)
    case 'failed':
    case 'finished':
      return []
    case 'workstream-decision':
    case 'workstream-escalation':
      return fail(
        'kind-is-yours',
        'Native workstreams have moved to the Workstreams plugin; answer this item there.'
      )
    case 'heimdall-approval':
      return mode === 'user'
        ? answerWatcherApproval(run, item, answer)
        : fail('kind-is-yours', 'Only you approve a watcher.')
    case 'approval':
      return mode === 'user'
        ? answerApproval(run, item, answer)
        : fail('kind-is-yours', 'Only you answer an approval.')
    case 'chat-prompt':
      return fail('kind-is-yours', 'Chat prompts are answered by Needs you.')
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
