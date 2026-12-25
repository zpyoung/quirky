import type { AgentJournalPeerCardItem } from '../../../../../shared/consult/consult-journal-items'
import { translate } from '@/i18n/i18n'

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
  if (usage.costUsd === null) {
    return tokens
  }
  const amount = `$${usage.costUsd.toFixed(2)}`
  const cost =
    usage.costQuality === 'estimated'
      ? translate('components.chat.consult.usageEstimatedCost', '{{cost}} est.', { cost: amount })
      : amount
  return `${tokens} · ${cost}`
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
