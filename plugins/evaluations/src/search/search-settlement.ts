import type { JsonValue } from '../evidence/canonical-digest'
import {
  decisionReason,
  decisionReasonSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { CALL_WINDOW_MS, isDue, LONGEST_WAIT_MS } from '../experiments/experiment-run'
import type { LaunchReply } from '../experiments/trial-ports'
import { brokenTrialLimit } from '../experiments/trial-result'
import type { SendChange } from '../records/evaluation-records'
import { draftDigestOf } from './attempt-events'
import { NO_USAGE, type OperationUsage } from './search-budget'
import { isLastCheck, refusalsInARow } from './refused-requests'
import { foldSearch } from './search-fold'
import {
  keepsBounds,
  type SearchOutput,
  type SearchPorts,
  type SearchProgress,
  type SearchRequest
} from './search-ports'
import {
  artifactFor,
  budgetOperationId,
  changeWork,
  DRAFT_DOCUMENT,
  foldOrThrow,
  isExpected,
  isWanted,
  NEW_WORK,
  workNote,
  type OpenWork,
  type SearchRun,
  type Settled,
  type WorkNote
} from './search-run'
import type { SearchState } from './search-state'
import { isJudgedByWorker, sessionProblem } from './worker-independence'

const POLL_MS = 15_000
const FIRST_RETRY_MS = 10_000
/** How long ended work may go without its whole usage. */
const ENDED_WAIT_MS = 86_400_000
/** After a night asleep the time is long over, and one failed look proves little. */
const LOOKS_BEFORE_GIVING_UP = 3
/** An objective counts in millionths of this. A charge in anything else is unknown. */
const CURRENCY = 'USD'

type Clock = { now(): number }
type Progress = SearchProgress<SearchOutput>
export type PreparedRequest = { request: SearchRequest; artifact: JsonValue }

const UNKNOWN = { status: 'unknown' } as const

async function answerOr<T>(call: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await call()
  } catch {
    return otherwise
  }
}

function retryAfter(failures: number): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1))
}

function isGivenUp(now: number, giveUpAt: number, failures: number): boolean {
  return now >= giveUpAt && failures >= LOOKS_BEFORE_GIVING_UP
}

function start(
  { worker, scorer }: SearchPorts,
  { request, artifact }: PreparedRequest
): Promise<LaunchReply> {
  return answerOr<LaunchReply>(
    () =>
      request.kind === 'draft' ? worker.start(request, artifact) : scorer.start(request, artifact),
    UNKNOWN
  )
}

function serviceOf({ worker, scorer }: SearchPorts, { kind }: SearchRequest) {
  return kind === 'draft' ? worker : scorer
}

/** Nothing ran and nothing can run under this ID any more. */
function settleRefusal(
  run: SearchRun,
  open: OpenWork,
  { reason, isUnavailable }: Extract<LaunchReply, { status: 'not-started' }>,
  now: number
): Settled {
  const { state, attempt, request } = open
  const { attemptId } = attempt
  const readable = decisionReasonSchema.safeParse(reason)
  const row: SendChange = {
    status: 'closed',
    reply: {
      isUnavailable,
      reason: readable.success ? readable.data : decisionReason('launch_reason_unreadable')
    },
    // a closed row that is still due holds back new requests of its kind until then
    dueAt: now + retryAfter(refusalsInARow(open) + 1)
  }
  if (!isExpected(open)) {
    return { state, row }
  }
  const next = foldOrThrow(run, state, {
    type: 'end-attempt',
    attemptId,
    ending: isUnavailable ? 'unavailable' : 'not-sent',
    usage: NO_USAGE,
    now
  })
  const isLast =
    request.kind === 'score' &&
    !isUnavailable &&
    isLastCheck(open) &&
    next.attempts[attemptId].state === 'drafted'
  return isLast
    ? {
        state: foldOrThrow(run, next, {
          type: 'end-attempt',
          attemptId,
          ending: 'failed',
          usage: NO_USAGE,
          now
        }),
        row
      }
    : { state: next, row }
}

function settleStart(run: SearchRun, open: OpenWork, reference: string, now: number): Settled {
  const row = { reference, reply: NEW_WORK, failures: 0 }
  const { attemptId } = open.attempt
  const reason = sessionProblem(open, reference)
  const state =
    reason !== null && isExpected(open)
      ? foldOrThrow(run, open.state, {
          type: 'end-attempt',
          attemptId,
          ending: 'failed',
          reason,
          usage: NO_USAGE,
          now
        })
      : open.state
  return {
    state,
    row: isWanted({ ...open, state, attempt: state.attempts[attemptId] })
      ? { ...row, status: 'running', dueAt: now + POLL_MS }
      : { ...row, status: 'stopping', dueAt: now }
  }
}

