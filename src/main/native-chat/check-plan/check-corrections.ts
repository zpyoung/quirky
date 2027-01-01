// Whether a request whose checks failed gets its one correction. Any agent's hook, and a report
// that comes after the agent stopped, ask here and share one allowance.
//
// WHY THE CLAIM COMES FIRST: an answer can be lost and asked for again. A claim that is stored
// before anything is sent can cost a request its correction, but never give it two.

import type { VerificationChecklist } from '../../../shared/verification-checklist'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'
import type {
  CheckPlanRecords,
  CorrectionProgress,
  SpentAllowance,
  StoredCheck,
  StoredCorrection
} from './check-plan-records'
import { digestOf } from './check-policy'
import type { JudgedChecks, StandingFailure } from './check-verdicts'
import { saidBeside } from './checklist-revision'
import { claimWarnings } from './claim-warnings'
import { reportedSoFar } from './completion-claim'
import { correctionOutcome, duringCorrection } from './correction-outcome'
import {
  correctionRequestText,
  latestUserRequest,
  type OpenEvidence,
  type UserRequest
} from './correction-request'
import { journalAtTurnEnd, type JournalRows } from './journal-at-turn-end'

export type CheckPlanJournal = TurnObserverJournal &
  Pick<AgentSessionJournal, 'queuedMessages' | 'pendingSubmissions'>

type ModelCallCost = { at: number; costMicros: number }

/** What only the agent's own side knows. */
export type CorrectionRun = {
  /** Names what asks, for the stored claim. */
  source: string
  /** The turn about to end; null for a report that comes while nothing runs. */
  turnId: string | null
  /** The chat's model calls whose price the agent knows, whichever request each was for. */
  calls: readonly ModelCallCost[]
  /** Aborted once a person stops the agent, which must not wait for an answer first. */
  stop: AbortSignal
  /** When the agent last took a message of the person, so what failed before it stays with them. */
  messageTakenAt: number | null
  /** Read again as the correction is claimed. */
  messageWaiting: () => boolean
  /** Aborted once nobody waits for the answer. */
  signal?: AbortSignal
}

/** Why nothing is started. */
type NoCorrectionReason =
  /** No check that ran for this request fails on the present files. */
  | 'nothing-failed'
  /** The same, and a check is still running. Nobody waits for it. */
  | 'waiting'
  | 'spent'
  /** Each failure already had a correction on the same input. */
  | 'unchanged'
  | 'message-waiting'
  | 'stopped'
  /** The agent still works, so what it does next can answer the report. */
  | 'busy'
  | 'time-limit'
  | 'cost-limit'
  /** The request was begun in another chat, and nobody can tell what it cost there. */
  | 'cost-unknown'
  | 'unavailable'

/** What a request may still use. A correction past it stops before its next model call. */
type CorrectionBudget = { workMs: number; costMicros: number }

/** Names no agent and no hook, so whatever carries it out needs nothing else. */
export type CorrectionDecision =
  | {
      action: 'correct'
      operationId: string
      remaining: number
      message: string
      budget: CorrectionBudget
    }
  | {
      action: 'finish'
      reason: NoCorrectionReason
      remaining: number
      /** The operation that used the request's allowance. */
      operationId: string | null
    }

type CorrectionLimits = { perRequest: number; workedMs: number; costMicros: number }

/** Past these a request ends with its failures shown instead of more work nobody asked for. */
const LIMITS: CorrectionLimits = {
  perRequest: 1,
  workedMs: 30 * 60_000,
  costMicros: 5_000_000
}

const SHOWN_REASONS: ReadonlySet<NoCorrectionReason> = new Set([
  'unchanged',
  'message-waiting',
  'time-limit',
  'cost-limit',
  'cost-unknown'
])

/** Whoever pays for the chat when it isn't the person who reads it. */
export type CorrectionSpending = {
  /** Learns what the chat has cost by now. */
  read: (sessionId: string) => Promise<void>
  /** Why the chat may use no more; null when it may, or when nobody else pays for it. */
  refusal: (sessionId: string) => 'stopped' | 'cost-limit' | null
}

