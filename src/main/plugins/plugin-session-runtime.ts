import { randomUUID } from 'node:crypto'
import { agentSessionLeaseIsReleased } from '../../shared/agent-session-lease-adjudication'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { isAvatarSession } from '../avatar/avatar-session-identity'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { closeStructuredAgentSessionChild } from '../runtime/structured-agent-session-close'

export type PluginSessionCallResult =
  | { ok: true; result: unknown }
  | { ok: false; code: string; message: string }

export type PluginChatSession = {
  sessionId: string
  workspaceId: string
  agent: string
  name: string | null
  open: boolean
  /** Its agent works, holds the chat, or may still run. A chat without a tab is told by this. */
  running: boolean
  state: 'active' | 'idle' | 'waiting'
}

/** What plugin sessions need from this host; every launch and send goes through its RPC methods. */
export type PluginSessionRuntime = {
  call(method: string, params: unknown, requestId?: string): Promise<PluginSessionCallResult>
  chats(): Promise<PluginChatSession[]>
  /** Why this host cannot run agents in a worktree or `folder:` workspace, or null when it can. */
  unservedReason(workspaceKey: string): Promise<string | null>
  paneHandle(paneKey: string): string | null
  renameChat(sessionId: string, title: string): Promise<void>
  stopChat(sessionId: string): Promise<void>
}

export async function requireChatHost(runtime: QuirkyRuntimeService) {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('structured_agent_session_unsupported')
  }
  return host
}

export function pluginSessionRuntime(runtime: QuirkyRuntimeService): PluginSessionRuntime {
  let dispatcher: RpcDispatcher | null = null
  const chatHost = () => requireChatHost(runtime)

  return {
    async call(method, params, requestId) {
      dispatcher ??= new RpcDispatcher({ runtime })
      // Why the desktop identity: the launch ledger and send receipts need a stable caller.
      const response = await dispatcher.dispatch(
        {
          id: `plugin-sessions-${randomUUID()}`,
          authToken: '',
          method,
          params,
          ...(requestId ? { orchestrationRequestId: requestId } : {})
        },
        { caller: DESKTOP_RPC_CALLER }
      )
      return response.ok
        ? { ok: true, result: response.result }
        : { ok: false, code: response.error.code, message: response.error.message }
    },
    async chats() {
      const host = await chatHost()
      const visible = host.deps.store.getVisibleSessionTabIndex?.()
      return host.deps.store
        .listRecords()
        .filter(
          ({ sessionId, location }) =>
            location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
            !isAvatarSession(sessionId) &&
            !sessionId.startsWith('bot-group-')
        )
        .map((record) => {
          const status = host.readStatusSummary(record.sessionId)?.status
          return {
            sessionId: record.sessionId,
            workspaceId: record.location.workspaceId,
            agent: record.provider,
            name: record.conversationName ?? null,
            open: !visible?.present || visible.sessionIds.includes(record.sessionId),
            // Not `attention`: a last reply that asks something does so long after its agent ended.
            running: status === 'working' || !agentSessionLeaseIsReleased(record.lease),
            state: status === 'working' ? 'active' : status === 'attention' ? 'waiting' : 'idle'
          }
        })
    },
    async unservedReason(workspaceKey) {
      try {
        const target = await runtime.resolveAgentDetectionHost(workspaceKey)
        return target.kind === 'ssh'
          ? 'This workspace is on an SSH host, which Quirky does not connect to, so agents cannot be listed or started there.'
          : null
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    },
    paneHandle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    async renameChat(sessionId, title) {
      const host = await chatHost()
      const record = host.deps.store.getRecord(sessionId)
      if (!record) {
        throw new Error('not_found')
      }
      await host.deps.store.compareAndSetConversationName(
        sessionId,
        title,
        record.conversationName ?? null
      )
      host.publishConversationName(sessionId)
      runtime.refreshStructuredConversationTabTitle(record.location.workspaceId, sessionId)
    },
    async stopChat(sessionId) {
      await chatHost()
      const outcome = await closeStructuredAgentSessionChild(sessionId, { runtime })
      if (!outcome.stopped) {
        throw new Error(outcome.reason ?? 'The chat could not be stopped.')
      }
    }
  }
}
