import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import { spelledProviderTimelineItemKey } from './provider-timeline-item-key'
import type { AgentJournalPlainStatusItem } from './agent-session-journal-types'

export const AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION = 'compaction-skipped'
export const AGENT_SESSION_COMPACTION_DONE_TEXT = 'Context compacted'

/** Providers may report either size independently. */
export type AgentSessionCompactionTokens = {
  tokensBefore?: number
  tokensAfter?: number
}

function positiveTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function readAgentSessionCompactionTokens(
  before: unknown,
  after: unknown
): AgentSessionCompactionTokens | undefined {
  const tokensBefore = positiveTokenCount(before)
  const tokensAfter = positiveTokenCount(after)
  if (tokensBefore === undefined && tokensAfter === undefined) {
    return undefined
  }
  return {
    ...(tokensBefore === undefined ? {} : { tokensBefore }),
    ...(tokensAfter === undefined ? {} : { tokensAfter })
  }
}

export function agentSessionCompactionStatus(
  compaction?: AgentSessionCompactionTokens
): AgentJournalPlainStatusItem {
  return {
    kind: 'status',
    presentation: 'compaction',
    text: AGENT_SESSION_COMPACTION_DONE_TEXT,
    ...(compaction ? { compaction } : {})
  }
}

let tokenNumber: Intl.NumberFormat | undefined

type CompactionTokenLabel =
  | { kind: 'change'; before: string; after: string }
  | { kind: 'before' | 'after'; count: string }

function formatTokens(tokens: number): string {
  tokenNumber ??= new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 1
  })
  return tokenNumber.format(tokens)
}

export function describeCompactionTokens(
  compaction?: AgentSessionCompactionTokens
): CompactionTokenLabel | undefined {
  const before = positiveTokenCount(compaction?.tokensBefore)
  const after = positiveTokenCount(compaction?.tokensAfter)
  if (before !== undefined && after !== undefined) {
    return { kind: 'change', before: formatTokens(before), after: formatTokens(after) }
  }
  if (before !== undefined) {
    return { kind: 'before', count: formatTokens(before) }
  }
  return after === undefined ? undefined : { kind: 'after', count: formatTokens(after) }
}

/** Older OMP outcomes carried their meaning in the host's reserved item identity. */
export function isAgentSessionLegacyCompactionResult(itemId: string): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'legacy' &&
    identity.agent === 'omp' &&
    spelledProviderTimelineItemKey(identity.recordId)?.startsWith('compaction%3Acompact%3A') ===
      true
  )
}
