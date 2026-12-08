import { holdKeyOf } from '../../../shared/avatar/avatar-hold-keys'
import type { NotificationDispatchRequest } from '../../../shared/notification-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import type { NeedsYouItem } from '../../../shared/needs-you/needs-you-types'
import { getWorkstreamDecisions } from '../../fork-workstreams/workstream-decisions'
import { permissionItemForPane } from './permission'
import { readHostLedger, type NeedsYouLedgerReader } from './ledger-port'

const ASK_NOTIFICATION_PREFIX = 'ask-pending-'

/** The blocking item an alert is about: what delivery keys the alert on, and what a phone opens. */
export type LedgerAlertIdentity = { holdKey: string; itemId: string }

function identityOf(item: NeedsYouItem): LedgerAlertIdentity {
  return { holdKey: item.holdKey, itemId: item.id }
}

function decisionHoldKeysForAsk(askId: string): string[] {
  try {
    const owner = getWorkstreamDecisions().asks.ownerOf(askId)
    return owner ? [holdKeyOf({ kind: 'workstream-decision', ...owner })] : []
  } catch {
    return []
  }
}

/** Hold keys an ask's own alert can be about: the ask itself, its approval, or the decision or escalation it carries. */
function holdKeysForAsk(askId: string): string[] {
  return [
    holdKeyOf({ kind: 'ask', hostId: LOCAL_EXECUTION_HOST_ID, askId }),
    holdKeyOf({ kind: 'approval', hostId: LOCAL_EXECUTION_HOST_ID, askId }),
    holdKeyOf({ kind: 'workstream-escalation', askId }),
    ...decisionHoldKeysForAsk(askId)
  ]
}

/**
 * The open blocking item a notification request is about, or null when it is about none (an
 * update, a test, a batch of several decisions). Delivery keys the alert on the item's hold key,
 * so the desktop banner and the phone push dedupe to one alert per item, and the push carries the
 * item id so the phone can open it.
 */
export function ledgerIdentityForAlert(
  request: NotificationDispatchRequest,
  ledger: NeedsYouLedgerReader = readHostLedger
): LedgerAlertIdentity | null {
  const items =
    ledger()
      ?.snapshot()
      .filter((item) => item.group === 'blocking') ?? []
  const byHoldKey = (holdKeys: readonly string[]): LedgerAlertIdentity | null => {
    const item = items.find((candidate) => holdKeys.includes(candidate.holdKey))
    return item ? identityOf(item) : null
  }
  if (request.holdKey !== undefined) {
    return byHoldKey([request.holdKey])
  }
  if (
    request.source === 'pending-ask' &&
    request.notificationId?.startsWith(ASK_NOTIFICATION_PREFIX)
  ) {
    return byHoldKey(holdKeysForAsk(request.notificationId.slice(ASK_NOTIFICATION_PREFIX.length)))
  }
  if (request.source !== 'agent-task-complete') {
    return null
  }
  const cause = request.structuredOrigin?.cause
  if (request.structuredOrigin && cause?.kind === 'prompt') {
    return byHoldKey([
      holdKeyOf({
        kind: 'chat-prompt',
        sessionId: request.structuredOrigin.sessionId,
        promptId: cause.promptId
      })
    ])
  }
  if (
    request.paneKey !== undefined &&
    request.surface !== 'agent-session' &&
    (request.agentState === 'blocked' || request.agentState === 'waiting')
  ) {
    const item = permissionItemForPane(request.paneKey)
    return item ? identityOf(item) : null
  }
  return null
}

/** The open item of a chat prompt, for the push the host raises at the commit that asked it. */
export function chatPromptIdentity(
  sessionId: string,
  promptId: string,
  ledger: NeedsYouLedgerReader = readHostLedger
): LedgerAlertIdentity | null {
  const holdKey = holdKeyOf({ kind: 'chat-prompt', sessionId, promptId })
  const item = ledger()
    ?.snapshot()
    .find((candidate) => candidate.holdKey === holdKey)
  return item ? identityOf(item) : null
}

/** The open permission item of a terminal agent's pane, for the push the host raises when it starts waiting. */
export function permissionIdentityForPane(paneKey: string): LedgerAlertIdentity | null {
  const item = permissionItemForPane(paneKey)
  return item ? identityOf(item) : null
}
