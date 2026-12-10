import { splitOpenCodeSqliteCandidate } from '../../../shared/opencode-sqlite-session-path'
import { buildBoundedSessionTranscript } from '@/lib/agent-session-fork-context'
import type { LaunchSource } from '../../../shared/agent-kind'
import type { TuiAgent } from '../../../shared/tui-agent'

import {
  buildAgentSessionTranscriptContext,
  composeAgentSessionContinuationPrompt,
  type AgentSessionContinuationContextMode
} from '../../../shared/agent-session-continuation-prompt'
export type { AgentSessionContinuationContextMode }

export type AgentSessionContinuationSource = {
  sourceAgent: TuiAgent | null
  capturedText: string
  sourceLabel?: string | null
  sourceTitle?: string | null
  sourceWorkingDirectory?: string | null
  transcriptPath?: string | null
  lastPrompt?: string | null
  lastAssistantMessage?: string | null
}

export type AgentSessionContinuationRequest = {
  source: AgentSessionContinuationSource
  worktreeId: string
  groupId?: string | null
  workspacePath: string
  initialCwd?: string | null
  launchSource: LaunchSource
}

export function hasFullAgentSessionContext(source: AgentSessionContinuationSource): boolean {
  return resolveAgentSessionContinuationTranscriptPath(source) !== null
}

export function resolveAgentSessionContinuationTranscriptPath(
  source: Pick<AgentSessionContinuationSource, 'sourceAgent' | 'transcriptPath'>
): string | null {
  const path = source.transcriptPath?.trim() || null
  if (!path) {
    return null
  }
  const agent = source.sourceAgent
  if (
    (agent === 'opencode' || agent === 'opencode2') &&
    splitOpenCodeSqliteCandidate(path, agent)
  ) {
    return null
  }
  return path
}

export function buildAgentSessionContinuationPrompt(
  source: AgentSessionContinuationSource,
  mode: AgentSessionContinuationContextMode
): string | null {
  const transcriptPath = resolveAgentSessionContinuationTranscriptPath(source)
  const capturedTranscript = transcriptPath
    ? null
    : buildBoundedSessionTranscript(source.capturedText)
  if (mode === 'full' && !transcriptPath) {
    return null
  }
  if (!transcriptPath && !capturedTranscript) {
    return null
  }

  return composeAgentSessionContinuationPrompt(
    source,
    buildAgentSessionTranscriptContext({
      mode,
      transcriptPath,
      capturedTranscript,
      captureLabel: 'recent terminal capture'
    })
  )
}
