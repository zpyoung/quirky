import type {
  AgentMentionListResult,
  AgentMentionRenameResult,
  AgentMentionSendResult
} from '../../../shared/agent-mention-types'
import { AGENT_MENTION_ERROR_CODES } from '../../../shared/agent-mention-types'
import { AgentMentionError } from './agent-mention-error'

export type AgentMentionSender =
  | { kind: 'user'; sessionId: string }
  | { kind: 'agent-session'; sessionId: string }
  | { kind: 'agent-terminal'; terminalHandle: string }

export type AgentMentionSendInput = {
  sender: AgentMentionSender
  to: string
  text: string
  replyTo?: string
  pingId?: string
}

export type AgentMentionRenameInput =
  | { sessionId: string; handle: string }
  | { terminalHandle: string; handle: string }

function notYet(): never {
  throw new AgentMentionError(
    AGENT_MENTION_ERROR_CODES.targetUnsupported,
    'Agent mentions are not available on this host yet.'
  )
}

export async function listAgentMentionTargets(_input: {
  workspaceId?: string
}): Promise<AgentMentionListResult> {
  return notYet()
}

export async function renameAgentMentionHandle(
  _input: AgentMentionRenameInput
): Promise<AgentMentionRenameResult> {
  return notYet()
}

export async function sendAgentMention(
  _input: AgentMentionSendInput
): Promise<AgentMentionSendResult> {
  return notYet()
}
