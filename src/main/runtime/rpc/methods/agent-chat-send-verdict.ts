import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../../shared/agent-session-turn-record'
import type {
  AgentWaitVerdict,
  ChatAgentSendReceipt
} from '../../../../shared/agent-send-wait-contract'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-store'

type SendJournal = Pick<
  AgentSessionJournal,
  | 'cursor'
  | 'queuedMessages'
  | 'submission'
  | 'canonicalItemId'
  | 'item'
  | 'visitItems'
  | 'visitItemsWithLinkage'
>

export function readAgentChatSendVerdict(
  journal: SendJournal,
  receipt: ChatAgentSendReceipt
): AgentWaitVerdict {
  const { epoch, operationId, fingerprint } = receipt.chat
  if (journal.cursor().epoch !== epoch) {
    return { status: 'fenced', reason: 'context_replaced' }
  }
  const original = journal.submission(operationId)
  const card = journal.queuedMessages.get(original?.keptAsQueuedMessageId ?? operationId)
  if (card) {
    if (card.fingerprint !== fingerprint) {
      return { status: 'unproven', reason: 'edited' }
    }
    if (card.state === 'withdrawn') {
      return { status: 'unproven', reason: 'removed' }
    }
    if (card.state === 'waiting' || card.state === 'returned') {
      return card.returnedRejection !== null || card.returnedReason !== null
        ? { status: 'refused', reason: 'rejected_before_turn' }
        : { status: 'timed_out', stage: 'queued' }
    }
  }
  const submission = card?.consumedAs ? journal.submission(card.consumedAs) : original
  if (!submission) {
    return { status: 'unproven', reason: 'admission_missing' }
  }
  if (submission.payloadFingerprint !== fingerprint) {
    return { status: 'unproven', reason: 'edited' }
  }
  const userItemId = journal.canonicalItemId(agentJournalSubmissionKey(submission.clientMessageId))
  const opened: {
    turn: AgentJournalTurnLifecycle | null
    turnItemId?: string
    ambiguous: boolean
  } = { turn: null, ambiguous: false }
  journal.visitItems((itemId, _sequence, body) => {
    const candidate = readAgentJournalTurn(body)
    if (candidate?.userItemId && journal.canonicalItemId(candidate.userItemId) === userItemId) {
      opened.ambiguous ||= opened.turn !== null
      opened.turn = candidate
      opened.turnItemId = itemId
    }
  })
  // The handover's scope only predicts the turn: a steer sent too late to fold opens its own.
  const messageScope = opened.turn ? undefined : journal.item(userItemId)?.turnScope
  const sharedTurnItemId = messageScope?.kind === 'turn' ? messageScope.turnItemId : undefined
  const sharedTurn = sharedTurnItemId
    ? readAgentJournalTurn(journal.item(sharedTurnItemId)?.body)
    : null
  const turn = opened.ambiguous ? null : (opened.turn ?? sharedTurn)
  const turnItemId = opened.turnItemId ?? sharedTurnItemId
  if (submission.dispatchState === 'rejected') {
    return {
      status: 'refused',
      reason: 'rejected_before_turn',
      ...(submission.reason ? { message: submission.reason } : {})
    }
  }
  if (submission.dispatchState === 'unknown') {
    return { status: 'unproven', reason: 'admission_unknown' }
  }
  if (!turn || !turnItemId) {
    return { status: 'timed_out', stage: 'submitted' }
  }
  const outcome = readAgentJournalTurnOutcome(turn)
  if (turn.state === 'running' || outcome === 'success') {
    let blockedOn: 'permission' | 'question' | undefined
    journal.visitItemsWithLinkage((_id, _sequence, body, linkage) => {
      if (
        linkage.turnScope?.kind === 'turn' &&
        linkage.turnScope.turnItemId === turnItemId &&
        (body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending'
      ) {
        blockedOn = body.kind === 'approval' ? 'permission' : 'question'
      }
    })
    if (turn.state === 'running' || blockedOn) {
      return { status: 'timed_out', stage: 'turn_running', ...(blockedOn ? { blockedOn } : {}) }
    }
  }
  if (sharedTurn && submission.dispatchState === 'pending') {
    return { status: 'timed_out', stage: 'submitted' }
  }
  if (outcome === 'success' || outcome === 'failure' || outcome === 'cancellation') {
    return { status: 'done', turn: sharedTurn ? 'shared' : 'own', outcome }
  }
  return { status: 'unproven', reason: outcome ?? 'turn_outcome_unknown' }
}
