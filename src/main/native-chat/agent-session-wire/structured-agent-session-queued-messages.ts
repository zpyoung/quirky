// Mid-turn queueing: the accept decision that turns a send into a host-held
// draft, the serialized drain that converts one draft into an ordinary
// submission when the session stops owing work, and the published draft list.
//
// Drafts are never owed work: they feed no reducer, no working status, no
// teardown and no idle sweep. The drain re-reads every gate inside its own
// serialized step, so there is no loop state to disagree with the journal.

import { randomUUID } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionSendResult,
  type AgentSessionWireRefusal
} from '../../../shared/agent-session-wire'
import { createStructuredAgentSessionOperationId } from '../../../shared/structured-agent-session-mutation'
import { agentSessionSendBodyFingerprint } from '../../../shared/structured-agent-session-send-mutation'
import { queuedSendAnswer } from './structured-agent-session-queued-send-answer'
import { structuredAgentSessionSendBlock } from './structured-agent-session-send-preparation'
import { queuedMessagesPublishedBytesRefusal } from './structured-agent-session-queued-published-bytes'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { queueBatchBodyEligible } from '../../../shared/agent-session-queue-batch'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  contextStructuredAgentSessionCurrentWork,
  type StructuredAgentSessionCurrentWork
} from './structured-agent-session-current-work'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'
import { QueuedMessageNotConsumableError } from '../agent-session-journal/queued-message-consume-error'
import type { QueuedMessageRow } from '../agent-session-journal/queued-message-table'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import {
  structuredAgentSessionHostInstance,
  structuredQueuePauses
} from './structured-agent-session-queued-pause'
import { nextSendableQueuedCard } from '../agent-session-journal/queued-message-pause'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'
import { agentSessionAttachmentExpiredRefusal } from './structured-agent-session-turns'
import { isAgentSessionAttachmentExpiredError } from '../agent-session-attachments/agent-session-attachment-claims'
import {
  captureStructuredExecutionOptions,
  queuedCardForLiveAgent
} from './structured-agent-session-execution-options'
import type { StructuredAgentRegistry } from './structured-agent-registry'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import type { JournalSubmissionInput } from '../agent-session-journal/journal-store-contracts'
import type { QueuedHarnessSwitchResult } from '../harness-switch/harness-switch-operation'
import {
  combinedQueueBody,
  nextQueuedExecutionGroup
} from './structured-agent-session-queue-groups'

/** Waiting, not held on its own, and not positioned behind a returned card or a
 *  card the queue's pause holds: the queue never reorders. The admission rule
 *  (§accept) and the drain's selection both read it; only the drain's (`automatic`) stops at a
 *  card being edited, so an edited card still counts as backlog a new send queues behind. */
function oldestActionableQueuedMessage(
  journal: Pick<AgentSessionJournal, 'queuedMessages'>,
  automatic: boolean
): QueuedMessageRow | null {
  const rows = journal.queuedMessages.list()
  // Nothing waiting costs no pause derivation: this runs on every journal publish.
  if (!rows.some((row) => row.state === 'waiting')) {
    return null
  }
  const edited = automatic ? journal.queuedMessages.editLeases.heldIds(rows) : undefined
  return nextSendableQueuedCard(structuredQueuePauses(journal), rows, edited)
}

/**
 * Why the queue is not sending right now — ONE decision for admission, the
 * drain step and Send-now, so the lists cannot drift. Each caller's override
 * policy sits next to its use:
 *
 *   admission: `blocked` refuses (the immediate path's own refusal); any other
 *     hold, or an actionable backlog, queues the send as a draft.
 *   drain step: any hold returns early; whatever clears it publishes or
 *     commits, which re-derives.
 *   Send-now: overrides only `working` (plus FIFO order and the stored hold),
 *     never for a command card while a turn runs; `blocked` and `prompt` refuse
 *     readably.
 *
 * `blocked` is whatever refuses any send (an uncertain rewind, a cleared source);
 * the rest are waits. A /compact is a queued message and then a turn,
 * so it holds the queue as `working`; an older build's compaction record belongs
 * to a child this host no longer runs and holds nothing. Host-local vocabulary —
 * never on the wire.
 */
export type StructuredQueueHold = 'blocked' | 'working' | 'prompt'

/** What the queue's gate reads: the record, and the host's projection of current work
 *  (`structuredAgentSessionCurrentWork`), so an ended generation's leftovers hold nothing. */
export type StructuredQueueGateInput = {
  record: AgentSessionRecord | null
  work: StructuredAgentSessionCurrentWork
}

