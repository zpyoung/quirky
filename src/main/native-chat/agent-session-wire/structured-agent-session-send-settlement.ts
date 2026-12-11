import type {
  AgentJournalCursor,
  AgentJournalSubmission
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionSendResult } from '../../../shared/agent-session-wire'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session-queued-submission'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { isStructuredAgentSessionCommandTurnId } from '../../../shared/structured-agent-session-command-turn-identity'

/** What a settlement read needs: the journal's sends and position, and the live generation's
 *  running turn as the host's projection reads it (`structuredAgentSessionCurrentWork`), so a send
 *  never reads as waiting behind a command an ended generation left. */
export type SendSettlementJournal = Pick<
  AgentSessionJournal,
  'submissions' | 'cursor' | 'turnForSubmission'
> & {
  activeTurnId: () => string | null
}

type SettledSend = {
  cursor: AgentJournalCursor
  value: AgentSessionSendResult
}

type SendSettlement = SettledSend | 'pending' | 'missing'

/** What ends a wait: the provider's answer, the host handing the message over, or either that or
 *  the message waiting behind a running command, which hands nothing over until it ends. */
export type SendSettlementPoint =
  | 'answered'
  | 'handed-over'
  | 'handed-over-or-behind-command'
  | 'turn-id'

export type SendSettlementWaitOptions = {
  signal?: AbortSignal
  /** How long to observe; unanswered by then resolves undefined. */
  budgetMs?: number
  until?: SendSettlementPoint
  /** The epoch that admitted a public send, not a replacement journal. */
  epoch?: string
}

type SendSettlementWaiter = {
  clientMessageId: string
  until: SendSettlementPoint
  epoch?: string
  resolve: (result: SettledSend | undefined) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  onAbort?: () => void
}

// Known legacy clients abandon the RPC after 15s without cancelling its socket dispatch.
const SEND_SETTLEMENT_WAIT_TIMEOUT_MS = 30_000
/** Long enough for a cold provider start; a longer one replays through the same wait. */
export const STRUCTURED_AGENT_SESSION_START_WAIT_MS = 120_000
/** Time a public send waits for its own turn, never a provider completion. */
export const STRUCTURED_AGENT_SESSION_SEND_TURN_WAIT_MS = 3_000
const MAX_SEND_SETTLEMENT_WAITERS_PER_SESSION = 64
const MAX_SEND_SETTLEMENT_WAITERS = 1_024

function settledSend(
  journal: SendSettlementJournal,
  clientMessageId: string,
  { until, epoch }: { until: SendSettlementPoint; epoch?: string },
  submission: AgentJournalSubmission | undefined,
  final = false
): SendSettlement {
  if (epoch !== undefined && journal.cursor().epoch !== epoch) {
    return 'missing'
  }
  if (!submission) {
    return 'missing'
  }
  if (until === 'turn-id') {
    const turn =
      submission.dispatchState === 'accepted' ? journal.turnForSubmission(clientMessageId) : null
    const queuedMessageId =
      submission.keptAsQueuedMessageId ??
      (isQueuedAgentJournalSubmission(submission) ? clientMessageId : null)
    const canHaveTurn =
      submission.dispatchState === 'pending' || submission.dispatchState === 'accepted'
    return !final &&
      turn === null &&
      canHaveTurn &&
      !(queuedMessageId !== null && journal.activeTurnId() !== null)
      ? 'pending'
      : {
          cursor: journal.cursor(),
          value: { clientMessageId, submission, turnId: null, queuedMessageId, ...turn }
        }
  }
  const waiting =
    until === 'answered'
      ? submission.dispatchState === 'pending'
      : isQueuedAgentJournalSubmission(submission) &&
        !(until === 'handed-over-or-behind-command' && runningCommand(journal))
  return waiting ? 'pending' : { cursor: journal.cursor(), value: { clientMessageId, submission } }
}

function runningCommand(journal: SendSettlementJournal): boolean {
  const turnId = journal.activeTurnId()
  return turnId !== null && isStructuredAgentSessionCommandTurnId(turnId)
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('agent session send settlement wait aborted')
}

