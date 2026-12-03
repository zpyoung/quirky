import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { AgentMentionSendRequest } from '@/runtime/agent-mention-client'
import { normalizeAgentMentionHandle } from '../../../../../shared/agent-mention-handle'
import {
  AGENT_MENTION_ERROR_CODES,
  type AgentMentionSendResult,
  type AgentMentionTarget
} from '../../../../../shared/agent-mention-types'

export type LeadingAgentMentions = { handles: string[]; text: string }

const LEADING_TOKEN = /^@(\S+)(?:\s+|$)/

/**
 * The agents a message is addressed to: the `@handle` tokens it opens with that name a listed
 * handle, and the text after them. Null when it opens with none; a mention later in the text is
 * plain text.
 */
export function leadingAgentMentions(
  text: string,
  handles: ReadonlySet<string>
): LeadingAgentMentions | null {
  const found: string[] = []
  let rest = text.trimStart()
  for (let match = LEADING_TOKEN.exec(rest); match; match = LEADING_TOKEN.exec(rest)) {
    const handle = normalizeAgentMentionHandle(match[1] ?? '')
    if (handle === null || !handles.has(handle)) {
      break
    }
    if (!found.includes(handle)) {
      found.push(handle)
    }
    rest = rest.slice(match[0].length)
  }
  return found.length === 0 ? null : { handles: found, text: rest.trim() }
}

/** The agents whose handle or chat name holds what was typed after `@`. */
export function agentsMatchingMention(
  agents: readonly AgentMentionTarget[],
  query: string
): AgentMentionTarget[] {
  const wanted = query.toLowerCase()
  return agents.filter(
    (agent) =>
      agent.handle.includes(wanted) || (agent.name?.toLowerCase().includes(wanted) ?? false)
  )
}

export function isOwnAgent(agent: AgentMentionTarget, sessionId: string): boolean {
  return agent.sessionId === sessionId || agent.liveSessionId === sessionId
}

/** The composer-error sentence for a refused or failed ping to `handle`. */
export function agentMentionFailureText(error: unknown, handle: string): string {
  return refusalText(
    error instanceof RuntimeRpcCallError ? error.code : '',
    handle,
    error instanceof Error ? error.message : String(error)
  )
}

function refusalText(code: string, handle: string, message: string): string {
  switch (code) {
    case AGENT_MENTION_ERROR_CODES.handleUnknown:
      return translate(
        'components.chat.composer.mentionUnknown',
        'No agent is called @{{handle}}.',
        {
          handle
        }
      )
    case AGENT_MENTION_ERROR_CODES.targetUnreachable:
      return translate(
        'components.chat.composer.mentionUnreachable',
        "@{{handle}} can't be reached: its chat is closed or runs on another host.",
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.targetUnsupported:
      return translate(
        'components.chat.composer.mentionUnsupported',
        "@{{handle}} can't take pings yet.",
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.self:
      return translate(
        'components.chat.composer.mentionSelf',
        '@{{handle}} is this chat. Write to it without the mention, or ping another agent.',
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.textEmpty:
      return translate(
        'components.chat.composer.mentionEmpty',
        'Write a message after @{{handle}}.',
        { handle }
      )
    default:
      return translate(
        'components.chat.composer.mentionFailed',
        'Could not ping @{{handle}}: {{message}}',
        { handle, message }
      )
  }
}

export type ComposerAgentMentionOutcome =
  | { ok: true; results: AgentMentionSendResult[] }
  | { ok: false; message: string }

/**
 * Sends `mentions.text` to each handle, one `agentMention.send` apiece, as the person at
 * `fromSessionId`. Each handle and text keeps its ping id in `pingIds` until that send succeeds,
 * so resending the same draft after a failure replays rather than pinging twice.
 */
export async function sendComposerAgentMentions(args: {
  mentions: LeadingAgentMentions
  fromSessionId: string
  pingIds: Map<string, string>
  createPingId: () => string
  send: (request: AgentMentionSendRequest) => Promise<AgentMentionSendResult>
}): Promise<ComposerAgentMentionOutcome> {
  const { mentions, fromSessionId, pingIds } = args
  if (mentions.text === '') {
    return {
      ok: false,
      message: refusalText(AGENT_MENTION_ERROR_CODES.textEmpty, mentions.handles[0] ?? '', '')
    }
  }
  const results: AgentMentionSendResult[] = []
  const failures: string[] = []
  for (const handle of mentions.handles) {
    const key = `${handle}\n${mentions.text}`
    const pingId = pingIds.get(key) ?? args.createPingId()
    pingIds.set(key, pingId)
    try {
      results.push(await args.send({ to: handle, text: mentions.text, fromSessionId, pingId }))
      pingIds.delete(key)
    } catch (error) {
      failures.push(agentMentionFailureText(error, handle))
    }
  }
  return failures.length === 0 ? { ok: true, results } : { ok: false, message: failures.join(' ') }
}
