import { z } from 'zod'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import type { BotRuntime } from './bot-runtime'

const launchResult = z.object({
  worktreeId: z.string().min(1),
  outcome: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('structured'),
      sessionId: z.string().min(1),
      tabId: z.string().min(1).optional()
    }),
    z.object({ kind: z.literal('terminal'), paneKey: z.string().min(1) })
  ])
})
const launchArgs = z.object({ agent: z.string().min(1) })

export function recordBotWorkerLaunch(
  runtime: Pick<BotRuntime, 'store' | 'roleOf'>,
  sessionId: string,
  hostId: string,
  params: unknown,
  result: unknown,
  now: number
): void {
  const role = runtime.roleOf(sessionId)
  if (role === null) {
    return
  }
  const { store } = runtime
  const launch = launchResult.safeParse(result)
  const args = launchArgs.safeParse(params)
  const chat = store.getChat(role.chatId)
  if (!launch.success || !args.success || chat?.botId !== role.botId) {
    return
  }
  const { outcome, worktreeId } = launch.data
  const paneKey =
    outcome.kind === 'terminal'
      ? outcome.paneKey
      : structuredAgentSessionPaneKey(
          outcome.tabId ?? structuredAgentSessionTabId(outcome.sessionId),
          outcome.sessionId
        )
  store.saveWorker({
    paneKey,
    sessionId: outcome.kind === 'structured' ? outcome.sessionId : null,
    botId: role.botId,
    chatId: role.chatId,
    itemId: chat.itemId ?? null,
    hostId,
    worktreeId,
    agent: args.data.agent,
    origin: role.origin,
    createdAt: now
  })
}
