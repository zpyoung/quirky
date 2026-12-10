import {
  agentSessionCompactionStatus,
  readAgentSessionCompactionTokens,
  type AgentSessionCompactionTokens
} from '../../shared/agent-session-compaction'
import { agentSessionFailureFact, providerDiagnostic } from '../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '../../shared/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import { isRootClaudeFrame } from './claude-turn-opening'

export function readClaudeCompactionTokens(
  frame: Record<string, unknown>
): AgentSessionCompactionTokens | undefined {
  const live = claudeRecord(frame.compact_metadata)
  const saved = claudeRecord(frame.compactMetadata)
  return readAgentSessionCompactionTokens(
    live?.pre_tokens ?? saved?.preTokens,
    live?.post_tokens ?? saved?.postTokens
  )
}

type FailedCompaction = {
  turnId: string
  identity: AgentJournalItemIdentity
  reason: string | null
  observedAt: number
}

export class ClaudeCompactionNotices {
  private failed: FailedCompaction | null = null

  constructor(
    private readonly turn: ClaudeOpenTurn,
    private readonly sink: StructuredAgentSessionEventSink
  ) {}

  observe(frame: Record<string, unknown>, observedAt: number): boolean {
    if (frame.type !== 'system') {
      return false
    }
    const boundary = frame.subtype === 'compact_boundary'
    if (
      (!boundary && frame.compact_result !== 'failed') ||
      !isRootClaudeFrame(frame) ||
      this.turn.command
    ) {
      return boundary
    }
    const sessionId = claudeText(frame.session_id)
    const uuid = claudeText(frame.uuid)
    const identity = sessionId && uuid ? { provider: 'claude' as const, sessionId, uuid } : null
    if (boundary) {
      this.failed = null
      this.sink.setActivity?.(null)
      if (identity) {
        this.sink.appendItem(
          identity,
          agentSessionCompactionStatus(readClaudeCompactionTokens(frame)),
          {
            turnScope: this.turn.turnScope,
            observedAt,
            lifecycle: true
          }
        )
        this.sink.publish()
      }
    } else if (identity && this.turn.id) {
      this.failed = {
        turnId: this.turn.id,
        identity,
        reason: claudeText(frame.compact_error),
        observedAt
      }
    }
    return boundary
  }

  /** A skipped attempt or user Stop is not a failed turn. Wait for the root result. */
  settle(outcome: string | undefined): void {
    const failed = this.failed
    this.failed = null
    if (!failed || failed.turnId !== this.turn.id || outcome !== 'failure') {
      return
    }
    const detail = failed.reason ? providerDiagnostic(failed.reason, 'person') : undefined
    this.sink.appendItem(
      failed.identity,
      {
        kind: 'status',
        ...agentSessionFailureWords(agentSessionFailureFact('compactionFailed', { detail }), {
          surface: 'row',
          agentName: 'Claude'
        }),
        tone: 'error'
      },
      { turnScope: this.turn.turnScope, observedAt: failed.observedAt, lifecycle: true }
    )
  }
}