export function structuredQueueHold(input: StructuredQueueGateInput): StructuredQueueHold | null {
  // Whatever refuses any send refuses the queue too: an uncertain rewind or a source a
  // clear superseded. One rule, the immediate path's own.
  if (structuredAgentSessionSendBlock(input.record)) {
    return 'blocked'
  }
  // `prompt` outranks `working`: it is the one wait Send-now may not override,
  // so a prompt raised mid-turn must not read as merely `working`.
  if (input.work.hasActionablePrompt()) {
    return 'prompt'
  }
  return input.work.working() ? 'working' : null
}

/** The card the drain sends next, or null while anything holds the queue: the drain's own pick
 *  through the one gate, so a client told this reads what the drain acts on. Live facts only; the
 *  backlog is never a gate, so a lone draft drains. */
export function nextStructuredQueuedMessage(
  input: StructuredQueueGateInput & { journal: AgentSessionJournal }
): QueuedMessageRow | null {
  const next = oldestActionableQueuedMessage(input.journal, true)
  // The gate's cheap `working` first: publication asks on every streamed frame, and the gate's
  // prompt check walks the whole fold.
  if (next === null || input.work.working()) {
    return null
  }
  return structuredQueueHold(input) === null ? next : null
}

/**
 * Whether a `queue-if-active` send becomes a draft: any queue hold short of
 * `blocked`, or an actionable draft already exists (FIFO backlog — an
 * ADMISSION rule only, never a drain gate). A lone returned card, or a paused
 * queue, does not trap a new send: the user acting now wins, and that send's
 * turn starting is what lifts the pause — Quirky's own queue policy, a stated
 * deviation from held-head backlog counting.
 */
export function shouldQueueStructuredAgentSessionSend(
  input: StructuredQueueGateInput & { journal: AgentSessionJournal; unattended?: boolean }
): boolean {
  const hold = structuredQueueHold(input)
  if (hold === 'blocked') {
    // The immediate path's own refusal (`structuredAgentSessionSendBlock`)
    // answers; queueing behind a fence would strand the draft.
    return false
  }
  if (hold !== null) {
    return true
  }
  return (
    oldestActionableQueuedMessage(input.journal, false) !== null ||
    (input.unattended === true &&
      input.journal.queuedMessages.pauses().some(({ reason }) => reason === 'failed'))
  )
}

/**
 * The accept branch: a capable send while the session is working (or behind an
 * actionable backlog) becomes a draft instead of a submission. Returns null for
 * the immediate path — an incapable client, a replayed id the journal already
 * answers, or an idle session.
 */
export async function maybeQueueStructuredAgentSessionSend(
  context: {
    deps: {
      store: { getRecord: (sessionId: string) => AgentSessionRecord | null }
      queuedHarnessSwitch?: unknown
    }
  },
  ctx: Pick<
    AgentSessionTurnContext,
    | 'sessionId'
    | 'journal'
    | 'fence'
    | 'operationReceipt'
    | 'currentWork'
    | 'agents'
    | 'agent'
    | 'persistedOptions'
  >,
  params: {
    envelope: { clientOperationId: string }
    body: AgentJournalMessageItem
    delivery?: 'queue-if-active'
    queuedAgent?: StructuredAgentId
    queuedImageCards?: boolean
    options?: Readonly<Record<string, string>>
    /** A person's send at a chat surface: every attachment it names must still be stored. */
    userSend?: true
    /** A person's message the host sends for them. */
    personsMessage?: true
    beforeRun?: () => void
  }
): Promise<
  | { ok: true; value: AgentSessionSendResult }
  | { ok: false; refusal: AgentSessionWireRefusal }
  | null
