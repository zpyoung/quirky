import {
  isTerminalAgentSessionId,
  QUIRKY_SESSION_ADDRESS_PREFIX
} from '../../shared/quirky-session-address'
import type {
  RuntimeTerminalAgentSessionQuery,
  RuntimeTerminalListResult
} from '../../shared/runtime-terminal-contracts'
import type { ChatStatusSession } from '../../shared/public-rpc/public-methods/chat'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getOptionalPositiveIntegerFlag,
  getRequiredStringFlag
} from '../flags'
import { formatTerminalRead, formatTerminalShow, printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'
import { readStatusSessions } from './chat-mutation-envelope'
import { resolveWorkspaceIdFlag } from './chat-workspace-selector'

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

function chatAgentRow(session: ChatStatusSession) {
  return {
    sessionId: session.sessionId,
    agent: session.agent,
    status: session.status ?? null,
    workspace: session.workspaceId,
    model: session.model ?? null,
    name: session.conversationName ?? null
  }
}

function bareSessionId(input: string): string {
  return input.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)
    ? input.slice(QUIRKY_SESSION_ADDRESS_PREFIX.length)
    : input
}

async function queryTerminalSession(
  ctx: HandlerContext,
  id: string,
  read?: { cursor?: number; limit?: number }
): Promise<void> {
  const reply = await ctx.client
    .call<RuntimeTerminalAgentSessionQuery>('agent.terminalSession', {
      id,
      ...(read ? { read } : {})
    })
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update Quirky on the execution host to read terminal agents by session ID.'
        )
      }
      throw error
    })
  printResult(reply, ctx.json, (value) =>
    value.source === 'terminal-output'
      ? formatTerminalRead({ terminal: value.output })
      : formatTerminalShow({ terminal: value.terminal })
  )
}

export const AGENT_SESSION_HANDLERS: Record<string, CommandHandler> = {
  'agent list': async (ctx) => {
    const selector = getOptionalStringFlag(ctx.flags, 'worktree')
    const workspaceId =
      selector === undefined
        ? undefined
        : await resolveWorkspaceIdFlag({ ...ctx, flags: new Map([['workspace', selector]]) })
    const [chat, terminals] = await Promise.all([
      readStatusSessions(ctx.client),
      ctx.client.call<RuntimeTerminalListResult>('terminal.list', {
        ...(workspaceId ? { worktree: `id:${workspaceId}` } : {}),
        includeVisualLayouts: false,
        includePreview: false
      })
    ])
    const sessions = chat
      .filter((session) => workspaceId === undefined || session.workspaceId === workspaceId)
      .map(chatAgentRow)
    const terminalSessions = terminals.result.terminals.flatMap((terminal) =>
      terminal.quirkySessionId && isTerminalAgentSessionId(terminal.quirkySessionId)
        ? [
            {
              sessionId: terminal.quirkySessionId,
              agent: terminal.agentIdentity ?? null,
              workspace: terminal.worktreeId,
              name: terminal.paneTitle ?? terminal.title
            }
          ]
        : []
    )
    printResult(
      localResponse({
        sessions,
        terminalSessions,
        terminalListTruncated: terminals.result.truncated
      }),
      ctx.json,
      (value) => {
        const rows = [
          ...value.sessions.map((row) =>
            [row.sessionId, row.agent, row.status ?? '-', row.workspace, row.model ?? '-'].join(
              '  '
            )
          ),
          ...value.terminalSessions.map((row) =>
            [row.sessionId, row.agent ?? '-', 'terminal', row.workspace, row.name ?? '-'].join('  ')
          )
        ]
        if (value.terminalListTruncated) {
          rows.push('Terminal listing was truncated. Use --worktree to narrow it.')
        }
        return rows.join('\n') || 'No agent sessions.'
      }
    )
  },
  'agent show': async (ctx) => {
    const id = bareSessionId(getRequiredStringFlag(ctx.flags, 'id'))
    if (isTerminalAgentSessionId(id)) {
      await queryTerminalSession(ctx, id)
      return
    }
    const row = chatAgentRow(await findSession(ctx, id))
    printResult(localResponse(row), ctx.json, (value) =>
      Object.entries(value)
        .map(([key, field]) => `${key}: ${field ?? '-'}`)
        .join('\n')
    )
  },
  'agent read': async (ctx) => {
    const id = bareSessionId(getRequiredStringFlag(ctx.flags, 'id'))
    if (isTerminalAgentSessionId(id)) {
      if (ctx.flags.has('before')) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Use --cursor to page terminal output; --before applies to chat history.'
        )
      }
      await queryTerminalSession(ctx, id, {
        cursor: getOptionalNonNegativeIntegerFlag(ctx.flags, 'cursor'),
        limit: getOptionalPositiveIntegerFlag(ctx.flags, 'limit')
      })
      return
    }
    if (ctx.flags.has('cursor')) {
      throw new RuntimeClientError('invalid_argument', 'Use --before to page chat history.')
    }
    const flags = new Map(ctx.flags)
    flags.set('id', id)
    await delegateToChat('chat history', { ...ctx, flags }, { id: 'session' })
  }
}
