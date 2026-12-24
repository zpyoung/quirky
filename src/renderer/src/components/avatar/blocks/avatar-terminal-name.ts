import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getAgentRowConversationName } from '../../../../../shared/agent-row-conversation-name'
import { formatAgentTypeLabel } from '../../../../../shared/agent-type-label'
import { humanizeBranchSlug } from '../../../../../shared/branch-name-from-work'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { RuntimeTerminalSummary } from '../../../../../shared/runtime-terminal-contracts'

const terminalReads = new Map<string, Promise<string | null>>()

function readTerminalName(target: RuntimeClientTarget, id: string): Promise<string | null> {
  const key = `${target.kind === 'environment' ? target.environmentId : 'local'}:${id}`
  const cached = terminalReads.get(key)
  if (cached) {
    return cached
  }
  const forget = (): null => {
    terminalReads.delete(key)
    return null
  }
  const read = callRuntimeRpc<{ terminal: RuntimeTerminalSummary }>(target, 'terminal.show', {
    terminal: id
  })
    .then((result) => {
      const terminal = result.terminal
      if (!terminal) {
        return forget()
      }
      const name = getAgentRowConversationName(
        { customTitle: terminal.paneTitle ?? null, title: terminal.title ?? '' },
        terminal.agentIdentity,
        false
      )
      if (name && !name.includes('term_')) {
        return name
      }
      const agent = terminal.agentIdentity ? formatAgentTypeLabel(terminal.agentIdentity) : null
      const branch = terminal.branch?.split('/').at(-1)?.trim()
      const job =
        branch && branch !== 'main' && branch !== 'master' ? humanizeBranchSlug(branch) : null
      return [agent, job].filter(Boolean).join(' · ') || forget()
    }, forget)
    .finally(() => terminalReads.delete(key))
  terminalReads.set(key, read)
  return read
}

/** The host's readable conversation name, job or agent label; null if it cannot name the terminal. */
export function useAvatarTerminalName(
  target: RuntimeClientTarget,
  id: string | null
): string | null {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const key = `${environmentId ?? 'local'}:${id}`
  const [resolved, setResolved] = useState<{ key: string; name: string | null } | null>(null)
  useEffect(() => {
    if (!id?.startsWith('term_')) {
      return
    }
    let live = true
    const readTarget: RuntimeClientTarget = environmentId
      ? { kind: 'environment', environmentId }
      : { kind: 'local' }
    void readTerminalName(readTarget, id).then((name) => {
      if (live) {
        setResolved({ key, name })
      }
    })
    return () => {
      live = false
    }
  }, [environmentId, id, key])
  return resolved?.key === key ? resolved.name : null
}
