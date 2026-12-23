/**
 * The one way Quirky sends a message into an agent on another agent's behalf.
 *
 * Built only from the paths a user's own message already takes: a structured chat gets
 * `host.send` (the composer's `sendStructuredAgentSessionTurn`, queue decision included) with the
 * composer's own envelope builder, and the host's own settlement waiter; a terminal gets
 * `sendTerminalAgentPrompt`. Callers keep their own reading of the outcome; what they share is the
 * send and the wait.
 */

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../shared/agent-session-journal-types'
import {
  agentSessionSendSubmission,
  type AgentSessionQueuedSendReceipt
} from '../../../shared/agent-session-wire'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session-wire-refusals'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../shared/orchestration-timing-budgets'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-host'
import { dispatchPreambleSendOptions, type DispatchPreambleSendOptions } from './preamble'
import { AVATAR_MESSAGE_HEADER } from '../../../shared/avatar/avatar-agent-contract'
import {
  endAvatarChatReportWait,
  waitForAvatarChatReport
} from '../../avatar/avatar-chat-follow-up'

/**
 * `now` hands the message over at once, joining a running turn as a steer. `queue` asks a busy chat
 * to hold it as a draft its queue sends when the turn ends, as the composer does with queueing on.
 */
export type AgentTurnDelivery = 'queue' | 'now'

/** What a structured send reads of the host. */
export type StructuredAgentTurnHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'waitForSendSettlement'
>

export type StructuredSessionTurn = {
  /** Carries its sender as `from`, which the chat shows and no fingerprint covers. */
  body: AgentJournalMessageItem
  /** Reused on a retry, so the host replays its recorded answer instead of sending twice. */
  operationId: string
  expectedRuntimeFence: number
  delivery: AgentTurnDelivery
  personsMessage?: true
  /** Host-local admission for an automated send. */
  beforeRun?: () => void
}

export type StructuredSessionTurnSend = {
  kind: 'structured-session'
  host: StructuredAgentTurnHost
  sessionId: string
  /** Scopes the host's operation ledger, so one sender's sends cannot exhaust another's budget. */
  callerKey: string
  turn: StructuredSessionTurn
  /** Return at durable admission; the caller will observe the turn separately. */
  admissionOnly?: true
  /** The caller's own readiness budget for the agent to take the message, its start included;
   *  the orchestration readiness timeout by default. */
  budgetMs?: number
}

/**
 * What the typed text is, which decides how it is typed. A dispatch preamble leads with the
 * coordinator's task line; no other kind of message may borrow that.
 */
export type TerminalTurnPurpose = 'dispatch-preamble'

/** A terminal has one write: whether a mid-turn prompt waits is the agent TUI's own behaviour. */
export type TerminalTurn = {
  purpose: TerminalTurnPurpose
  body: string
  /** The request id the write's receipt is correlated on. */
  operationId: string
}

/** Method syntax on purpose: the runtime's own signature takes the wider write options. */
type TerminalAgentTurnRuntime<TReceipt> = {
  sendTerminalAgentPrompt(
    handle: string,
    prompt: string,
    options: DispatchPreambleSendOptions
  ): Promise<TReceipt>
}

export type TerminalTurnSend<TReceipt> = {
  kind: 'terminal'
  runtime: TerminalAgentTurnRuntime<TReceipt>
  handle: string
  turn: TerminalTurn
  /** Runs before each PTY write; throwing refuses it (`createWorkerBriefWriteGuard`). */
  beforeWrite?: DispatchPreambleSendOptions['beforeWrite']
}

/**
 * `sent` carries the submission as it settled, or as first answered when the wait ran out; it is
 * undefined when the host answered with no submission at all, which proves neither outcome.
 * `queued` carries the draft as the host reported it; a replayed id may report it already settled.
 */
export type StructuredSessionTurnOutcome =
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'queued'; clientMessageId: string; queued: AgentSessionQueuedSendReceipt }
  | { kind: 'sent'; clientMessageId: string; submission: AgentJournalSubmission | undefined }

/** Why a structured send wasn't taken, as stable codes a log may carry: the host's refusal code
 *  and typed reason, or the kind of the agent's rejection, never its words. Null when it was taken
 *  or is still settling. */
export function structuredTurnNotTaken(outcome: StructuredSessionTurnOutcome): string | null {
  if (outcome.kind === 'refused') {
    const details: unknown = outcome.refusal.details
    const reason: unknown =
      typeof details === 'object' && details !== null ? Reflect.get(details, 'reason') : undefined
    return typeof reason === 'string'
      ? `refused:${outcome.refusal.code}:${reason}`
      : `refused:${outcome.refusal.code}`
  }
  if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    return `rejected:${outcome.submission.rejection?.kind ?? 'unclassified'}`
  }
  return null
}