type CheckCorrectionsDeps = {
  records: CheckPlanRecords
  judge: (sessionId: string) => Promise<JudgedChecks<StoredCheck> | null>
  /** Where the checks ran; null when this host has no directory for the chat. */
  directory: (sessionId: string) => Promise<string | null>
  /** Null when this host doesn't have the chat open. */
  journal: (sessionId: string) => CheckPlanJournal | null
  spending?: CorrectionSpending
  /** The request of this chat that another chat goes on with now. */
  replacedRequest?: (sessionId: string) => string | null
  limits?: Partial<CorrectionLimits>
  now?: () => number
}

/** The same check failing on the same input, whenever and however often it ran. */
export function failureKey({ check, recorded }: StandingFailure): string {
  return digestOf([check.id, recorded.result.input])
}

/** Whether the person wrote something the agent hasn't taken yet. */
export function waitingForPerson(journal: CheckPlanJournal): boolean {
  return (
    journal.pendingSubmissions().length > 0 ||
    journal.queuedMessages.list().some(({ state }) => state === 'waiting')
  )
}

function costSince(calls: readonly ModelCallCost[], since: number): number {
  return calls.reduce((total, { at, costMicros }) => total + (at >= since ? costMicros : 0), 0)
}

function firstSeen({ recorded }: StandingFailure): number {
  return Date.parse(recorded.since ?? recorded.result.observedAt)
}

export class CheckCorrections {
  private readonly limits: CorrectionLimits

  constructor(private readonly deps: CheckCorrectionsDeps) {
    this.limits = { ...LIMITS, ...deps.limits }
  }

  /** Allows one correction for the failures that stand now, and stores that it did. */
  async decide(sessionId: string, run: CorrectionRun): Promise<CorrectionDecision> {
    const { spending } = this.deps
    const read = Promise.all([
      this.deps.judge(sessionId),
      this.deps.directory(sessionId),
      spending?.read(sessionId)
    ])
    const [judged, directory] = (await unlessStopped(read, run.stop)) ?? [null, null]
    run.signal?.throwIfAborted()
    // Nothing is awaited from here on: a stop or a message can't come between reading and claiming.
    const { records } = this.deps
    const journal = this.deps.journal(sessionId)
    const request = journal && this.request(sessionId, journal)
    const finish = (reason: NoCorrectionReason): CorrectionDecision => {
      if (request && SHOWN_REASONS.has(reason)) {
        records.withholdCorrection(sessionId, request.id, reason)
      }
      const { last, remaining } = this.allowance(sessionId, request)
      return { action: 'finish', reason, remaining, operationId: last?.operationId ?? null }
    }
    const before = request && this.carriedIn(sessionId, request)
    const costBefore = before ? before.costMicros : 0
    if (request && run.turnId !== null && costBefore !== null) {
      const costMicros = costBefore + costSince(run.calls, request.callsSince)
      records.noteCost(sessionId, request.id, { turnId: run.turnId, costMicros })
    }
    if (run.stop.aborted || (request && this.isReplaced(sessionId, request))) {
      return finish('stopped')
    }
    if (!judged || !journal || !request) {
      return finish('unavailable')
    }
    const since = Math.max(request.askedAt, run.messageTakenAt ?? 0)
    const failures = judged.failures.filter((failure) => firstSeen(failure) >= since)
    if (failures.length === 0) {
      const pending = judged.checklist.items.some(({ status }) => status === 'pending')
      return finish(pending ? 'waiting' : 'nothing-failed')
    }
    const isSpent = () => this.allowance(sessionId, request).remaining === 0
    if (isSpent()) {
      return finish('spent')
    }
    const held = this.heldBack(journal, request, run)
    if (held) {
      return finish(held)
    }
    const keys = failures.map(failureKey)
    const tried = new Set([
      ...records.corrections(sessionId).flatMap((claim) => claim.failures),
      ...(before?.failures ?? [])
    ])
    if (keys.every((key) => tried.has(key))) {
      return finish('unchanged')
    }
    if (costBefore === null) {
      return finish('cost-unknown')
    }
    const budget = {
      workMs: this.limits.workedMs - request.workedMs - (before?.workedMs ?? 0),
      costMicros: this.limits.costMicros - costBefore - costSince(run.calls, request.callsSince)
    }
    if (budget.workMs <= 0) {
      return finish('time-limit')
    }
    if (budget.costMicros <= 0) {
      return finish('cost-limit')
    }
    const message = correctionRequestText(
      failures,
      (recordId) => recordedOutput(journal, recordId),
      directory,
      this.openEvidence(sessionId, journal, judged)
    )
    const refusal = spending?.refusal(sessionId)
    if (refusal) {
      return finish(refusal)
    }
    const claim = records.claimCorrection(
      sessionId,
      {
        requestId: request.id,
        source: run.source,
        checks: failures.map(({ check }) => check.id),
        failures: keys
      },
      this.limits.perRequest - (before?.corrections ?? 0)
    )
    return claim
      ? {
          action: 'correct',
          operationId: claim.operationId,
          remaining: this.allowance(sessionId, request).remaining,
          message,
          budget
        }
      : finish(isSpent() ? 'spent' : 'unavailable')
  }