/** Best-effort settlement observation for clients that predate admitted pending replies. */
export class StructuredAgentSessionSendSettlement {
  private readonly waiters = new Map<string, Set<SendSettlementWaiter>>()
  private waiterCount = 0

  constructor(
    private readonly journalFor: (
      sessionId: string,
      until: SendSettlementPoint
    ) => SendSettlementJournal | null
  ) {}

  wait = (
    sessionId: string,
    clientMessageId: string,
    options: SendSettlementWaitOptions = {}
  ): Promise<SettledSend | undefined> => {
    const { signal } = options
    const until = options.until ?? 'answered'
    if (signal?.aborted) {
      return Promise.reject(abortError(signal))
    }
    const observation = { until, ...(options.epoch === undefined ? {} : { epoch: options.epoch }) }
    const read = (final = false): SendSettlement => {
      const journal = this.journalFor(sessionId, until)
      return journal
        ? settledSend(
            journal,
            clientMessageId,
            observation,
            journal.submissions().find((entry) => entry.clientMessageId === clientMessageId),
            final
          )
        : 'missing'
    }
    const immediate = read()
    if (immediate === 'missing') {
      if (until === 'turn-id') {
        return Promise.resolve(undefined)
      }
      return Promise.reject(new Error('agent session send disappeared before settlement'))
    }
    if (immediate !== 'pending') {
      return Promise.resolve(immediate)
    }
    const existingSession = this.waiters.get(sessionId)
    if (
      this.waiterCount >= MAX_SEND_SETTLEMENT_WAITERS ||
      (existingSession?.size ?? 0) >= MAX_SEND_SETTLEMENT_WAITERS_PER_SESSION
    ) {
      const result = until === 'turn-id' ? read(true) : 'pending'
      return Promise.resolve(typeof result === 'string' ? undefined : result)
    }
    return new Promise((resolve, reject) => {
      const waiter: SendSettlementWaiter = {
        clientMessageId,
        ...observation,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.remove(sessionId, waiter)
          const result = until === 'turn-id' ? read(true) : 'pending'
          resolve(typeof result === 'string' ? undefined : result)
        }, options.budgetMs ?? SEND_SETTLEMENT_WAIT_TIMEOUT_MS)
      }
      waiter.timer.unref?.()
      const session = existingSession ?? new Set<SendSettlementWaiter>()
      session.add(waiter)
      this.waiters.set(sessionId, session)
      this.waiterCount += 1
      if (signal) {
        const onAbort = (): void => {
          this.remove(sessionId, waiter)
          reject(abortError(signal))
        }
        waiter.signal = signal
        waiter.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          onAbort()
        }
      }
    })
  }

  publish(sessionId: string, journal: SendSettlementJournal): void {
    const waiters = this.waiters.get(sessionId)
    if (!waiters) {
      return
    }
    const submissions = new Map(
      journal.submissions().map((submission) => [submission.clientMessageId, submission])
    )
    for (const waiter of waiters) {
      const result = settledSend(
        journal,
        waiter.clientMessageId,
        waiter,
        submissions.get(waiter.clientMessageId)
      )
      if (result !== 'pending') {
        this.remove(sessionId, waiter)
        if (result === 'missing') {
          if (waiter.until === 'turn-id') {
            waiter.resolve(undefined)
          } else {
            waiter.reject(new Error('agent session send disappeared before settlement'))
          }
        } else {
          waiter.resolve(result)
        }
      }
    }
  }

  closeSession(sessionId: string): void {
    const waiters = this.waiters.get(sessionId)
    if (!waiters) {
      return
    }
    for (const waiter of waiters) {
      this.remove(sessionId, waiter)
      waiter.resolve(undefined)
    }
  }

  closeAll(): void {
    for (const sessionId of this.waiters.keys()) {
      this.closeSession(sessionId)
    }
  }

  private remove(sessionId: string, waiter: SendSettlementWaiter): void {
    clearTimeout(waiter.timer)
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
    const session = this.waiters.get(sessionId)
    if (session?.delete(waiter)) {
      this.waiterCount -= 1
    }
    if (session?.size === 0) {
      this.waiters.delete(sessionId)
    }
  }
}
