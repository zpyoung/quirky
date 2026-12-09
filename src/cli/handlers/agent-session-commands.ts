import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'
import { readStatusSessions } from './chat-mutation-envelope'

function localResponse<T>(result: T): RuntimeRpcSuccess<T> {
  return { id: 'agent', ok: true, result, _meta: { runtimeId: '' } }
}

async function chatHandlers(): Promise<Record<string, CommandHandler>> {
  return (await import('./chat.js')).CHAT_HANDLERS
}

async function delegateToChat(
  command: string,
  ctx: HandlerContext,
  rename: Record<string, string>
): Promise<void> {
  const flags = new Map(ctx.flags)
  for (const [from, to] of Object.entries(rename)) {
    const value = flags.get(from)
    if (value !== undefined) {
      flags.delete(from)
      flags.set(to, value)
    }
  }
  const handler = (await chatHandlers())[command]
  await handler({ ...ctx, flags })
}

async function findSession(ctx: HandlerContext, id: string) {
  const session = (await readStatusSessions(ctx.client)).find((row) => row.sessionId === id)
  if (!session) {
    throw new RuntimeClientError('selector_not_found', `No chat session ${id} on this host.`, {
      next: [{ command: 'quirky agent list', why: 'find a session id' }]
    })
  }
  return session
}

/**
 * Agent commands by session ID, served by Quirky's chat engine: a chat session id is the
 * agent's address. Terminal agents are driven with the `terminal` commands.
 */
export const AGENT_SESSION_HANDLERS: Record<string, CommandHandler> = {
  'agent list': async (ctx) => {
    await delegateToChat('chat list', ctx, { worktree: 'workspace' })
  },
  'agent show': async (ctx) => {
    const session = await findSession(ctx, getRequiredStringFlag(ctx.flags, 'id'))
    const row = {
      sessionId: session.sessionId,
      agent: session.agent,
      status: session.status ?? null,
      workspace: session.workspaceId,
      model: session.model ?? null,
      name: session.conversationName ?? null
    }
    printResult(localResponse(row), ctx.json, (value) =>
      Object.entries(value)
        .map(([key, field]) => `${key}: ${field ?? '-'}`)
        .join('\n')
    )
  },
  'agent read': async (ctx) => {
    await delegateToChat('chat history', ctx, { id: 'session' })
  },
  'agent send': async (ctx) => {
    await delegateToChat('chat send', ctx, { id: 'session' })
  }
}
