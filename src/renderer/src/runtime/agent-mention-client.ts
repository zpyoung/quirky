import type {
  AgentMentionListResult,
  AgentMentionRenameResult,
  AgentMentionSendResult
} from '../../../shared/agent-mention-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { callRuntimeRpc } from './runtime-rpc-client'

export type AgentMentionSendRequest = {
  to: string
  text: string
  fromSessionId: string
  pingId: string
}

/**
 * `agentMention.*` from the composer and chat header. Callers gate on `agent-mention.v1`; an older
 * host answers method-not-found.
 */
export function listAgentMentions(target: RuntimeClientTarget): Promise<AgentMentionListResult> {
  return callRuntimeRpc<AgentMentionListResult>(target, 'agentMention.list', {})
}

export function sendAgentMention(
  target: RuntimeClientTarget,
  request: AgentMentionSendRequest
): Promise<AgentMentionSendResult> {
  return callRuntimeRpc<AgentMentionSendResult>(target, 'agentMention.send', request)
}

export function renameAgentMention(
  target: RuntimeClientTarget,
  sessionId: string,
  handle: string
): Promise<AgentMentionRenameResult> {
  return callRuntimeRpc<AgentMentionRenameResult>(target, 'agentMention.rename', {
    sessionId,
    handle
  })
}

/** A fresh client-side ping id in the host's `ping_<id>` shape. */
export function createAgentMentionPingId(): string {
  return `ping_${createBrowserUuid().replaceAll('-', '')}`
}
