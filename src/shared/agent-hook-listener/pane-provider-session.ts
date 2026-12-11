import type { AgentHookSource } from '../agent-hook-relay'
import { readAgentEffortLevel } from '../agent-effort-level'
import {
  extractAgentProviderSession,
  readPathFromKeys,
  type AgentProviderSessionMetadata
} from '../agent-session-resume'
import { readFirstString } from './interactive-tool'
import type { HookListenerState } from './listener-state'
import { isGrokSubagentEvent } from './providers/grok-tool-fields'
import { readFirstTranscriptRecord } from './transcript-reader'
import { readString } from './tool-input-preview'

/** Hooks that name the pane's own Hermes session; tool and review hooks may come from a helper. */
function isHermesRootSessionEvent(eventName: unknown): boolean {
  return (
    eventName === 'on_session_start' ||
    eventName === 'on_session_reset' ||
    eventName === 'pre_llm_call'
  )
}

/** Agents whose helper sessions share the pane: resume identity comes only from root evidence, while
 *  status admission still compares whichever session a hook names. */
export function hasSeparateHookSessionAdmission(
  source: string | undefined
): source is 'hermes' | 'antigravity' {
  return source === 'hermes' || source === 'antigravity'
}

/** The session id a hook names for itself, for comparing owners; never a resume identity. */
export function readHookStatusAdmissionSession(
  source: AgentHookSource,
  hookPayload: Record<string, unknown>
): string | undefined {
  return hasSeparateHookSessionAdmission(source)
    ? extractAgentProviderSession(source, hookPayload)?.id
    : undefined
}

/** The provider session a hook names for its pane; child agents' hooks never name their own. */
export function readPaneProviderSession(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  eventName?: unknown
): AgentProviderSessionMetadata | null {
  if (
    source === 'copilot' &&
    readFirstString(hookPayload, ['agent_id', 'agentId', 'parent_agent_id', 'parentAgentId'])
  ) {
    return null
  }
  if (source === 'codex' && readString(hookPayload, 'agent_id')) {
    return null
  }
  // A Grok child's session id is its own; the only child row it emits restates the pane's session.
  if (source === 'grok' && isGrokSubagentEvent(hookPayload)) {
    const previous = state.lastStatusByPaneKey.get(paneKey)
    return previous?.source === 'grok' ? (previous.providerSession ?? null) : null
  }
  if (
    source === 'hermes' &&
    (!isHermesRootSessionEvent(eventName) ||
      typeof hookPayload.platform !== 'string' ||
      !['cli', 'tui', 'desktop', 'acp'].includes(hookPayload.platform))
  ) {
    return null
  }
  const providerSession = extractAgentProviderSession(source, hookPayload)
  if (!providerSession) {
    return null
  }
  if (source === 'droid') {
    const workers = state.droidWorkersByPaneKey.get(paneKey)
    const previous = state.lastStatusByPaneKey.get(paneKey)
    const owner = previous?.source === 'droid' ? previous.providerSession : undefined
    if (workers && owner && workers.rootId === owner.id && providerSession.id !== owner.id) {
      if (workers.sessionIds.has(providerSession.id)) {
        return owner
      }
      const path = readPathFromKeys(hookPayload, ['transcript_path', 'transcriptPath'])
      const origin = path?.endsWith('.jsonl') ? readFirstTranscriptRecord(path) : undefined
      // Droid records the calling session only in the origin record.
      if (
        typeof origin === 'object' &&
        origin !== null &&
        'callingSessionId' in origin &&
        typeof origin.callingSessionId === 'string' &&
        (origin.callingSessionId === owner.id || workers.sessionIds.has(origin.callingSessionId))
      ) {
        if (workers.sessionIds.size >= 64) {
          const oldest = workers.sessionIds.values().next().value
          if (oldest) {
            workers.sessionIds.delete(oldest)
          }
        }
        workers.sessionIds.add(providerSession.id)
        return owner
      }
    }
  }
  if (source === 'antigravity') {
    const transcriptPath = readPathFromKeys(hookPayload, ['transcriptPath', 'transcript_path'])
    const origin = transcriptPath ? readFirstTranscriptRecord(transcriptPath) : undefined
    if (
      typeof origin !== 'object' ||
      origin === null ||
      !('source' in origin) ||
      origin.source !== 'USER_EXPLICIT' ||
      !('type' in origin) ||
      origin.type !== 'USER_INPUT'
    ) {
      return null
    }
  }
  const continued = continuedProviderSession(
    state,
    source,
    paneKey,
    providerSession.id,
    hookPayload
  )
  const cwd = readAgentCwd(source, hookPayload, continued)
  const effort = readClaudeEffort(source, hookPayload, continued)
  return {
    ...providerSession,
    ...(cwd ? { cwd } : {}),
    ...(effort ? { effort } : {})
  }
}

/** The pane's previous session when this hook continues it; /clear and compact restart Claude in the same process. */
function continuedProviderSession(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  sessionId: string,
  hookPayload: Record<string, unknown>
): AgentProviderSessionMetadata | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  const continues =
    previous?.providerSession?.id === sessionId ||
    (source === 'claude' &&
      hookPayload.hook_event_name === 'SessionStart' &&
      (hookPayload.source === 'clear' || hookPayload.source === 'compact'))
  return previous?.source === source && continues ? previous.providerSession : undefined
}

/** The folder the pane's agent started in. Only Claude/Codex hooks are known to report it (Cursor's cwd is a shell command's). */
function readAgentCwd(
  source: AgentHookSource,
  hookPayload: Record<string, unknown>,
  continued: AgentProviderSessionMetadata | undefined
): string | undefined {
  if (source !== 'claude' && source !== 'codex') {
    return undefined
  }
  // Claude's hook cwd follows its Bash tool's `cd`.
  return continued?.cwd ?? readPathFromKeys(hookPayload, ['cwd'])
}

/** Claude 2.1.133+ reports `effort.level` on tool and Stop hooks only, so other events keep the last one. */
function readClaudeEffort(
  source: AgentHookSource,
  hookPayload: Record<string, unknown>,
  continued: AgentProviderSessionMetadata | undefined
): string | undefined {
  if (source !== 'claude') {
    return undefined
  }
  const effort = hookPayload.effort
  // Why skip subagents: their hooks name the parent session but report the subagent's own effort.
  const reported =
    typeof effort === 'object' &&
    effort !== null &&
    'level' in effort &&
    !readString(hookPayload, 'agent_id')
      ? readAgentEffortLevel(effort.level)
      : undefined
  return reported ?? continued?.effort
}
