import { useCallback, useEffect, useSyncExternalStore } from 'react'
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

/** One host's list, shared by every chat header and composer reading it. */
type HostMentionDirectory = {
  target: RuntimeClientTarget
  agents: readonly AgentMentionTarget[]
  listeners: Set<() => void>
  issued: number
  applied: number
  stopFocusRefresh: (() => void) | null
}

const directories = new Map<string, HostMentionDirectory>()

function hostDirectory(hostKey: string, target: RuntimeClientTarget): HostMentionDirectory {
  let directory = directories.get(hostKey)
  if (!directory) {
    directory = {
      target,
      agents: NONE,
      listeners: new Set(),
      issued: 0,
      applied: 0,
      stopFocusRefresh: null
    }
    directories.set(hostKey, directory)
  }
  directory.target = target
  return directory
}

async function refreshHostDirectory(
  directory: HostMentionDirectory
): Promise<readonly AgentMentionTarget[]> {
  const read = ++directory.issued
  try {
    const { agents } = await listAgentMentions(directory.target)
    // an answer that lost a race to a later read would put back the handles a rename replaced
    if (read > directory.applied) {
      directory.applied = read
      directory.agents = agents
      rememberAgentPillHandles(agents.map((agent) => agent.handle))
      for (const listener of directory.listeners) {
        listener()
      }
    }
    return agents
  } catch {
    return directory.agents
  }
}

/** A rename from the CLI or another client sends no event here, so focus is when the list rereads. */
function subscribeHostDirectory(directory: HostMentionDirectory, listener: () => void): () => void {
  directory.listeners.add(listener)
  if (!directory.stopFocusRefresh) {
    const onFocus = (): void => void refreshHostDirectory(directory)
    window.addEventListener('focus', onFocus)
    directory.stopFocusRefresh = () => window.removeEventListener('focus', onFocus)
  }
  return () => {
    directory.listeners.delete(listener)
    if (directory.listeners.size === 0) {
      directory.stopFocusRefresh?.()
      directory.stopFocusRefresh = null
    }
  }
}

/** Test rigs only: forgets every host's list. */
export function resetAgentMentionDirectoriesForTests(): void {
  for (const directory of directories.values()) {
    directory.stopFocusRefresh?.()
  }
  directories.clear()
}

/**
 * The agents a ping from the chat `sessionId` can reach, read from its host while it serves them.
 * Every reader of one host shares the list, so a refresh anywhere (a rename, an `@@` opening, the
 * window regaining focus) updates them all.
 */
export function useAgentMentionDirectory(
  target: RuntimeClientTarget,
  sessionId: string
): AgentMentionDirectory {
  const supported = useStructuredAgentSessionHostCapability(
    target,
    AGENT_MENTION_RUNTIME_CAPABILITY
  )
  const hostKey = structuredAgentSessionHostKey(target)
  const directory = hostDirectory(hostKey, target)
  const subscribe = useCallback(
    (listener: () => void) =>
      supported ? subscribeHostDirectory(directory, listener) : () => undefined,
    [directory, supported]
  )
  const agents = useSyncExternalStore(subscribe, () => directory.agents)
  const refresh = useCallback(
    async (): Promise<readonly AgentMentionTarget[]> =>
      supported ? refreshHostDirectory(directory) : NONE,
    [directory, supported]
  )
  useEffect(() => {
    void refresh()
  }, [refresh])
  const listed = supported ? agents : NONE
  return {
    supported,
    agents: listed,
    own: listed.find((agent) => isOwnAgent(agent, sessionId)) ?? null,
    refresh
  }
}
