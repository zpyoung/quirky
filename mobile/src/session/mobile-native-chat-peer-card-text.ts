import type { AgentJournalPeerCardItem } from '../../../src/shared/consult/consult-journal-items'
import { tuiAgentDisplayName } from '../../../src/shared/tui-agent-display-names'

/** "3.1k tokens", plus the cost when the harness reported one; null when nothing was reported. */
export function peerUsageText(usage: AgentJournalPeerCardItem['usage']): string | null {
  if (usage === null) {
    return null
  }
  const total = usage.inputTokens + usage.outputTokens
  const tokens = total >= 1000 ? `${Math.round(total / 100) / 10}k tokens` : `${total} tokens`
  if (usage.costUsd === null) {
    return tokens
  }
  const cost = `$${usage.costUsd.toFixed(2)}`
  return `${tokens} · ${usage.costQuality === 'estimated' ? `${cost} est.` : cost}`
}

/** Why a peer failed, in the card's words. */
export function peerFailureText(failure: NonNullable<AgentJournalPeerCardItem['failure']>): string {
  switch (failure.reason) {
    case 'rate-limited':
      return failure.resetsAt === null
        ? 'Rate limited'
        : `Rate limited, resets ${new Date(failure.resetsAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit'
          })}`
    case 'crashed':
      return 'Crashed'
    case 'timed-out':
      return 'Timed out'
    case 'context-limit':
      return 'Hit its context limit. Start fresh to give it a clean session.'
    case 'unavailable':
      return 'Not available on this host'
    case 'stopped':
      return 'Stopped'
  }
}

/** The exact model id, effort and harness version, as far as the harness reported them (SC-15). */
export function peerProvenanceText(peer: AgentJournalPeerCardItem['peer']): string {
  const harness = tuiAgentDisplayName(peer.agent) ?? peer.agent
  return [
    peer.model,
    peer.effort === null ? null : `effort ${peer.effort}`,
    peer.harnessVersion === null ? harness : `${harness} ${peer.harnessVersion}`
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
}
