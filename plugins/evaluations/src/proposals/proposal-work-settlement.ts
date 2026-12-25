import {
  decisionReason,
  decisionReasonSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { CALL_WINDOW_MS, isDue, LONGEST_WAIT_MS } from '../experiments/experiment-run'
import type { LaunchReply } from '../experiments/trial-ports'
import type { EvaluationRecords, Send, SendChange, StateKey } from '../records/evaluation-records'
import { foldProposal, type ProposalEvent } from './proposal-lifecycle'
import type { Proposal } from './proposal-record'
import { changeProposal, putEvent } from './proposal-store'
import {
  workNoteSchema,
  workRequestSchema,
  type ProposalWork,
  type WorkProgress,
  type WorkRequest
} from './proposal-work-ports'

/** Acts for nobody: it only records what the host found. */
export const EVALUATIONS: Actor = { kind: 'plugin', id: 'quirky.evaluations' }

const POLL_MS = 15_000
const FIRST_RETRY_MS = 10_000
const UNKNOWN = { status: 'unknown' } as const

type Clock = { now(): number }
type Refusal = Extract<LaunchReply, { status: 'not-started' }>
type Settled<T> = { proposal: Proposal; row: SendChange | null; result?: T }

async function answerOr<T>(call: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await call()
  } catch {
    return otherwise
  }
}

const isWanted = ({ status }: Proposal): boolean => !['dismissed', 'offered'].includes(status)

/** The row keeps its status, and the next look waits longer each time. */
function lookLater({ status, failures }: Send, now: number, earliest = now): SendChange {
  const wait = Math.min(LONGEST_WAIT_MS, FIRST_RETRY_MS * 2 ** failures)
  return { status, failures: failures + 1, dueAt: Math.max(earliest, now + wait) }
}

/** Folds what an answer means and updates its row together. Null when the row has moved on. */
function changeWork<T = null>(
  records: EvaluationRecords,
  key: StateKey,
  seen: Pick<Send, 'operationId' | 'status'>,
  now: number,
  change: (proposal: Proposal, send: Send) => Settled<T>
): T | null {
  return changeProposal<T | null>(records, key, now, ({ proposal, sends }) => {
    const send = sends.find(({ operationId }) => operationId === seen.operationId)
    if (send === undefined || send.status !== seen.status) {
      return { proposal, result: null }
    }
    const { proposal: next, row, result = null } = change(proposal, send)
    if (row !== null) {
      records.moveSend(key.projectKey, send.operationId, send.status, row)
    }
    return { proposal: next, result }
  })
}

export function foldAndRecord(
  records: EvaluationRecords,
  projectKey: string,
  proposal: Proposal,
  event: ProposalEvent
): { proposal: Proposal; problems: DecisionReason[] } {
  const step = foldProposal(proposal, event)
  if (!step.outcome.ok) {
    return { proposal, problems: step.outcome.reasons }
  }
  putEvent(records, projectKey, event)
  return { proposal: step.proposal, problems: [] }
}

/** Nothing ran and nothing can run under this ID any more, so nothing was spent. */
function settleRefusal(
  records: EvaluationRecords,
  key: StateKey,
  proposal: Proposal,
  { operationId, request }: Send,
  { reason }: Refusal,
  now: number
): Settled<null> {
  const readable = decisionReasonSchema.safeParse(reason)
  const refusal = readable.success ? readable.data : decisionReason('launch_reason_unreadable')
  const returned = foldAndRecord(records, key.projectKey, proposal, {
    type: 'not-started',
    eventId: `${operationId}:refused`,
    actor: EVALUATIONS,
    at: now,
    planDigest: workRequestSchema.parse(request).planDigest
  })
  // a proposal that was dismissed meanwhile refuses the event and stays as it is
  return {
    proposal: returned.proposal,
    row: { status: 'closed', reply: workNoteSchema.parse({ refusal, chargedMicros: 0 }) }
  }
}

function settleStart(proposal: Proposal, reference: string, now: number): Settled<null> {
  return {
    proposal,
    row: isWanted(proposal)
      ? { status: 'running', reference, failures: 0, dueAt: now + POLL_MS }
      : { status: 'stopping', reference, failures: 0, dueAt: now }
  }
}

