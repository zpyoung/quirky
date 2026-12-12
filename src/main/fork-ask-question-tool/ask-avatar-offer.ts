import { AVATAR_FLOOR_REQUEST_ID_PREFIX } from '../../shared/avatar/avatar-types'
import { isTerminalAskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  DECISION_REQUEST_ID_PREFIX,
  ESCALATION_REQUEST_ID_PREFIX
} from '../../shared/fork-workstreams/workstream-decision-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { offerToAvatar, resolveAvatarItem } from '../avatar/avatar-offer'
import { askHoldKey, askOfferInput } from '../avatar/avatar-offer-inputs'
import { BOT_ASK_REQUEST_ID_PREFIX } from '../bots/bot-asks'
import { botWorkerAsks, routeBotWorkerAsk } from '../bots/bot-worker-ask-binding'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { askEndResolution } from '../needs-you/sources/approval'
import { isApprovalRequestId } from '../runtime/approvals/approval-gate'

/**
 * Asks that never become an `ask` item: approvals are recorded as `approval` items by their own
 * source, avatar floor holds are the avatar's own questions, and workstream decisions and
 * escalations are offered by the workstream supervisor under their own kinds.
 */
export function isOfferableAskRequestId(requestId: string): boolean {
  return !(
    isApprovalRequestId(requestId) ||
    requestId.startsWith(AVATAR_FLOOR_REQUEST_ID_PREFIX) ||
    requestId.startsWith(`${DECISION_REQUEST_ID_PREFIX}:`) ||
    requestId.startsWith(`${ESCALATION_REQUEST_ID_PREFIX}:`)
  )
}

/**
 * Offers each ask an agent raises on this host to the avatar hold as it surfaces (a hand-off ask
 * is the coordinator's to answer, so it is not offered), and resolves its
 * item, with how the ask ended, when it ends anywhere. A held ask is skipped by the renderer's escalation timer through
 * its hold key; one the hold later delivers directly is notified from main.
 */
export function offerAsksToAvatar(
  registry: { onAskChanged(listener: (event: AskRegistryEvent) => void): () => void },
  requestIdOf: (askId: string) => string | null,
  sourceSessionIdFor?: (askId: string) => string | undefined
): () => void {
  return registry.onAskChanged((event) => {
    if (isTerminalAskStatus(event.status)) {
      const holdKey = askHoldKey(LOCAL_EXECUTION_HOST_ID, event.askId)
      botWorkerAsks()?.ended(holdKey)
      const ledger = getNeedsYouLedger()
      if (ledger) {
        ledger.resolve(holdKey, { ...askEndResolution(event, 'ask'), at: Date.now() })
      } else {
        resolveAvatarItem(holdKey)
      }
      return
    }
    if (event.status !== 'registered' || event.spec === undefined || event.origin === 'handoff') {
      return
    }
    const requestId = requestIdOf(event.askId)
    if (requestId === null || !isOfferableAskRequestId(requestId)) {
      return
    }
    const botItemId = requestId.startsWith(BOT_ASK_REQUEST_ID_PREFIX)
      ? requestId.slice(BOT_ASK_REQUEST_ID_PREFIX.length, requestId.lastIndexOf(':'))
      : undefined
    const input = askOfferInput({
      hostId: LOCAL_EXECUTION_HOST_ID,
      askId: event.askId,
      spec: event.spec,
      worktreeId: event.worktreeId ?? null,
      paneKey: event.paneKey,
      ...(botItemId ? { botItemId } : {})
    })
    if (botItemId) {
      offerToAvatar({
        ...input,
        source: { ...input.source, ...botWorkerAsks()?.origin(botItemId) }
      })
      return
    }
    const routed = routeBotWorkerAsk(input, {
      hostId: LOCAL_EXECUTION_HOST_ID,
      paneKey: event.paneKey,
      sessionId: sourceSessionIdFor?.(event.askId),
      canSettle: event.spec.questions.length === 1
    })
    if (routed !== null) {
      offerToAvatar(routed)
    }
  })
}
