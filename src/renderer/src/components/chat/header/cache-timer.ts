import type { AgentSessionContextUsage } from '../../../../../shared/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../../shared/agent-session-turn-record'

const WARNING_MS = 60_000

/** Cached prompt tokens a turn's responses used, or null when it records no cache facts. */
function cachedTokens(facts: AgentSessionContextUsage | undefined): number | null {
  if (facts?.promptCache) {
    return facts.promptCache.tokens
  }
  // older hosts write the cache only inside the estimate, which a `/context` report later replaces
  const used = facts?.used
  return used?.kind === 'estimate'
    ? used.usage.cacheReadInputTokens + used.usage.cacheCreationInputTokens
    : null
}

/**
 * Milliseconds left on the prompt cache of the session's own agent (subagent turns are skipped), counted
 * `ttlMs` from the end of the newest turn that reached the model, or null when there is nothing to count:
 * not Claude, a turn still running, no such turn since the latest harness switch, no cached tokens, or the
 * cache has expired.
 */
export function cacheMsRemaining(
  items: readonly AgentJournalRenderItem[],
  sessionAgent: string,
  now: number,
  ttlMs: number
): number | null {
  if (sessionAgent !== 'claude' || ttlMs <= 0) {
    return null
  }
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.body.kind === 'switch') {
      return null
    }
    if (item?.agentId !== undefined || item?.parentAgentId !== undefined) {
      continue
    }
    const turn = readAgentJournalTurn(item?.body)
    if (!turn) {
      continue
    }
    if (turn.completedAt === undefined) {
      return null
    }
    const cached = cachedTokens(turn.contextUsage)
    if (cached === null) {
      // a turn that never reached the model, such as a local command, leaves the earlier cache running
      continue
    }
    const left = turn.completedAt + ttlMs - now
    return cached > 0 && left > 0 ? left : null
  }
  return null
}

/** "4:07" for the time left; the timer shows it in the header. */
export function formatCacheClock(leftMs: number): string {
  const seconds = Math.max(0, Math.ceil(leftMs / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** The last minute is drawn as a warning. */
export function cacheExpiresSoon(leftMs: number): boolean {
  return leftMs <= WARNING_MS
}