/** The first request under a new ID. Anything but a clear answer is looked up later. */
export async function sendRequest(
  run: SearchRun,
  ports: SearchPorts,
  prepared: PreparedRequest,
  clock: Clock
): Promise<void> {
  const reply = await start(ports, prepared)
  const now = clock.now()
  changeWork(run, prepared.request.operationId, now, (open) => {
    const { state, send } = open
    const untouched: Settled = { state, row: null }
    if (send.status !== 'unknown') {
      return untouched
    }
    if (reply.status === 'started') {
      return settleStart(run, open, reply.reference, now)
    }
    // a step that looked it up may have sent it again, and moved this time
    const isOnlyRequest = send.dueAt === send.createdAt + CALL_WINDOW_MS
    return reply.status === 'not-started' && (!reply.isUnavailable || isOnlyRequest)
      ? settleRefusal(run, open, reply, now)
      : untouched
  })
}

/**
 * An expired request is sent even when nobody wants it any more: the receiver then answers with
 * the work that did start, or refuses this ID for good.
 */
function claimResend(
  run: SearchRun,
  ports: SearchPorts,
  operationId: string,
  now: number
): PreparedRequest | null {
  return changeWork(run, operationId, now, (open) => {
    const { state, send, request } = open
    const isAllowed =
      send.status === 'unknown' &&
      (now > request.expiresAt || (isWanted(open) && keepsBounds(state.policy, ports)))
    return isAllowed
      ? {
          state,
          row: { status: 'unknown', dueAt: now + CALL_WINDOW_MS },
          result: { request, artifact: artifactFor(run, open) }
        }
      : { state, row: null }
  })
}

/** Silence past the lease frees the attempt. Its money, and its place in the rows, stay held. */
function expireSilent(run: SearchRun, open: OpenWork, failures: number, now: number): SearchState {
  const { state, attempt } = open
  const { attemptId, leaseExpiresAt } = attempt
  return isExpected(open) && leaseExpiresAt !== null && isGivenUp(now, leaseExpiresAt, failures)
    ? foldOrThrow(run, state, { type: 'expire-lease', attemptId, now })
    : state
}

async function lookUpStart(
  run: SearchRun,
  ports: SearchPorts,
  { request }: OpenWork,
  clock: Clock
): Promise<void> {
  const { operationId } = request
  const found = await answerOr<LaunchReply | { status: 'missing' }>(
    () => serviceOf(ports, request).find(operationId),
    UNKNOWN
  )
  const again =
    found.status === 'missing' ? claimResend(run, ports, operationId, clock.now()) : null
  const reply: LaunchReply =
    again !== null ? await start(ports, again) : found.status === 'missing' ? UNKNOWN : found
  const now = clock.now()
  changeWork(run, operationId, now, (open) => {
    const { state, send } = open
    if (send.status !== 'unknown') {
      return { state, row: null }
    }
    if (reply.status === 'started') {
      return settleStart(run, open, reply.reference, now)
    }
    // an unavailable service says nothing about the earlier request
    if (reply.status === 'not-started' && !reply.isUnavailable) {
      return settleRefusal(run, open, reply, now)
    }
    const failures = send.failures + 1
    return {
      state: expireSilent(run, open, failures, now),
      row: {
        status: 'unknown',
        failures,
        dueAt: now + Math.max(retryAfter(failures), again === null ? 0 : CALL_WINDOW_MS)
      }
    }
  })
}

const amountOrNull = (value: number | null): number | null =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null

function usageOf(progress: Progress): OperationUsage {
  const cost = progress.status === 'unknown' ? null : progress.cost
  const costMicros = cost?.currency === CURRENCY ? amountOrNull(cost.micros) : null
  const hasEnded = progress.status === 'ended'
  return {
    costMicros,
    quality: costMicros === null ? 'unavailable' : hasEnded ? progress.quality : 'partial',
    activeMs: hasEnded ? amountOrNull(progress.activeMs) : null,
    isFinal: hasEnded && costMicros !== null
  }
}

function brokenLimit(
  { limits }: SearchRequest,
  progress: Progress,
  askedAt: number
): WorkNote['brokenLimit'] {
  return progress.status === 'running'
    ? brokenTrialLimit(
        { trialTimeoutMs: limits.activeMs, limits: { perTrial: limits } },
        { elapsedMs: askedAt - progress.startedAt, costMicros: usageOf(progress).costMicros }
      )
    : null
}

/** Records the result, or ends the attempt when there is none that counts. */
function foldResult(
  run: SearchRun,
  open: OpenWork,
  output: SearchOutput | null,
  usage: OperationUsage,
  now: number
): { state: SearchState; refusals: DecisionReason[] } {
  const { records, key, inputs } = run
  const { state, sends, send, attempt } = open
  const { attemptId } = attempt
  const refusals: DecisionReason[] = []
  if (output !== null && 'score' in output) {
    if (isJudgedByWorker(sends, output.score)) {
      refusals.push(decisionReason('evaluator_is_worker', attemptId))
    } else {
      const { score } = output
      const scored = foldSearch(inputs, state, {
        type: 'record-score',
        attemptId,
        score,
        usage,
        now
      })
      if (scored.outcome.ok) {
        return { state: scored.state, refusals }
      }
      refusals.push(...scored.outcome.reasons)
    }
  } else if (output !== null) {
    const { draft, artifact, protectedInputs } = output
    const delivered = { draft, artifact, protectedInputs }
    const digest = draftDigestOf(delivered)
    if (digest !== null) {
      records.putDocument(key.projectKey, DRAFT_DOCUMENT, digest, delivered, now)
    }
    return {
      state: foldOrThrow(run, state, { type: 'record-draft', attemptId, ...delivered, usage, now }),
      refusals
    }
  }
  const isBrokenCheck =
    send.kind === 'score' && output === null && workNote(send).brokenLimit === null
  const ending = !isWanted(open)
    ? 'cancelled'
    : isBrokenCheck && !isLastCheck(open)
      ? 'no-score'
      : 'failed'
  return {
    state: foldOrThrow(run, state, {
      type: 'end-attempt',
      attemptId,
      ending,
      usage,
      now
    }),
    refusals
  }
}

