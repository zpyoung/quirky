import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AGENT_MENTION_RUNTIME_CAPABILITY,
  type AgentMentionTarget
} from '../../../../../shared/agent-mention-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapability
} from '@/runtime/structured-agent-session-host-capability'
import { listAgentMentions } from '@/runtime/agent-mention-client'
import { isOwnAgent } from '../composer/composer-agent-mentions'
import { rememberAgentPillHandles } from '../composer/editor/pills'

export type AgentMentionDirectory = {
  /** The host serves `agentMention.*`. */
  supported: boolean
  /** Every agent the host lists, this chat included; empty until the first answer. */
  agents: readonly AgentMentionTarget[]
  /** This chat's own entry, once listed. */
  own: AgentMentionTarget | null
  /** Reads the list again; resolves to it, or to the last one when the read fails. */
  refresh(): Promise<readonly AgentMentionTarget[]>
}

const NONE: readonly AgentMentionTarget[] = []

/** The agents a ping from the chat `sessionId` can reach, read from its host while it serves them. */
export function useAgentMentionDirectory(
  target: RuntimeClientTarget,
  sessionId: string
): AgentMentionDirectory {
  const supported = useStructuredAgentSessionHostCapability(
    target,
    AGENT_MENTION_RUNTIME_CAPABILITY
  )
  const [agents, setAgents] = useState<readonly AgentMentionTarget[]>(NONE)
  const latest = useRef<readonly AgentMentionTarget[]>(NONE)
  const hostKey = structuredAgentSessionHostKey(target)
  const targetRef = useRef(target)
  targetRef.current = target
  const refresh = useCallback(async (): Promise<readonly AgentMentionTarget[]> => {
    if (!supported) {
      return NONE
    }
    try {
      const { agents: listed } = await listAgentMentions(targetRef.current)
      rememberAgentPillHandles(listed.map((agent) => agent.handle))
      latest.current = listed
      setAgents(listed)
      return listed
    } catch {
      return latest.current
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the host key names the target
  }, [supported, hostKey])
  useEffect(() => {
    latest.current = NONE
    setAgents(NONE)
    void refresh()
  }, [refresh])
  return {
    supported,
    agents: supported ? agents : NONE,
    own: (supported && agents.find((agent) => isOwnAgent(agent, sessionId))) || null,
    refresh
  }
}
