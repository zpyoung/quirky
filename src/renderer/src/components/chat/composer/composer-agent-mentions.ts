import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { AgentMentionSendRequest } from '@/runtime/agent-mention-client'
import { normalizeAgentMentionHandle } from '../../../../../shared/agent-mention-handle'
import { parsePeerMentions } from '../../../../../shared/consult/consult-peer-mention'
import {
  AGENT_MENTION_ERROR_CODES,
  type AgentMentionSendResult,
  type AgentMentionTarget
} from '../../../../../shared/agent-mention-types'

export type AgentMentionDraft = { handles: string[]; text: string }

/** Where a draft's `@@` mentions send it when the host serves agent pings. */
export type ComposerMentionRoute = { kind: 'ping'; mentions: AgentMentionDraft } | { kind: 'mixed' }

/** The `@@` names in `text` that could be live-chat handles: well-formed and no saved peer's name. */
export function possibleAgentMentionHandles(
  text: string,
  savedPeerNames: ReadonlySet<string>
): string[] {
  return parsePeerMentions(text).mentions.flatMap(({ token }) => {
    const handle = savedPeerNames.has(token) ? null : normalizeAgentMentionHandle(token)
    return handle === null ? [] : [handle]
  })
}

/**
 * How a draft's `@@` mentions route. When every one names a listed handle, the draft pings those
 * chats with the mentions removed from its text; when one does and another names a peer, it is
 * refused. Null when none names a handle, so the draft takes the ordinary or consult send. A saved
 * peer's name resolves to the peer even when a chat holds it as a handle.
 */
export function agentMentionRoute(
  text: string,
  handles: ReadonlySet<string>,
  savedPeerNames: ReadonlySet<string>
): ComposerMentionRoute | null {
  const { mentions, body } = parsePeerMentions(text)
  const found: string[] = []
  let peers = 0
  for (const { token } of mentions) {
    const handle = savedPeerNames.has(token) ? null : normalizeAgentMentionHandle(token)
    if (handle === null || !handles.has(handle)) {
      peers += 1
    } else if (!found.includes(handle)) {
      found.push(handle)
    }
  }
  if (found.length === 0) {
    return null
  }
  return peers > 0 ? { kind: 'mixed' } : { kind: 'ping', mentions: { handles: found, text: body } }
}

/** The agents whose handle or chat name holds what was typed after `@@`. */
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
export function agentMentionMixedText(): string {
  return translate(
    'components.chat.composer.mentionMixed',
    'Send pings and consults as separate messages.'
  )
}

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
        'No live chat is called @@{{handle}}.',
        {
          handle
        }
      )
    case AGENT_MENTION_ERROR_CODES.targetUnreachable:
      return translate(
        'components.chat.composer.mentionUnreachable',
        "@@{{handle}} can't be reached: its chat is closed or runs on another host.",
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.targetUnsupported:
      return translate(
        'components.chat.composer.mentionUnsupported',
        "@@{{handle}} can't take pings.",
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.self:
      return translate(
        'components.chat.composer.mentionSelf',
        '@@{{handle}} is this chat. Write to it without the mention, or ping another chat.',
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.textEmpty:
      return translate(
        'components.chat.composer.mentionEmpty',
        'Write a message after @@{{handle}}.',
        { handle }
      )
    default:
      return translate(
        'components.chat.composer.mentionFailed',
        'Could not ping @@{{handle}}: {{message}}',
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
  mentions: AgentMentionDraft
  fromSessionId: string
  pingIds: Map<string, string>
  openOrigin?: () => Promise<string | null>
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
  if (args.openOrigin) {
    const message = await args.openOrigin()
    if (message !== null) {
      return { ok: false, message }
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
