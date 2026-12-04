import type { AgentJournalPeerCardItem } from '../../../../../shared/consult/consult-journal-items'
import { adHocPeerKey, adHocPeerName } from '../../../../../shared/consult/consult-saved-peer'
import { translate } from '@/i18n/i18n'

/**
 * The key Retry, Stop and Start fresh name for a card's peer. A card an older host wrote carries
 * none; an ad hoc peer's key is rebuilt from its snapshot, and a saved peer's can't be, so null.
 */
export function peerCardPeerKey(
  card: Pick<AgentJournalPeerCardItem, 'peerKey' | 'peer'>
): string | null {
  if (card.peerKey !== undefined) {
    return card.peerKey
  }
  const { agent, model, name } = card.peer
  return name === adHocPeerName(agent, model) ? adHocPeerKey(agent, model) : null
}

/** "3.1k tokens", plus the cost when the harness reported one; null when nothing was reported. */
export function peerUsageText(usage: AgentJournalPeerCardItem['usage']): string | null {
  if (usage === null) {
    return null
  }
  const total = usage.inputTokens + usage.outputTokens
  const tokens =
    total >= 1000
      ? translate('components.chat.consult.usageThousands', '{{n}}k tokens', {
          n: Math.round(total / 100) / 10
        })
      : translate('components.chat.consult.usageTokens', '{{n}} tokens', { n: total })
  return usage.costUsd === null ? tokens : `${tokens} · $${usage.costUsd.toFixed(2)}`
}

/** The short model name the card header shows: the part after the last `/` or `:`. */
export function shortModelName(model: string): string {
  const cut = Math.max(model.lastIndexOf('/'), model.lastIndexOf(':'))
  return cut === -1 ? model : model.slice(cut + 1)
}

/** Why a peer failed, in the card's words. */
export function peerFailureText(failure: NonNullable<AgentJournalPeerCardItem['failure']>): string {
  switch (failure.reason) {
    case 'rate-limited':
      return failure.resetsAt === null
        ? translate('components.chat.consult.failRateLimited', 'Rate limited')
        : translate(
            'components.chat.consult.failRateLimitedUntil',
            'Rate limited, resets {{time}}',
            {
              time: new Date(failure.resetsAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit'
              })
            }
          )
    case 'crashed':
      return translate('components.chat.consult.failCrashed', 'Crashed')
    case 'timed-out':
      return translate('components.chat.consult.failTimedOut', 'Timed out')
    case 'context-limit':
      return translate(
        'components.chat.consult.failContextLimit',
        'Hit its context limit. Start fresh to give it a clean session.'
      )
    case 'unavailable':
      return translate('components.chat.consult.failUnavailable', 'Not available on this host')
    case 'stopped':
      return translate('components.chat.consult.failStopped', 'Stopped')
  }
}
