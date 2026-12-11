import { useMemo } from 'react'
import type { AgentSessionRewindResult } from '../../../../shared/agent-session-rewind'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  useStructuredAgentSessionHostCapabilityState,
  useStructuredAgentSessionHostRecoversRewindOnSend
} from '@/runtime/structured-agent-session-host-capability'
import { AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import {
  readStructuredAgentSessionRewindCheckpoint,
  undoStructuredAgentSessionRewindFiles
} from '@/runtime/structured-agent-session-client'
import type { StructuredAgentSessionWrite } from './use-structured-agent-session-mutate'
import {
  useNativeChatRewind,
  type NativeChatRewindHost,
  type RewindInput
} from './use-native-chat-rewind'

/** The rewind a structured session's user rows offer, sent through the session's own writes. */
export function useStructuredAgentSessionRewind(
  args: Omit<RewindInput, keyof NativeChatRewindHost | 'send' | 'canUndoRewind'> &
    NativeChatRewindHost & { target: RuntimeClientTarget; write: StructuredAgentSessionWrite }
) {
  const {
    blocked,
    composerScopeKey,
    contextFloor,
    fileRewindBlockedReason,
    hostBlockedReason,
    isVisible,
    onMessageReturned,
    sessionId,
    state,
    target,
    write
  } = args
  // An in-doubt rewind returns the prompt for the next send to settle; only a host that settles it
  // on a send may offer one. Unknown hides it, as unresolved support does.
  const support = useStructuredAgentSessionHostRecoversRewindOnSend(target)
    ? args.support
    : undefined
  const canUndoRewind =
    useStructuredAgentSessionHostCapabilityState(
      support?.supported === true ? target : null,
      AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY
    ) === 'supported'
  const input = useMemo<RewindInput>(
    () => ({
      sessionId,
      composerScopeKey,
      contextFloor,
      onMessageReturned,
      isVisible,
      fileRewindBlockedReason,
      canUndoRewind,
      hostBlockedReason: hostBlockedReason ?? undefined,
      state,
      support,
      blocked,
      send: (fields) =>
        write<AgentSessionRewindResult>('agentSession.rewind', 'agentSession.rewind', fields),
      checkFiles: (itemId, signal) =>
        readStructuredAgentSessionRewindCheckpoint(target, sessionId, itemId, signal),
      undoFiles: () => undoStructuredAgentSessionRewindFiles(target, sessionId)
    }),
    [
      blocked,
      composerScopeKey,
      contextFloor,
      fileRewindBlockedReason,
      canUndoRewind,
      hostBlockedReason,
      isVisible,
      onMessageReturned,
      sessionId,
      state,
      support,
      target,
      write
    ]
  )
  return useNativeChatRewind(input)
}