/** The first request under a new ID. Anything but a clear answer is looked up later. */
export async function sendProposalWork(
  records: EvaluationRecords,
  key: StateKey,
  work: ProposalWork,
  request: WorkRequest,
  clock: Clock
): Promise<void> {
  const reply = await answerOr<LaunchReply>(() => work.start(request), UNKNOWN)
  const now = clock.now()
  const { operationId } = request
  changeWork(records, key, { operationId, status: 'unknown' }, now, (proposal, send) => {
    if (reply.status === 'started') {
      return settleStart(proposal, reply.reference, now)
    }
    return reply.status === 'not-started' && !reply.isUnavailable
      ? settleRefusal(records, key, proposal, send, reply, now)
      : { proposal, row: null }
  })
}

/** An expired request goes out even when nobody wants it: only its answer says whether it ran. */
function claimResend(
  records: EvaluationRecords,
  key: StateKey,
  seen: Send,
  now: number
): WorkRequest | null {
  return changeWork<WorkRequest>(records, key, seen, now, (proposal, send) => {
    const request = workRequestSchema.parse(send.request)
    return isWanted(proposal) || now > request.expiresAt
      ? { proposal, row: { status: 'unknown', dueAt: now + CALL_WINDOW_MS }, result: request }
      : { proposal, row: null }
  })
}

async function lookUp(
  records: EvaluationRecords,
  key: StateKey,
  work: ProposalWork,
  seen: Send,
  clock: Clock
): Promise<void> {
  const found = await answerOr<LaunchReply | { status: 'missing' }>(
    () => work.find(seen.operationId),
    UNKNOWN
  )
  const request = found.status === 'missing' ? claimResend(records, key, seen, clock.now()) : null
  const reply =
    request !== null
      ? await answerOr<LaunchReply>(() => work.start(request), UNKNOWN)
      : found.status === 'missing'
        ? UNKNOWN
        : found
  const now = clock.now()
  changeWork(records, key, seen, now, (proposal, send) => {
    if (reply.status === 'started') {
      return settleStart(proposal, reply.reference, now)
    }
    // an unavailable receiver says nothing about the earlier request
    return reply.status === 'not-started' && !reply.isUnavailable
      ? settleRefusal(records, key, proposal, send, reply, now)
      : { proposal, row: lookLater(send, now, request === null ? now : now + CALL_WINDOW_MS) }
  })
}

const amountOrNull = (value: number | null): number | null =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null

async function observe(
  records: EvaluationRecords,
  key: StateKey,
  work: ProposalWork,
  seen: Send,
  clock: Clock
): Promise<void> {
  const reference = seen.reference ?? ''
  if (seen.status === 'stopping') {
    await answerOr(() => work.stop(seen.operationId, reference), undefined)
  }
  const progress = await answerOr<WorkProgress>(() => work.observe(reference), UNKNOWN)
  const now = clock.now()
  changeWork(records, key, seen, now, (proposal, send) => {
    if (progress.status === 'ended') {
      const chargedMicros = amountOrNull(progress.chargedMicros)
      const reply = workNoteSchema.parse({ refusal: null, chargedMicros })
      return { proposal, row: { status: 'closed', reply } }
    }
    return {
      proposal,
      row:
        progress.status === 'running'
          ? { status: send.status, failures: 0, dueAt: now + POLL_MS }
          : lookLater(send, now)
    }
  })
}

/** Looks up lost answers, follows running work and chases what has to stop, oldest first. */
export async function settleProposalWork(
  records: EvaluationRecords,
  key: StateKey,
  work: ProposalWork,
  clock: Clock & { deadline: number }
): Promise<void> {
  const due = records
    .sends(key)
    .filter((send) => send.status !== 'closed' && isDue(send, clock.now()))
    .sort((left, right) => left.dueAt - right.dueAt)
  for (const send of due) {
    if (clock.now() >= clock.deadline) {
      return
    }
    await (send.status === 'unknown' ? lookUp : observe)(records, key, work, send, clock)
  }
}
