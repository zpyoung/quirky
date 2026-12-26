// What the journal of a stalled chat holds for a fresh start: the person's own words that its agent
// was given, the files it changed, and what the host itself saw. What the agent wrote never leaves
// here; it is only counted.

import { isAbsolute } from 'node:path'
import { FRESH_START_FIRST_MESSAGE, type FreshStartLeft } from '../../../shared/fresh-start'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../../shared/agent-session-journal-types'
import { isAgentSessionContextClear } from '../../../shared/agent-session-context-clear'
import { isRestartContinuationText } from '../../../shared/agent-session-restart-continuation'
import { readTurnChangesReview } from '../../../shared/turn-changes-review'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { userRequests, type RequestTurns } from '../check-plan/user-requests'
import { delegatedAttempts, isSpecialistAnswer } from './delegated-attempts'
import type { ApprovedWords, FreshStartApproval, StoredFreshStart } from './fresh-start-records'

const CHANGED_FILES_MAX = 30
/** The request is one message, so it alone may take this much. */
const REQUEST_CHARS_MAX = 48_000
/** `each` bounds one message, `total` all of them. */
const EARLIER = { count: 20, each: 8_000, total: 24_000 }
const STEERING = { count: 200, each: 16_000, total: 32_000 }

type FreshStartJournal = Pick<
  AgentSessionJournal,
  'visitItemsWithLinkage' | 'itemBody' | 'submissions'
>

export type FreshStartMaterial = Pick<
  FreshStartApproval,
  'words' | 'olderMessages' | 'facts' | 'attempts' | 'claimed' | 'specialists'
> & {
  requestId: string
  /** Paths of what the person attached. */
  attached: string[]
  changed: string[]
  /** What the tasks it handed out cost; null when nobody knows. */
  delegatedMicros: number | null
  left: FreshStartLeft[]
}

type Said = { itemId: string; words: ApprovedWords; attached: string[] }

function wordsOf({ blocks }: AgentJournalMessageItem): { text: string; attached: string[] } {
  const attached = blocks.flatMap((block) =>
    block.type === 'image-ref' && block.path ? [block.path] : []
  )
  const unreachable = blocks.some((block) => block.type === 'image-ref' && !block.path)
  const text = blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return {
    text: unreachable ? `${text}\n[An attached image isn’t passed on]`.trim() : text,
    attached
  }
}

/** Cuts the middle out, since a message can say what it wants before or after what it quotes. */
function cut(words: ApprovedWords, limit: number): ApprovedWords {
  const { text } = words
  if (text.length <= limit) {
    return words
  }
  const mark = (count: number): string =>
    `\n[Quirky cut ${count} characters here. They are only in the earlier chat.]\n`
  const kept = limit - mark(text.length).length
  const start = text.slice(0, Math.ceil(kept / 2)).replace(/[\uD800-\uDBFF]$/, '')
  const end = text.slice(text.length - Math.floor(kept / 2)).replace(/^[\uDC00-\uDFFF]/, '')
  const gone = text.length - start.length - end.length
  return { ...words, text: `${start}${mark(gone)}${end}`, cut: (words.cut ?? 0) + gone }
}

/** The newest that fit, oldest first, and how many didn't. */
function newestWithin(
  said: readonly ApprovedWords[],
  { count, each, total }: typeof EARLIER
): { kept: ApprovedWords[]; leftOut: number } {
  const newest: ApprovedWords[] = []
  let chars = 0
  for (const words of said.toReversed().map((one) => cut(one, each))) {
    chars += words.text.length
    if (chars > total || newest.length >= count) {
      break
    }
    newest.unshift(words)
  }
  return { kept: newest, leftOut: said.length - newest.length }
}

/** Bounds what the person said by what it is. Of the earlier messages, the first also stays: it says
 *  what the chat is about. */
function bounded(words: readonly ApprovedWords[]): { kept: ApprovedWords[]; leftOut: number } {
  const [first, ...rest] = words
    .filter(({ kind }) => kind === 'message')
    .map((one) => cut(one, EARLIER.each))
  const earlier = newestWithin(rest, {
    count: EARLIER.count - 1,
    each: EARLIER.each,
    total: EARLIER.total - (first?.text.length ?? 0)
  })
  const steering = newestWithin(
    words.filter(({ kind }) => kind === 'steering'),
    STEERING
  )
  return {
    kept: [
      ...(first ? [first] : []),
      ...earlier.kept,
      ...words.filter(({ kind }) => kind === 'request').map((one) => cut(one, REQUEST_CHARS_MAX)),
      ...steering.kept
    ],
    leftOut: earlier.leftOut + steering.leftOut
  }
}

function howItEnded({ turns }: RequestTurns): string {
  const last = turns.at(-1)?.turn
  if (last?.state === 'running') {
    return 'was still working when it was replaced'
  }
  if (last?.state !== 'completed') {
    return 'was cut off before it finished'
  }
  return last.outcome === 'failure' ? 'ended with an error' : 'ended its last turn by itself'
}

const counted = (count: number, one: string, more: string): string =>
  `${count} ${count === 1 ? one : more}`

/** Null when the start or end of a turn was not recorded. */
function timeWorked({ turns }: RequestTurns, now: number): string | null {
  let worked = 0
  for (const { turn } of turns) {
    const end = turn.completedAt ?? (turn.state === 'running' ? now : undefined)
    if (turn.startedAt === undefined || end === undefined) {
      return null
    }
    worked += Math.max(0, end - turn.startedAt)
  }
  return worked < 60_000
    ? 'less than a minute'
    : `about ${counted(Math.round(worked / 60_000), 'minute', 'minutes')}`
}

