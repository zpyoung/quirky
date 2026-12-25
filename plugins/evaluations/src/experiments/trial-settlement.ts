import type { BudgetQuality } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { decisionReason, decisionReasonSchema } from '../evidence/evidence-records'
import type { Send, SendChange } from '../records/evaluation-records'
import type { ExperimentPlan, FrozenPlan } from './experiment-plan'
import {
  CALL_WINDOW_MS,
  changeTrial,
  foldOrThrow,
  isDue,
  LONGEST_WAIT_MS,
  NEW_WORKER,
  workerNote,
  type ExperimentRun,
  type OpenTrial,
  type Settled,
  type WorkerNote
} from './experiment-run'
import { foldTrialLedger, type TrialLedger } from './trial-ledger'
import {
  trialSendSchema,
  type LaunchReply,
  type TrialLauncher,
  type TrialProgress,
  type TrialScorer,
  type TrialSend
} from './trial-ports'
import { limitedResult, type TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'
import { currentOperation, haltReason } from './trial-stopping'

const POLL_MS = 15_000
const FIRST_RETRY_MS = 10_000
const REFUSAL_LIMIT = 3
const GIVE_UP_GRACE_MS = 600_000
/** How long an ended trial may go without its whole usage or its score. */
const ENDED_WAIT_MS = 86_400_000
/** After a night asleep the time is long over, and one failed look proves little. */
const LOOKS_BEFORE_GIVING_UP = 3

type Clock = { now(): number }
type TrialPorts = { launcher: TrialLauncher; scorer: TrialScorer }

const UNKNOWN = { status: 'unknown' } as const

const refusalNoteSchema = z.strictObject({
  isUnavailable: z.boolean(),
  reason: decisionReasonSchema
})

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

function workerGiveUpAt({ trialTimeoutMs }: ExperimentPlan, { createdAt }: Send): number {
  return createdAt + trialTimeoutMs + GIVE_UP_GRACE_MS
}

const isDispatched = ({ trials }: TrialLedger, { operationId }: PlannedTrial): boolean =>
  trials[operationId].state === 'dispatched'

function omit(
  { frozen }: ExperimentRun,
  ledger: TrialLedger,
  { operationId }: PlannedTrial,
  code: string,
  now: number
): TrialLedger {
  const reason = decisionReason(code, operationId)
  return foldOrThrow(frozen, ledger, { type: 'omit', operationId, reason, now })
}

function refusalsOf({ sends, trial }: OpenTrial): z.infer<typeof refusalNoteSchema>[] {
  return sends.flatMap(({ subjectId, reply }) => {
    const note = refusalNoteSchema.safeParse(reply)
    return subjectId === trial.operationId && note.success ? [note.data] : []
  })
}

/** Nothing ran and nothing can run under this ID any more. */
function settleRefusal(
  run: ExperimentRun,
  open: OpenTrial,
  { reason, isUnavailable }: Extract<LaunchReply, { status: 'not-started' }>,
  now: number
): Settled {
  const { frozen } = run
  const { ledger, trial } = open
  const { operationId } = trial
  const readable = decisionReasonSchema.safeParse(reason)
  const note = {
    isUnavailable,
    reason: readable.success ? readable.data : decisionReason('launch_reason_unreadable')
  }
  const similar = refusalsOf(open).filter((earlier) => earlier.isUnavailable === isUnavailable)
  // a closed row that is still due holds back new starts until then
  const retryRow = {
    status: 'closed' as const,
    reply: note,
    dueAt: now + retryAfter(similar.length + 1)
  }
  const chargeNothing = (): TrialLedger =>
    foldOrThrow(frozen, ledger, {
      type: 'usage',
      operationId,
      cumulativeMicros: 0,
      quality: 'reported',
      final: true,
      activeMs: 0,
      now
    })
  if (!isDispatched(ledger, trial)) {
    return { ledger: chargeNothing(), row: { ...retryRow, dueAt: now } }
  }
  const isLast = !isUnavailable && similar.length + 1 >= REFUSAL_LIMIT
  return isLast && isWanted(run, open)
    ? {
        ledger: omit(run, chargeNothing(), trial, 'launch_refused', now),
        row: { ...retryRow, dueAt: now }
      }
    : { ledger: foldOrThrow(frozen, ledger, { type: 'not-sent', operationId, now }), row: retryRow }
}

function isWanted({ frozen }: ExperimentRun, { ledger, trial }: OpenTrial): boolean {
  return (
    isDispatched(ledger, trial) &&
    ledger.phase === 'running' &&
    haltReason(frozen.plan, ledger, trial.armId) === null
  )
}

/** Work that is running for nobody: its trial was omitted, or the experiment was cancelled. */
function isAbandoned({ ledger, trial }: OpenTrial): boolean {
  return !isDispatched(ledger, trial) || ledger.phase === 'cancelled'
}

function settleStart(open: OpenTrial, reference: string, now: number): Settled {
  const row = { reference, reply: NEW_WORKER, failures: 0 }
  return {
    ledger: open.ledger,
    row: isAbandoned(open)
      ? { ...row, status: 'stopping', dueAt: now }
      : { ...row, status: 'running', dueAt: now + POLL_MS }
  }
}

/** The first request under a new ID. Anything but a clear answer is looked up later. */
export async function launchTrial(
  run: ExperimentRun,
  launcher: TrialLauncher,
  request: TrialSend,
  clock: Clock
): Promise<void> {
  const reply = await answerOr<LaunchReply>(() => launcher.start(request), UNKNOWN)
  const now = clock.now()
  changeTrial(run, request.operationId, now, (open) => {
    const { ledger, send } = open
    const untouched: Settled = { ledger, row: null }
    if (send.status !== 'unknown') {
      return untouched
    }
    if (reply.status === 'started') {
      return settleStart(open, reply.reference, now)
    }
    // a step that looked it up may have sent it again, and moved this time
    const isOnlyRequest = send.dueAt === send.createdAt + CALL_WINDOW_MS
    return reply.status === 'not-started' && (!reply.isUnavailable || isOnlyRequest)
      ? settleRefusal(run, open, reply, now)
      : untouched
  })
}

/**
 * An expired request is sent even when nobody wants the trial any more: the launcher then answers
 * with the run that did start, or refuses this ID for good.
 */
function claimResend(run: ExperimentRun, operationId: string, now: number): TrialSend | null {
  return changeTrial(run, operationId, now, (open) => {
    const { ledger, send } = open
    const request = trialSendSchema.parse(send.request)
    const isAllowed = send.status === 'unknown' && (now > request.expiresAt || isWanted(run, open))
    return isAllowed
      ? { ledger, row: { status: 'unknown', dueAt: now + CALL_WINDOW_MS }, result: request }
      : { ledger, row: null }
  })
}

async function lookUpLaunch(
  run: ExperimentRun,
  launcher: TrialLauncher,
  operationId: string,
  clock: Clock
): Promise<void> {
  const found = await answerOr<LaunchReply | { status: 'missing' }>(
    () => launcher.find(operationId),
    UNKNOWN
  )
  const request = found.status === 'missing' ? claimResend(run, operationId, clock.now()) : null
  const reply: LaunchReply =
    request !== null
      ? await answerOr<LaunchReply>(() => launcher.start(request), UNKNOWN)
      : found.status === 'missing'
        ? UNKNOWN
        : found
  const now = clock.now()
  changeTrial(run, operationId, now, (open) => {
    const { ledger, send, trial } = open
    if (send.status !== 'unknown') {
      return { ledger, row: null }
    }
    if (reply.status === 'started') {
      return settleStart(open, reply.reference, now)
    }
    // an unavailable launcher says nothing about the earlier request
    if (reply.status === 'not-started' && !reply.isUnavailable) {
      return settleRefusal(run, open, reply, now)
    }
    const failures = send.failures + 1
    const isLeftOut =
      isDispatched(ledger, trial) && isGivenUp(now, workerGiveUpAt(run.frozen.plan, send), failures)
    return {
      ledger: isLeftOut ? omit(run, ledger, trial, 'launch_unknown', now) : ledger,
      row: {
        status: 'unknown',
        failures,
        dueAt: now + Math.max(retryAfter(failures), request === null ? 0 : CALL_WINDOW_MS)
      }
    }
  })
}

const amountOrNull = (value: number | null): number | null =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null

function knownMicros({ limits }: ExperimentPlan, progress: TrialProgress): number | null {
  const cost = progress.status === 'unknown' ? null : progress.cost
  return cost?.currency === limits.currency ? amountOrNull(cost.micros) : null
}

function chargeUsage(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  { operationId }: PlannedTrial,
  progress: TrialProgress,
  hasEnded: boolean,
  now: number
): TrialLedger {
  const costMicros = knownMicros(frozen.plan, progress)
  const reading =
    progress.status === 'ended'
      ? { activeMs: amountOrNull(progress.activeMs), quality: progress.quality }
      : { activeMs: null, quality: 'partial' as const }
  const quality: BudgetQuality = costMicros === null ? 'unavailable' : reading.quality
  return foldOrThrow(frozen, ledger, {
    type: 'usage',
    operationId,
    cumulativeMicros: costMicros,
    quality,
    final: hasEnded,
    activeMs: reading.activeMs,
    now
  })
}

function brokenLimit(
  plan: ExperimentPlan,
  progress: TrialProgress,
  askedAt: number
): WorkerNote['brokenLimit'] {
  return progress.status !== 'running'
    ? null
    : askedAt - progress.startedAt >= plan.trialTimeoutMs
      ? 'time_limit'
      : (knownMicros(plan, progress) ?? 0) > plan.limits.perTrial.costMicros
        ? 'cost_limit'
        : null
}

const laterRow = ({ status }: Send, failures: number, now: number): SendChange => ({
  status,
  failures,
  dueAt: now + retryAfter(failures)
})

/** A row stays open for usage that may still come, but no longer takes a slot. */
function rowAfterEnd(send: Send, isAwaited: boolean, failures: number, now: number): SendChange {
  return isAwaited ? laterRow(send, failures + 1, now) : { status: 'closed', failures, dueAt: now }
}

type WorkerStep = 'running' | 'stop' | 'score' | 'settled'

type Look = {
  progress: TrialProgress
  /** The computer may sleep before the answer is handled, so a time limit counts from here. */
  askedAt: number
  /** The launcher's word, from a stop, that the agent has ended. */
  isGone: boolean
}

function settleProgress(
  run: ExperimentRun,
  open: OpenTrial,
  { progress, askedAt, isGone }: Look,
  now: number
): Settled & { result: WorkerStep } {
  const { frozen } = run
  const { send, trial } = open
  const note = workerNote(send)
  const hasEnded = note.endedAt !== null || isGone || progress.status === 'ended'
  const isNews = progress.status !== 'unknown' || (hasEnded && note.endedAt === null)
  const ledger = isNews
    ? chargeUsage(frozen, open.ledger, trial, progress, hasEnded, now)
    : open.ledger
  if (hasEnded) {
    const { operationId } = trial
    // an end that lies ahead was noted before the clock went back
    const endedAt = Math.min(note.endedAt ?? now, now)
    const failures = note.endedAt === null ? 0 : send.failures
    const { state, readings } = ledger.budget.operations[currentOperation(ledger, operationId)]
    const isMeasured =
      state === 'settled' && Object.values(readings).every(({ quality }) => quality === 'reported')
    // a lost look takes nothing back that the launcher said before
    const isLastWord =
      progress.status === 'ended'
        ? progress.isFinal
        : note.endedAt !== null && !ledger.awaitedUsage.includes(operationId)
    const isAwaited =
      !isMeasured && !isLastWord && !isGivenUp(now, endedAt + ENDED_WAIT_MS, failures + 1)
    const next = foldOrThrow(frozen, ledger, { type: 'await-usage', operationId, isAwaited, now })
    const isOver = isAbandoned({ ...open, ledger: next })
    const isCancelled = isOver && isDispatched(next, trial)
    return {
      ledger: isCancelled ? omit(run, next, trial, 'experiment_cancelled', now) : next,
      row: {
        // held while the scorer works, or a second step would ask it too
        ...(isOver
          ? rowAfterEnd(send, isAwaited, failures, now)
          : { status: send.status, failures, dueAt: now + CALL_WINDOW_MS }),
        reply: { ...note, endedAt }
      },
      result: isOver ? 'settled' : 'score'
    }
  }
  const limit = note.brokenLimit ?? brokenLimit(frozen.plan, progress, askedAt)
  const isQuiet = progress.status === 'unknown' || send.status === 'stopping'
  const failures = isQuiet ? send.failures + 1 : 0
  const isLeftOut =
    isDispatched(ledger, trial) && isGivenUp(now, workerGiveUpAt(frozen.plan, send), failures)
  const next = isLeftOut ? omit(run, ledger, trial, 'trial_end_unknown', now) : ledger
  const isStopping =
    send.status === 'stopping' || limit !== null || isAbandoned({ ...open, ledger: next })
  return {
    ledger: next,
    row: {
      status: isStopping ? 'stopping' : 'running',
      reply: { ...note, brokenLimit: limit },
      dueAt: now + (isQuiet || isStopping ? retryAfter(failures) : POLL_MS),
      failures
    },
    result: isStopping ? 'stop' : 'running'
  }
}

function settleScore(
  run: ExperimentRun,
  { ledger, send, trial }: OpenTrial,
  result: TrialResult | null,
  now: number
): Settled {
  const note = workerNote(send)
  const isAwaited = ledger.awaitedUsage.includes(trial.operationId)
  const settledRow = rowAfterEnd(send, isAwaited, send.failures, now)
  if (!isDispatched(ledger, trial)) {
    return { ledger, row: settledRow }
  }
  if (result !== null && result.operationId === trial.operationId) {
    const step = foldTrialLedger(run.frozen, ledger, {
      type: 'record',
      result: limitedResult(result, note.brokenLimit),
      now
    })
    if (step.outcome.ok) {
      return { ledger: step.ledger, row: settledRow }
    }
  }
  const failures = send.failures + 1
  return isGivenUp(now, (note.endedAt ?? now) + ENDED_WAIT_MS, failures)
    ? { ledger: omit(run, ledger, trial, 'score_missing', now), row: settledRow }
    : { ledger, row: laterRow(send, failures, now) }
}

async function settleWorker(
  run: ExperimentRun,
  { launcher, scorer }: TrialPorts,
  { send: { operationId }, trial }: Pick<OpenTrial, 'send' | 'trial'>,
  reference: string,
  clock: Clock
): Promise<void> {
  const look = async (isGone: boolean): Promise<WorkerStep | null> => {
    const askedAt = clock.now()
    const progress = await answerOr<TrialProgress>(() => launcher.observe(reference), UNKNOWN)
    const now = clock.now()
    return changeTrial(run, operationId, now, (open) =>
      settleProgress(run, open, { progress, askedAt, isGone }, now)
    )
  }
  let step = await look(false)
  if (step === 'stop') {
    const { ended } = await answerOr(() => launcher.stop(operationId, reference), { ended: false })
    step = ended ? await look(true) : step
  }
  if (step === 'score') {
    const result = await answerOr(() => scorer.score(trial, reference), null)
    const now = clock.now()
    changeTrial(run, operationId, now, (open) => settleScore(run, open, result, now))
  }
}

/** Asks about one sent trial, unless another step did so a moment ago. */
export async function settleTrial(
  run: ExperimentRun,
  ports: TrialPorts,
  operationId: string,
  clock: Clock
): Promise<void> {
  const now = clock.now()
  const claimed = changeTrial(run, operationId, now, ({ ledger, send, trial }) =>
    isDue(send, now)
      ? {
          ledger,
          row: { status: send.status, dueAt: now + CALL_WINDOW_MS },
          result: { send, trial }
        }
      : { ledger, row: null }
  )
  if (claimed === null) {
    return
  }
  const { reference } = claimed.send
  await (reference === null
    ? lookUpLaunch(run, ports.launcher, operationId, clock)
    : settleWorker(run, ports, claimed, reference, clock))
}