  /** What the chat's newest request has used, in this chat and in those it was begun in. */
  spent(sessionId: string): SpentAllowance | null {
    const journal = this.deps.journal(sessionId)
    const request = journal && this.request(sessionId, journal)
    if (!request) {
      return null
    }
    const { records } = this.deps
    const before = this.carriedIn(sessionId, request)
    const own = records.corrections(sessionId).filter(({ requestId }) => requestId === request.id)
    const noted = records.notedCost(sessionId, request.id)
    return {
      corrections: own.length + (before?.corrections ?? 0),
      workedMs: request.workedMs + (before?.workedMs ?? 0),
      // Noted as a run ends, so a turn that was cut off since leaves the sum unknown.
      costMicros: noted?.turnId === request.turn.turnId ? noted.costMicros : null,
      failures: [
        ...new Set([...own.flatMap(({ failures }) => failures), ...(before?.failures ?? [])])
      ]
    }
  }

  /** How many automatic corrections a request that used `spent` may still get. */
  left(spent: SpentAllowance): number {
    const isOver =
      spent.costMicros === null ||
      spent.costMicros >= this.limits.costMicros ||
      spent.workedMs >= this.limits.workedMs
    return isOver ? 0 : Math.max(0, this.limits.perRequest - spent.corrections)
  }

  /** Whether another chat went on with the request since its correction was claimed, or whoever pays
   *  for the chat now says no. */
  isWithdrawn(sessionId: string, requestId: string): boolean {
    const { replacedRequest, spending } = this.deps
    return replacedRequest?.(sessionId) === requestId || !!spending?.refusal(sessionId)
  }

  /** Whether this says more about the claim than was known. */
  settle(sessionId: string, operationId: string, state: CorrectionProgress): boolean {
    return this.deps.records.settleCorrection(sessionId, operationId, state)
  }

  /** `checklist` with how its request's correction went, or as `whileRunning` until its turn ends.
   *  The request is the one that `turnItemId` worked on, or the newest. */
  withOutcome(
    sessionId: string,
    checklist: VerificationChecklist,
    turnItemId: string | null = null
  ): VerificationChecklist {
    const journal = this.deps.journal(sessionId)
    const newest = journal && this.request(sessionId, journal)
    const own = journal && this.request(sessionId, journalAtTurnEnd(journal, turnItemId))
    // A later turn of the same request is its correction at work.
    const request = own?.id === newest?.id ? newest : own
    if (!request) {
      return checklist
    }
    if (request.turn.state === 'running') {
      return this.whileRunning(sessionId, checklist)
    }
    const { records } = this.deps
    const { last, remaining } = this.allowance(sessionId, request)
    const correction = correctionOutcome({
      claim: last,
      withheld: records.withheldCorrection(sessionId, request.id),
      remaining,
      interrupted: request.turn.state === 'interrupted',
      items: checklist.items
    })
    return correction ? saidBeside(checklist, { correction }) : checklist
  }