function changedPaths(body: AgentJournalItemBody): string[] {
  return body.kind === 'turn-changes'
    ? [
        ...body.files.map(({ path }) => path),
        ...(readTurnChangesReview(body.review)?.undo?.files ?? []).map(({ path }) => path)
      ]
    : []
}

/** Null when nothing the person asked reached the agent. `begun` is the start this chat itself came
 *  from, whose words it goes on with. */
export function freshStartMaterial(
  journal: FreshStartJournal,
  {
    operationIds,
    begun,
    now
  }: { operationIds: readonly string[]; begun: StoredFreshStart | null; now: number }
): FreshStartMaterial | null {
  const corrections = new Set(operationIds.map(agentJournalSubmissionKey))
  const requests = userRequests(journal, operationIds)
  const opened = new Set(requests.map(({ id }) => id))
  const submissions = new Map(
    journal.submissions().map((entry) => [agentJournalSubmissionKey(entry.clientMessageId), entry])
  )
  let said: Said[] = []
  let changed: string[] = []
  let count = { replies: 0, calls: 0, unfinished: 0, answers: 0, unsent: 0 }
  let isCleared = false
  journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
    if (!isRootAgentJournalItem(attribution)) {
      return
    }
    if (isAgentSessionContextClear(body)) {
      // What the person cleared stays cleared.
      said = []
      changed = []
      count = { replies: 0, calls: 0, unfinished: 0, answers: 0, unsent: count.unsent }
      isCleared = true
      return
    }
    changed.push(...changedPaths(body))
    count.answers += isSpecialistAnswer(itemId, body) ? 1 : 0
    if (body.kind === 'tool-call') {
      count.calls += 1
      count.unfinished += body.state === 'running' || body.endedAs !== undefined ? 1 : 0
      return
    }
    if (body.kind === 'fork' && body.asked && begun === null) {
      // A copy of a chat that was started fresh. That start is the other chat's.
      said.push({
        itemId,
        attached: [],
        words: { id: itemId, kind: 'message', text: body.asked.join('\n\n') }
      })
    }
    if (body.kind !== 'message') {
      return
    }
    if (body.role !== 'user') {
      count.replies += 1
      return
    }
    const submission = submissions.get(itemId)
    const isPersons =
      !body.from &&
      !body.command &&
      !corrections.has(itemId) &&
      submission?.source?.kind !== 'agent' &&
      parseAgentJournalItemKey(itemId) !== null
    const { text, attached } = wordsOf(body)
    if (!isPersons || isRestartContinuationText(text)) {
      return
    }
    const reached = !submission || submission.dispatchState === 'accepted' || opened.has(itemId)
    if (!reached) {
      count.unsent += submission.keptAsQueuedMessageId ? 0 : 1
    } else if (text !== FRESH_START_FIRST_MESSAGE && (text !== '' || attached.length > 0)) {
      said.push({ itemId, attached, words: { id: itemId, kind: 'message', text } })
    }
  })
  const request = requests.at(-1)
  if (!request) {
    return null
  }
  const goesOn = begun !== null && !isCleared
  const isSameRequest = goesOn && requests.length === 1
  const at = said.findIndex(({ itemId }) => itemId === request.id)
  if (at === -1 && !isSameRequest) {
    return null
  }
  const inherited = goesOn ? begun.approval.words : []
  const own = said.map(({ words }, index): ApprovedWords => ({
    ...words,
    kind: isSameRequest || index > at ? 'steering' : index === at ? 'request' : 'message'
  }))
  const words = [
    ...inherited.map((each): ApprovedWords =>
      isSameRequest ? each : { ...each, kind: 'message' }
    ),
    ...own
  ]
  const { kept, leftOut } = bounded(words)
  const olderMessages = leftOut + (goesOn ? begun.approval.olderMessages : 0)
  const paths = [...new Set(changed)].slice(-CHANGED_FILES_MAX)
  const worked = timeWorked(request, now)
  // Another request of this chat has had no attempt elsewhere.
  const earlier = isSameRequest
    ? begun.approval
    : { attempts: [], facts: [], claimed: [], specialists: [] }
  const delegated = delegatedAttempts(journal, request)
  return {
    requestId: request.id,
    words: kept,
    olderMessages,
    attempts: earlier.attempts,
    claimed: earlier.claimed,
    specialists: [...(earlier.specialists ?? []), ...delegated.sessions],
    delegatedMicros: delegated.costMicros,
    attached: [
      ...(goesOn ? begun.approval.files.map(({ path }) => path).filter(isAbsolute) : []),
      ...said.flatMap(({ attached }) => attached)
    ],
    changed: paths,
    facts: [
      ...earlier.facts,
      `Attempt ${earlier.attempts.length + 1} took ${counted(request.turns.length, 'turn', 'turns')}${worked === null ? '' : ` and ${worked}`}, and ${howItEnded(request)}.`,
      ...(paths.length > 0 ? [`It changed ${counted(paths.length, 'file', 'files')}.`] : []),
      ...(count.unfinished > 0
        ? [
            `${counted(count.unfinished, 'of its tool calls was', 'of its tool calls were')} cut off. Nobody knows whether that took effect.`
          ]
        : []),
      ...delegated.facts
    ],
    left: [
      { kind: 'agent-messages' as const, count: count.replies },
      { kind: 'tool-calls' as const, count: count.calls },
      { kind: 'unfinished-calls' as const, count: count.unfinished },
      { kind: 'specialist-answers' as const, count: count.answers },
      { kind: 'unsent-messages' as const, count: count.unsent },
      { kind: 'older-messages' as const, count: olderMessages },
      {
        kind: 'cut-characters' as const,
        count: kept.reduce((total, { cut: gone = 0 }) => total + gone, 0)
      }
    ].filter((left) => left.count > 0)
  }
}