> {
  const clientMessageId = params.envelope.clientOperationId
  if (
    (!params.queuedAgent && params.delivery !== 'queue-if-active') ||
    (params.queuedImageCards === false &&
      params.body.blocks.some((block) => block.type === 'image-ref'))
  ) {
    return params.queuedAgent
      ? {
          ok: false,
          refusal: {
            code: 'agent_session_operation_invalid',
            message: 'Update the app to queue this image for another agent.'
          }
        }
      : null
  }
  // Asked again with no ledger answer: a send this host queued answers as its replay would —
  // its hand-off goes out under a fresh id, so no submission under this id guards it.
  const queuedBefore = queuedSendAnswer(ctx.journal, clientMessageId)
  if (queuedBefore) {
    return { ok: true, value: queuedBefore }
  }
  // A recorded direct submission under this id replays through today's path.
  if (ctx.journal.submissions().some((entry) => entry.clientMessageId === clientMessageId)) {
    return null
  }
  if (
    !params.queuedAgent &&
    !shouldQueueStructuredAgentSessionSend({
      journal: ctx.journal,
      record: context.deps.store.getRecord(ctx.sessionId),
      unattended: params.body.from?.kind === 'agent',
      work: contextStructuredAgentSessionCurrentWork(ctx)
    })
  ) {
    return null
  }
  const refusal = queuedMessagesPublishedBytesRefusal(
    ctx.journal,
    params.body,
    params.userSend === true || params.personsMessage === true
  )
  if (refusal) {
    return { ok: false, refusal }
  }
  const agent =
    params.queuedAgent ??
    (context.deps.queuedHarnessSwitch && queueBatchBodyEligible(params.body)
      ? ctx.agent
      : undefined)
  const captured = captureStructuredExecutionOptions(
    agent && agent !== ctx.agent
      ? {
          agents: ctx.agents,
          agent,
          persistedOptions: context.deps.store
            .getRecord(ctx.sessionId)
            ?.dormantSegments?.findLast((segment) => segment.provider === agent)?.options
        }
      : ctx,
    params.options
  )
  if ('refusal' in captured) {
    return { ok: false, refusal: captured.refusal }
  }
  params.beforeRun?.()
  // The insert notifies through the journal's commit listener: publication and
  // the drain re-derive with no call here to forget.
  let row: QueuedMessageRow
  try {
    row = await ctx.journal.queuedMessages.insert(
      {
        messageId: clientMessageId,
        body: params.body,
        // In the session that will send it: the reducer aliases the provider's echo by exactly this.
        fingerprint: agentSessionSendBodyFingerprint(ctx.sessionId, params.body),
        hostInstance: structuredAgentSessionHostInstance(),
        // Applied when the card goes out, to the turn it starts.
        options: captured.options,
        optionsAgent: agent ?? ctx.agent,
        ...(agent ? { agent } : {}),
        ...(params.userSend ? { requireAttachments: true } : {})
      },
      ctx.operationReceipt
    )
  } catch (error) {
    if (isAgentSessionAttachmentExpiredError(error)) {
      return agentSessionAttachmentExpiredRefusal()
    }
    throw error
  }
  return {
    ok: true,
    value: {
      clientMessageId,
      queued: { messageId: row.messageId, position: row.position, state: row.state }
    }
  }
}

export type QueuedMessageDrainDeps = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  getRecord: (sessionId: string) => AgentSessionRecord | null
  agents: () => StructuredAgentRegistry
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  conversationFence: (sessionId: string) => number
  /** The host's projection of the chat's current work (`structuredAgentSessionCurrentWork`). */
  currentWork: (sessionId: string) => StructuredAgentSessionCurrentWork | null
  /** The consumed submission is ordinary #22821 work from here on. */
  wakeDelivery: (sessionId: string) => void
  switchTarget: (
    sessionId: string,
    journal: AgentSessionJournal,
    agent: StructuredAgentId,
    stillNext: () => boolean
  ) => Promise<QueuedHarnessSwitchResult>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  logger: StructuredAgentSessionLogger
}

/**
 * The serialized drain. Woken by every journal commit (turn, submission, prompt,
 * command and Stop settlements are all commits), by draft mutations, by the
 * conversation opening, and by a generation ending, which may write nothing
 * (`StructuredAgentSessionClientDelivery.publishGenerationEnded`); each step
 * re-derives everything and consumes at most one draft — the consumed submission
 * then owes work, which gates the next.
 */
export class StructuredAgentSessionQueuedMessageDrain {
  private readonly scheduled = new Set<string>()
  private readonly dirty = new Set<string>()
  private disposed = false

  constructor(private readonly deps: QueuedMessageDrainDeps) {}

  /** Quit, with delivery: a hand-off made now could only be settled by the next process, so a
   *  quit leaves the cards exactly as a crash does. Read by the step at its start, and again
   *  right before it appends, since quit can land while it awaits. */
  dispose(): void {
    this.disposed = true
  }

  schedule(sessionId: string): void {
    const journal = this.disposed ? undefined : this.deps.sessions.get(sessionId)?.journal
    if (!journal) {
      return
    }
    // Cheap pre-check so token streams do not pay a serialized step per delta.
    // Skipping while working is safe: whatever ends the work is a commit or a generation's end,
    // and each schedules again; the step re-reads every gate.
    try {
      if (
        !journal.queuedMessages.settlementOwed() &&
        (oldestActionableQueuedMessage(journal, true) === null ||
          this.deps.currentWork(sessionId)?.working() !== false)
      ) {
        return
      }
    } catch {
      // The handle is opening or closing; the next commit re-schedules.
      return
    }
    if (this.scheduled.has(sessionId)) {
      this.dirty.add(sessionId)
      return
    }
    this.scheduled.add(sessionId)
    void this.run(sessionId)
      .catch((error: unknown) => {
        this.deps.logger.warn('draining queued messages failed', {
          scope: 'queued-drain',
          sessionId,
          error
        })
      })
      .finally(() => {
        this.scheduled.delete(sessionId)
        if (this.dirty.delete(sessionId)) {
          this.schedule(sessionId)
        }
      })
  }

