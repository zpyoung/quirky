import { z } from 'zod'
import type { DelegatedWork } from '../../packages/plugin-sdk/child-tasks'
import { operationKey } from './plugin-operation-file'
import type { PluginSessionEvidence } from './plugin-session-evidence'
import { launchedTerminal, readTerminalAgent, readTerminals } from './plugin-session-inventory'
import type { LaunchRow, StartedSession } from './plugin-session-launches'
import type { PluginSessionRuntime } from './plugin-session-runtime'

export type ChildSessionEvidence =
  /** No launch was ever saved for this operation. */
  | { status: 'none' }
  | { status: 'starting' }
  /** A launch was sent and nobody knows what came of it. */
  | { status: 'unknown' }
  | {
      status: 'launched'
      sessionId: string
      workspaceId: string
      state: 'working' | 'waiting' | 'idle' | 'unverifiable' | 'exited'
      delegated: DelegatedWork[]
    }

/** Looks at and stops the sessions behind child attempts, by the operation that launched them. */
export type ChildSessionsPort = {
  observe(
    pluginKey: string,
    projectKey: string,
    operationIds: string[]
  ): Promise<ChildSessionEvidence[]>
  /** True only when the session is proven to have stopped. */
  stop(pluginKey: string, projectKey: string, operationId: string): Promise<boolean>
}

type Observed = Pick<Extract<ChildSessionEvidence, { status: 'launched' }>, 'state' | 'delegated'>

const MAX_DELEGATED = 16
const MAX_DELEGATED_ID = 128
const UNVERIFIABLE: Observed = { state: 'unverifiable', delegated: [] }
const EXITED: Observed = { state: 'exited', delegated: [] }
const closed = z.object({ close: z.object({ ptyKilled: z.boolean() }) })

function bounded(work: DelegatedWork[]): DelegatedWork[] {
  // Monitors last, so the limit never hides work that must finish.
  return [...work]
    .sort((a, b) => Number(a.kind === 'monitor') - Number(b.kind === 'monitor'))
    .slice(0, MAX_DELEGATED)
    .map((item) => ({ ...item, id: item.id.slice(0, MAX_DELEGATED_ID) }))
}

export function childSessions(
  host: PluginSessionRuntime,
  evidence: PluginSessionEvidence,
  find: (key: string) => Promise<{ starting: boolean; launch: LaunchRow | undefined }>
): ChildSessionsPort {
  /** Reads each list once, however many children one look covers. */
  const listings = () => {
    let chats: ReturnType<typeof host.chats> | undefined
    let terminals: ReturnType<typeof readTerminals> | undefined
    return {
      chats: () => (chats ??= host.chats()),
      terminals: () => (terminals ??= readTerminals(host))
    }
  }

  const observeChat = async (sessionId: string, read = listings()): Promise<Observed> => {
    const chat = (await read.chats()).find((each) => each.sessionId === sessionId)
    // A chat at rest can be woken again, so only a closed one has ended.
    if (chat && !chat.open && evidence.chatExited(sessionId)) {
      return EXITED
    }
    if (!chat?.open || !evidence.chatObserved(sessionId)) {
      return UNVERIFIABLE
    }
    return {
      state: chat.state === 'active' ? 'working' : chat.state,
      delegated: bounded(evidence.chatDelegated(sessionId))
    }
  }

  const observeTerminal = async (session: StartedSession, read = listings()): Promise<Observed> => {
    const match = launchedTerminal(host, session, await read.terminals())
    if (
      match
        ? match.exitCause || match.verdict === 'exited'
        : evidence.terminalExited(session.handle)
    ) {
      return EXITED
    }
    if (!match || match.verdict === 'unverifiable') {
      return UNVERIFIABLE
    }
    const agent = await readTerminalAgent(host, match.handle)
    const state =
      agent?.status === 'permission'
        ? 'waiting'
        : agent?.status === 'working'
          ? 'working'
          : agent?.isRunningAgent
            ? 'idle'
            : null
    // The shell outlives its agent, so an agent that isn't seen is no proof that work ended.
    if (!state) {
      return UNVERIFIABLE
    }
    return {
      state,
      delegated: session.paneKey ? bounded(evidence.terminalDelegated(session.paneKey)) : []
    }
  }

  return {
    async observe(pluginKey, projectKey, operationIds) {
      const seen: ChildSessionEvidence[] = []
      const read = listings()
      for (const operationId of operationIds) {
        const { starting, launch } = await find(operationKey(pluginKey, projectKey, operationId))
        const session = launch?.session
        if (!session) {
          seen.push({ status: starting ? 'starting' : launch ? 'unknown' : 'none' })
          continue
        }
        // A host that can't answer has not said that anything ended.
        const observed = await (
          session.surface === 'chat'
            ? observeChat(session.sessionId, read)
            : observeTerminal(session, read)
        ).catch(() => UNVERIFIABLE)
        seen.push({
          status: 'launched',
          sessionId: session.sessionId,
          workspaceId: launch.workspaceId,
          ...observed
        })
      }
      return seen
    },

    async stop(pluginKey, projectKey, operationId) {
      const { launch } = await find(operationKey(pluginKey, projectKey, operationId))
      const session = launch?.session
      if (!session) {
        return false
      }
      if (session.surface === 'chat') {
        const chat = (await host.chats()).find((each) => each.sessionId === session.sessionId)
        if (chat?.open) {
          await host.stopChat(session.sessionId)
          return evidence.chatExited(session.sessionId)
        }
        return (await observeChat(session.sessionId)).state === 'exited'
      }
      const match = launchedTerminal(host, session, await readTerminals(host))
      if (match) {
        const response = await host.call('terminal.close', { terminal: match.handle })
        if (response.ok && closed.parse(response.result).close.ptyKilled) {
          return true
        }
      }
      return (await observeTerminal(session)).state === 'exited'
    }
  }
}