export function sendAgentTurn(
  send: StructuredSessionTurnSend
): Promise<StructuredSessionTurnOutcome>
export function sendAgentTurn<TReceipt>(send: TerminalTurnSend<TReceipt>): Promise<TReceipt>
export function sendAgentTurn<TReceipt>(
  send: StructuredSessionTurnSend | TerminalTurnSend<TReceipt>
): Promise<StructuredSessionTurnOutcome | TReceipt> {
  switch (send.kind) {
    case 'structured-session':
      return sendStructuredSessionTurn(send)
    case 'terminal':
      // Not async: the caller awaits the runtime's own promise.
      return send.runtime.sendTerminalAgentPrompt(send.handle, send.turn.body, {
        ...terminalTurnOptions(send.turn),
        ...(send.beforeWrite ? { beforeWrite: send.beforeWrite } : {})
      })
  }
}

function terminalTurnOptions(turn: TerminalTurn): DispatchPreambleSendOptions {
  switch (turn.purpose) {
    case 'dispatch-preamble':
      return dispatchPreambleSendOptions(turn.operationId)
  }
}

async function sendStructuredSessionTurn(
  send: StructuredSessionTurnSend
): Promise<StructuredSessionTurnOutcome> {
  const { turn } = send
  const message = structuredAgentSessionMessageSendMutation({
    sessionId: send.sessionId,
    clientOperationId: turn.operationId,
    expectedRuntimeFence: turn.expectedRuntimeFence,
    body: turn.body,
    delivery: turn.delivery === 'queue' ? 'queue-if-active' : undefined
  })
  const first = turn.body.blocks[0]
  const reportWait =
    send.callerKey === 'avatar-agent-message' &&
    first?.type === 'text' &&
    first.text.startsWith(`${AVATAR_MESSAGE_HEADER}\n`)
      ? waitForAvatarChatReport(send.sessionId, turn.operationId, Date.now())
      : null
  const result = await send.host
    .send(
      { callerKey: send.callerKey },
      {
        ...message,
        ...(turn.personsMessage ? { personsMessage: true as const } : {}),
        ...(turn.beforeRun ? { beforeRun: turn.beforeRun } : {})
      }
    )
    .catch((error: unknown) => {
      if (reportWait !== null) {
        endAvatarChatReportWait(reportWait)
      }
      throw error
    })
  if (!result.ok) {
    if (reportWait !== null) {
      endAvatarChatReportWait(reportWait)
    }
    return { kind: 'refused', refusal: result.refusal }
  }
  const { clientMessageId } = result.value
  if (reportWait !== null) {
    reportWait.messageId = clientMessageId
  }
  if ('queued' in result.value) {
    if (reportWait !== null) {
      if (result.value.queued.state === 'returned' || result.value.queued.state === 'withdrawn') {
        endAvatarChatReportWait(reportWait)
      } else {
        reportWait.queuedMessageId = result.value.queued.messageId
      }
    }
    return { kind: 'queued', clientMessageId, queued: result.value.queued }
  }
  // Accepted is not delivered: the agent may still be starting. One budget, the caller's, covers
  // the start and the answer; a start that outlasts it leaves the message held for the agent, and
  // the answer `pending`, which the caller reports as a turn start nobody observed yet.
  const answered = agentSessionSendSubmission(result.value)
  if (send.admissionOnly || answered?.dispatchState !== 'pending') {
    if (reportWait !== null && answered?.dispatchState === 'rejected') {
      endAvatarChatReportWait(reportWait)
    }
    return { kind: 'sent', clientMessageId, submission: answered }
  }
  // The submission's own id: a replayed `queue` turn whose draft went out answers with the
  // hand-off, which the queue sent under a fresh id.
  const settled = await send.host
    .waitForSendSettlement(send.sessionId, answered.clientMessageId, {
      budgetMs: send.budgetMs ?? ORCHESTRATION_READINESS_TIMEOUT_MS
    })
    .catch(() => undefined)
  const submission = agentSessionSendSubmission(settled?.value) ?? answered
  if (reportWait !== null && submission.dispatchState === 'rejected') {
    endAvatarChatReportWait(reportWait)
  }
  return {
    kind: 'sent',
    clientMessageId,
    submission
  }
}
