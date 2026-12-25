import type { QuirkydTerminalCensus } from '../../shared/quirkyd-terminal-census'

/** Why quirkyd must not stop yet: unlike daemon terminals, a chat's agent cannot outlive it. */
export function quirkydWorkingChatsBlocker({
  workingChats
}: Pick<QuirkydTerminalCensus, 'workingChats'>): {
  verdict: 'live' | 'unverifiable'
  reason: string
} | null {
  if (workingChats === null) {
    return {
      verdict: 'unverifiable',
      reason:
        'The server could not tell whether chats are working on this host, and stopping it would ' +
        'cut them off. Try again later.'
    }
  }
  // Absent from servers that predate the count.
  if (!workingChats) {
    return null
  }
  const one = workingChats === 1
  return {
    verdict: 'live',
    reason:
      `${workingChats} chat${one ? ' is' : 's are'} still working on this host. ` +
      `Stopping the server would cut ${one ? 'it' : 'them'} off. Let ${one ? 'it' : 'them'} ` +
      `finish or stop ${one ? 'it' : 'them'}, then try again.`
  }
}