function settleEnd(run: SearchRun, open: OpenWork, progress: Progress, now: number): Settled {
  const { state, send } = open
  const note = workNote(send)
  const usage = usageOf(progress)
  const operationId = budgetOperationId(send)
  const output = progress.status === 'ended' ? progress.output : null
  const { state: next, refusals } = isExpected(open)
    ? foldResult(run, open, output, usage, now)
    : {
        state:
          progress.status === 'unknown'
            ? state
            : foldOrThrow(run, state, { type: 'record-usage', operationId, usage, now }),
        refusals: note.refusals
      }
  // an end that lies ahead was noted before the clock went back
  const endedAt = Math.min(note.endedAt ?? now, now)
  const failures = note.endedAt === null ? 1 : send.failures + 1
  const operation = next.budget.operations[operationId]
  const isMeasured =
    operation.state === 'settled' &&
    Object.values(operation.readings).every(({ quality }) => quality === 'reported')
  const isLastWord = progress.status === 'ended' && progress.isFinal
  const isDone = isMeasured || isLastWord || isGivenUp(now, endedAt + ENDED_WAIT_MS, failures)
  return {
    state: next,
    row: {
      status: isDone ? 'closed' : send.status,
      reply: { ...note, endedAt, refusals },
      failures,
      dueAt: isDone ? now : now + retryAfter(failures)
    }
  }
}

type Look = {
  progress: Progress
  /** The computer may sleep before the answer is handled, so a time limit counts from here. */
  askedAt: number
  /** The service's word, from a stop, that nothing runs any more. */
  isGone: boolean
}

function settleProgress(
  run: SearchRun,
  open: OpenWork,
  { progress, askedAt, isGone }: Look,
  now: number
): Settled & { result: 'stop' | null } {
  const { send, request } = open
  const note = workNote(send)
  if (note.endedAt !== null || isGone || progress.status === 'ended') {
    return { ...settleEnd(run, open, progress, now), result: null }
  }
  const isQuiet = progress.status === 'unknown' || send.status === 'stopping'
  const failures = isQuiet ? send.failures + 1 : 0
  const usage = usageOf(progress)
  const charged =
    usage.costMicros === null
      ? open.state
      : foldOrThrow(run, open.state, {
          type: 'record-usage',
          operationId: budgetOperationId(send),
          usage,
          now
        })
  const state = expireSilent(run, { ...open, state: charged }, failures, now)
  const limit = note.brokenLimit ?? brokenLimit(request, progress, askedAt)
  const isStopping =
    send.status === 'stopping' ||
    limit !== null ||
    !isWanted({ ...open, state, attempt: state.attempts[send.subjectId] })
  return {
    state,
    row: {
      status: isStopping ? 'stopping' : 'running',
      reply: { ...note, brokenLimit: limit },
      failures,
      dueAt: now + (isQuiet || isStopping ? retryAfter(failures) : POLL_MS)
    },
    result: isStopping ? 'stop' : null
  }
}

async function settleStarted(
  run: SearchRun,
  ports: SearchPorts,
  { request }: OpenWork,
  reference: string,
  clock: Clock
): Promise<void> {
  const { operationId } = request
  const service = serviceOf(ports, request)
  const look = async (isGone: boolean): Promise<'stop' | null> => {
    const askedAt = clock.now()
    const progress = await answerOr<Progress>(() => service.observe(reference), UNKNOWN)
    const now = clock.now()
    return changeWork(run, operationId, now, (open) =>
      settleProgress(run, open, { progress, askedAt, isGone }, now)
    )
  }
  if ((await look(false)) === 'stop') {
    const { ended } = await answerOr(() => service.stop(operationId, reference), { ended: false })
    if (ended) {
      await look(true)
    }
  }
}

/** Asks about one request that was sent, unless another step did so a moment ago. */
export async function settleRequest(
  run: SearchRun,
  ports: SearchPorts,
  operationId: string,
  clock: Clock
): Promise<void> {
  const now = clock.now()
  const claimed = changeWork(run, operationId, now, (open) => {
    const { state, send } = open
    return isDue(send, now)
      ? { state, row: { status: send.status, dueAt: now + CALL_WINDOW_MS }, result: open }
      : { state, row: null }
  })
  if (claimed !== null) {
    const { reference } = claimed.send
    await (reference === null
      ? lookUpStart(run, ports, claimed, clock)
      : settleStarted(run, ports, claimed, reference, clock))
  }
}