  /** `checklist` for a reader in the middle of a turn, who must not take a correction for done. */
  whileRunning(sessionId: string, checklist: VerificationChecklist): VerificationChecklist {
    const claim = this.underWay(sessionId)
    return claim ? duringCorrection(checklist, claim) : checklist
  }

  /** The correction the agent may still work on; null once its turn has ended. */
  underWay(sessionId: string): StoredCorrection | null {
    const journal = this.deps.journal(sessionId)
    const request = journal && this.request(sessionId, journal)
    const { last } = this.allowance(sessionId, request)
    return request?.turn.state === 'running' &&
      (last?.state === 'claimed' || last?.state === 'started')
      ? last
      : null
  }

  /** What the correction may know beside its failures. It never decides whether one starts. */
  private openEvidence(
    sessionId: string,
    journal: CheckPlanJournal,
    { checklist }: JudgedChecks<StoredCheck>
  ): OpenEvidence {
    const reported = reportedSoFar(journal, this.deps.records.correctionIds(sessionId))
    return {
      items: checklist.items,
      reported,
      warnings: claimWarnings({ id: null, reported }, checklist.items)
    }
  }

  private allowance(sessionId: string, request: UserRequest | null) {
    const used = this.deps.records
      .corrections(sessionId)
      .filter(({ requestId }) => requestId === request?.id)
    const spent = used.length + ((request && this.carriedIn(sessionId, request)?.corrections) ?? 0)
    return {
      last: used.at(-1) ?? null,
      remaining: request ? Math.max(0, this.limits.perRequest - spent) : 0
    }
  }

  /** Only the first request of a chat can have been begun in another one. */
  private carriedIn(sessionId: string, request: UserRequest): SpentAllowance | null {
    return request.isFirst ? this.deps.records.carriedIn(sessionId) : null
  }

  private isReplaced(sessionId: string, request: UserRequest): boolean {
    return this.deps.replacedRequest?.(sessionId) === request.id
  }

  private request(sessionId: string, journal: JournalRows): UserRequest | null {
    return latestUserRequest(
      journal,
      this.deps.records.correctionIds(sessionId),
      this.deps.now?.() ?? Date.now()
    )
  }

  /** What a person did comes before any correction. */
  private heldBack(
    journal: CheckPlanJournal,
    { turn }: UserRequest,
    run: CorrectionRun
  ): NoCorrectionReason | null {
    if (run.turnId === null && turn.state === 'running') {
      return 'busy'
    }
    const ended =
      run.turnId === null
        ? turn.state === 'interrupted'
        : turn.turnId !== run.turnId || turn.state !== 'running'
    if (ended) {
      return 'stopped'
    }
    return run.messageWaiting() || waitingForPerson(journal) ? 'message-waiting' : null
  }
}

/** Resolves with `work`, or with null as soon as `stop` aborts. */
function unlessStopped<T>(work: Promise<T>, stop: AbortSignal): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const leave = (): void => resolve(null)
    stop.addEventListener('abort', leave, { once: true })
    if (stop.aborted) {
      leave()
    }
    work.then(resolve, reject).finally(() => stop.removeEventListener('abort', leave))
  })
}

/** What the run behind a stored result printed. */
export function recordedOutput(journal: CheckPlanJournal, recordId: string): string | undefined {
  const [itemId = ''] = recordId.split('#')
  const call = journal.itemBody(itemId)
  return call?.kind === 'tool-call' ? call.output?.head : undefined
}
