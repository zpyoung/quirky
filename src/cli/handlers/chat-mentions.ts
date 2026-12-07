import type { CommandHandler } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { resolveWorkspaceIdFlag } from './chat-workspace-selector'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import { normalizeAgentMentionHandle } from '../../shared/agent-mention-handle'
import type {
  AgentMentionListResult,
  AgentMentionRenameResult,
  AgentMentionSendResult,
  AgentMentionTarget
} from '../../shared/agent-mention-types'

function describeTarget(target: AgentMentionTarget): string {
  const id = target.sessionId ?? target.terminalHandle ?? ''
  const what = [target.agent, target.kind === 'terminal' ? 'terminal' : 'chat']
    .filter(Boolean)
    .join(' ')
  return `@${target.handle}  ${what}${target.name ? `  ${JSON.stringify(target.name)}` : ''}  ${id}`
}

/** A person pings from the composer; this command speaks for the agent it runs in. */
function senderParams(): { fromTerminal?: string } {
  if (readInjectedAgentSessionId()) {
    return {}
  }
  const terminal = process.env.QUIRKY_TERMINAL_HANDLE
  if (terminal) {
    return { fromTerminal: terminal }
  }
  throw new RuntimeClientError(
    'mention_sender_unknown',
    '`quirky chat ping` runs inside an agent chat or terminal, which it sends as. To ping from a chat yourself, type @@handle in its composer.'
  )
}

async function renameParams(
  ctx: Parameters<CommandHandler>[0],
  target: string,
  handle: string
): Promise<{ sessionId: string; handle: string } | { terminalHandle: string; handle: string }> {
  if (target.startsWith('term_')) {
    return { terminalHandle: target, handle }
  }
  const named = normalizeAgentMentionHandle(target)
  if (target.startsWith('@') || named) {
    const { result } = await ctx.client.call<AgentMentionListResult>('agentMention.list', {})
    const found = result.agents.find((agent) => agent.handle === named)
    if (!found) {
      throw new RuntimeClientError('mention_handle_unknown', `No agent has the handle ${target}.`)
    }
    return found.sessionId
      ? { sessionId: found.sessionId, handle }
      : { terminalHandle: found.terminalHandle ?? '', handle }
  }
  return { sessionId: target, handle }
}

export const CHAT_MENTION_HANDLERS: Record<string, CommandHandler> = {
  'chat ping': async (ctx) => {
    const to = getRequiredStringFlag(ctx.flags, 'to')
    const text = getRequiredStringFlag(ctx.flags, 'text')
    const replyTo = getOptionalStringFlag(ctx.flags, 'reply-to')
    const response = await ctx.client.call<AgentMentionSendResult>('agentMention.send', {
      to,
      text,
      ...(replyTo ? { replyTo } : {}),
      ...senderParams()
    })
    printResult(response, ctx.json, (result) => {
      const how =
        result.delivery === 'queued'
          ? 'queued until its current turn ends'
          : result.delivery === 'shown'
            ? 'shown to the user in its chat'
            : 'delivered'
      return `Pinged @${result.to.handle} (${result.pingId}): ${how}.`
    })
  },

  'chat handles': async (ctx) => {
    const workspaceId = await resolveWorkspaceIdFlag(ctx)
    const response = await ctx.client.call<AgentMentionListResult>(
      'agentMention.list',
      workspaceId ? { workspaceId } : {}
    )
    printResult(
      response,
      ctx.json,
      (result) => result.agents.map(describeTarget).join('\n') || 'No agents to ping.'
    )
  },

  'chat handle': async (ctx) => {
    const target = getRequiredStringFlag(ctx.flags, 'target')
    const handle = getRequiredStringFlag(ctx.flags, 'handle')
    const response = await ctx.client.call<AgentMentionRenameResult>(
      'agentMention.rename',
      await renameParams(ctx, target, handle)
    )
    printResult(response, ctx.json, (result) => `Renamed to @${result.target.handle}.`)
  }
}