  private async run(sessionId: string): Promise<void> {
    const candidate = await this.deps.serialize(sessionId, () => this.step(sessionId))
    if (!candidate) {
      return
    }
    const { journal, row, agent } = candidate
    const stillNext = () =>
      this.deps.sessions.get(sessionId)?.journal === journal &&
      this.next(sessionId, journal) === row
    const result = await this.deps.switchTarget(sessionId, journal, agent, stillNext)
    if (result.status === 'refused') {
      await this.deps.serialize(sessionId, async () => {
        const current = this.deps.sessions.get(sessionId)?.journal
        const next = current && this.next(sessionId, current)
        if (
          current &&
          next?.messageId === row.messageId &&
          next.fingerprint === row.fingerprint &&
          this.deps.getRecord(sessionId)?.provider !== row.agent
        ) {
          await current.queuedMessages.returnUnsent(next, result.reason)
        }
      })
    } else if (result.status !== 'wait') {
      this.dirty.add(sessionId)
    }
  }

  private next(sessionId: string, journal: AgentSessionJournal): QueuedMessageRow | null {
    const work = this.deps.currentWork(sessionId)
    return !this.disposed && work
      ? nextStructuredQueuedMessage({ journal, record: this.deps.getRecord(sessionId), work })
      : null
  }

  private async step(
    sessionId: string
  ): Promise<
    { journal: AgentSessionJournal; row: QueuedMessageRow; agent: StructuredAgentId } | undefined
  > {
    const session = this.deps.sessions.get(sessionId)
    if (this.disposed || !session) {
      return
    }
    const journal = session.journal
    if (journal.queuedMessages.settlementOwed() || journal.queuedMessages.deliveredByEchoOwed()) {
      // A live per-row hook was skipped; heal now, before a draft sends, rather than at reopen.
      await journal.queuedMessages.settleOwed().catch((error: unknown) => {
        this.deps.logger.warn('settling owed queued-message bookkeeping failed', {
          scope: 'queued-settle-owed',
          sessionId,
          error
        })
      })
    }
    const fence = this.deps.conversationFence(sessionId)
    // Whatever clears a hold publishes or commits, which re-derives this step.
    const next = this.next(sessionId, journal)
    if (!next) {
      return
    }
    const record = this.deps.getRecord(sessionId)
    if (next.agent && next.agent !== record?.provider) {
      return { journal, row: next, agent: next.agent }
    }
    const submissionId = createStructuredAgentSessionOperationId(randomUUID)
    const queue = journal.queuedMessages
    const rows = queue.list()
    const group = next.batchGroup
      ? nextQueuedExecutionGroup(rows, next, queue.editLeases.heldIds(rows))
      : [next]
    const body = combinedQueueBody(group)
    if (!body) {
      await queue.returnUnsent(next, 'This group exceeds the limits for one message.')
      return
    }
    const card = record
      ? queuedCardForLiveAgent(
          {
            agents: this.deps.agents(),
            agent: record.provider,
            persistedOptions: record.options
          },
          next
        )
      : { row: next }
    if ('refusal' in card) {
      await queue.returnUnsent(next, card.refusal.message)
      return
    }
    const { options } = card.row
    const hostInstance = structuredAgentSessionHostInstance()
    const receipt = this.deps.submissionReceipt?.(sessionId)
    const input: JournalSubmissionInput = {
      clientMessageId: submissionId,
      origin: 'host',
      payloadFingerprint:
        group.length === 1 ? next.fingerprint : agentSessionSendBodyFingerprint(sessionId, body),
      body,
      ...(options ? { options } : {}),
      fence,
      handoverRecorded: true
    }
    try {
      await (group.length > 1
        ? journal.appendQueueBatch(input, group, null, hostInstance, receipt, true)
        : journal.appendSubmission(
            input,
            {
              messageId: next.messageId,
              expect: 'waiting',
              settledByOp: null,
              hostInstance,
              yieldsToPause: true
            },
            receipt
          ))
    } catch (error) {
      if (error instanceof QueuedMessageNotConsumableError) {
        // Lost a race with a Send-now, a Delete or a Stop; their transition stands.
        return
      }
      if (next.batchGroup) {
        // A failed Send-all group must block the groups that follow it.
        await queue.returnUnsent(next, 'Could not send this group.').catch(() => {})
        throw error
      }
      // Pre-consume failure: the draft stays waiting, held with the marker on
      // the card (a stored fact, so it survives eviction and restart). The
      // hold's own commit notification publishes it. An explicit Send retries;
      // no automatic retry loop.
      await journal.queuedMessages
        .hold({ messageIds: [next.messageId], reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED })
        .catch(() => {})
      throw error
    }
    this.deps.wakeDelivery(sessionId)
    return undefined
  }
}
