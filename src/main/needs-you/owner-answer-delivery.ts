import { parseHoldKey, PLUGIN_CONSENT_SOURCE_KIND } from '../../shared/avatar/avatar-hold-keys'
import type { OwnerAnswerDelivery } from '../../shared/avatar/avatar-types'
import type { NeedsYouAnswerDelivery, NeedsYouItem } from '../../shared/needs-you/needs-you-types'
import type { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import type { NeedsYouLedger } from './needs-you-ledger'

/** An answer that no longer waits keeps only which delivery it was. */
export function scrubbedOwnerAnswer(
  current: OwnerAnswerDelivery,
  state: Exclude<OwnerAnswerDelivery['state'], 'pending'>,
  at: number
): OwnerAnswerDelivery {
  return { state, deliveryId: current.deliveryId, at }
}

export function answerDeliveryOf(
  item: NeedsYouItem,
  read: () => OwnerAnswerDelivery | undefined
): NeedsYouAnswerDelivery | undefined {
  if (
    item.resolution?.by !== 'you' ||
    item.resolution.reason !== 'answered' ||
    item.group !== 'blocking' ||
    item.source.kind === PLUGIN_CONSENT_SOURCE_KIND ||
    parseHoldKey(item.holdKey)?.kind !== 'plugin-approval'
  ) {
    return undefined
  }
  const state = read()?.state
  if (state === 'pending' || state === 'acknowledged') {
    return state
  }
  return state === undefined || state === 'read' ? 'unconfirmed' : undefined
}

/** A store that cannot be written keeps what it has for a later start, and startup goes on. */
export function keepingOnFailedWrite(holdKey: string | null, write: () => void): void {
  try {
    write()
  } catch (error) {
    console.warn('[needs-you] an owner answer could not be updated', {
      holdKey,
      error: String(error)
    })
  }
}

/**
 * Makes the broker's answers the ledger's, after a restart or on first start: finishes each item
 * whose answer was accepted, queues that answer for its plugin again, and reopens items an older
 * release claimed without keeping the answer. Run before any plugin starts.
 */
export function restoreOwnerAnswers(
  ledger: NeedsYouLedger,
  broker: PluginOwnerApprovalBroker
): void {
  broker.useAnswerStore({
    settle: (deliveryIds, state) => ledger.settleOwnerAnswers(deliveryIds, state)
  })
  // the write that ends a card can fail after its answer was accepted, delivered and confirmed
  for (const { item, ownerAnswer } of ledger.ownerAnswers()) {
    if (ownerAnswer.state !== 'pending') {
      keepingOnFailedWrite(item.holdKey, () => ledger.resolveItem(item.id))
    }
  }
  for (const { item, ownerAnswer } of ledger.pendingOwnerAnswers()) {
    const key = parseHoldKey(item.holdKey)
    if (key?.kind !== 'plugin-approval') {
      continue
    }
    if (ledger.newestItemId(item.holdKey) !== item.id) {
      keepingOnFailedWrite(item.holdKey, () =>
        ledger.settleOwnerAnswers([ownerAnswer.deliveryId], 'superseded')
      )
      continue
    }
    keepingOnFailedWrite(item.holdKey, () => ledger.resolveItem(item.id))
    broker.restore(key, ownerAnswer)
  }
  keepingOnFailedWrite(null, () =>
    ledger.releaseUnprovenClaims((holdKey) => parseHoldKey(holdKey)?.kind === 'plugin-approval')
  )
}
