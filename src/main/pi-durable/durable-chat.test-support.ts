// The plugin as it ships, on a real runtime: its files, approval, roster entry, RPC methods, chat
// host, journal and worker process are the ones a person gets. Nothing in it is replaced.

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { vi } from 'vitest'
import { z } from 'zod'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../shared/electron-remote-runtime-client-capabilities'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { hostTestMessage } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { initQuirkyProfilePaths } from '../quirky-profiles/profile-storage-paths'
import { startQuirkydPlugins } from '../quirkyd/quirkyd-plugins'
import { peekOpenedAgentSessionRecordStore } from '../runtime/agent-session-record-store-slot'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import type { RpcResponse } from '../runtime/rpc/core'
import { NEEDS_YOU_METHODS } from '../runtime/rpc/methods/needs-you'
import { PLUGIN_METHODS } from '../runtime/rpc/methods/plugins'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../runtime/rpc/methods/structured-agent-session'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { stopStructuredAgentSessionRuntime } from '../runtime/structured-agent-session-runtime'

export const PI_DURABLE_PLUGIN = 'quirky.pi-durable'
export const PI_DURABLE_AGENT = pluginAgentId(PI_DURABLE_PLUGIN, 'pi-durable')
const PLUGIN_SOURCE = join(import.meta.dirname, '../../../plugins/pi-durable')
const HOST_VERSION = '2026.1224.0'
const WAIT = { timeout: 20_000, interval: 25 }

const clientCapabilities = ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
export const CALLERS = {
  local: { clientKind: 'runtime', caller: { kind: 'local-cli' }, clientCapabilities },
  paired: {
    clientId: 'paired-credential',
    pairedDeviceId: 'phone-1',
    clientKind: 'mobile',
    caller: { kind: 'paired-device', deviceId: 'phone-1' },
    clientCapabilities
  }
} satisfies Record<string, RpcDispatchStreamingOptions>
export type CallerName = keyof typeof CALLERS

let operations = 0
export const nextOperationId = (): string =>
  `${Date.now()}-${(++operations).toString(16).padStart(32, '0')}`

/** Copies what the plugin ships, so a case can change its files. */
export function copyPlugin(to: string): string {
  cpSync(PLUGIN_SOURCE, to, {
    recursive: true,
    filter: (source) => basename(source) !== 'node_modules'
  })
  return to
}

export type DurableChatHost = Awaited<ReturnType<typeof openDurableChatHost>>

export async function openDurableChatHost() {
  testState.dir = mkdtempSync(join(tmpdir(), 'pi-durable-chat-'))
  const plugin = copyPlugin(join(testState.dir, 'plugin'))
  const store = createStore()
  // Read once per process, so every case after the first would share the first one's folder.
  initQuirkyProfilePaths()
  store.updateSettings({
    pluginSystemEnabled: true,
    devPluginPaths: [plugin],
    // Naming runs whichever agent CLI this computer has, signed in or not.
    nativeChatAutoName: false
  })
  const runtime = new QuirkyRuntimeService(store)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...STRUCTURED_AGENT_SESSION_METHODS, ...PLUGIN_METHODS, ...NEEDS_YOU_METHODS]
  })
  let stopPlugins: (() => Promise<void>) | undefined
  const sentToClients: string[] = []

  const call = async (method: string, params: unknown, as: CallerName = 'local') => {
    const replies: RpcResponse[] = []
    const request = { id: nextOperationId(), authToken: 'token', method, params }
    await dispatcher.dispatchStreaming(
      request,
      (raw) => {
        sentToClients.push(raw)
        replies.push(JSON.parse(raw))
      },
      CALLERS[as]
    )
    const [reply] = replies
    if (!reply) {
      throw new Error(`no reply for ${method}`)
    }
    return reply
  }
  const mutate = (
    method: string,
    sessionId: string,
    fields: Record<string, unknown>,
    {
      as,
      id,
      fence,
      signedAs = method
    }: { as?: CallerName; id?: string; fence?: number | null; signedAs?: string } = {}
  ) =>
    call(
      method,
      {
        envelope: {
          sessionId,
          clientOperationId: id ?? nextOperationId(),
          expectedRuntimeFence:
            fence === undefined
              ? (peekOpenedAgentSessionRecordStore()?.getRecord(sessionId)?.lease.runtimeFence ??
                null)
              : fence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: signedAs,
            sessionId,
            fields
          })
        },
        ...fields
      },
      as
    )
  const chatHost = () => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('no chat host is installed')
    }
    return host
  }
  const journal = async (sessionId: string): Promise<AgentJournalSnapshot> => {
    await chatHost().flushStreamedEvents(sessionId)
    return chatHost().journalSnapshot(sessionId)
  }

  const approvalRow = async (): Promise<PluginApprovalRow> => {
    const reply = await call('plugins.approvals', undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approvals route answers with rows.
    const rows = reply.ok ? (reply.result as PluginApprovalRow[]) : []
    const row = rows.find(({ subject }) => subject.kind === 'agent')
    if (!row) {
      throw new Error('the plugin has no agent to approve')
    }
    return row
  }
  const decide = (row: PluginApprovalRow, decision: 'approve' | 'decline') =>
    call('plugins.decideApproval', {
      pluginKey: PI_DURABLE_PLUGIN,
      subject: row.subject,
      reviewedFingerprint: row.fingerprint,
      decision
    })

  return {
    store,
    runtime,
    plugin,
    call,
    mutate,
    /** Every reply a caller got, as it went over the wire. */
    sentToClients,
    chatHost,
    journal,
    startPlugins() {
      stopPlugins = startQuirkydPlugins(store, runtime, testState.dir, HOST_VERSION)
    },
    /** Waits for the plugin's files to be read. */
    pendingRow: () => vi.waitFor(approvalRow, WAIT),
    decide,
    /** Allows the agent as a person does, and answers with the program that approval names. */
    async approve(): Promise<string> {
      const row = await vi.waitFor(approvalRow, WAIT)
      await decide(row, 'approve')
      await vi.waitFor(() => {
        if (!structuredAgentRoster.find(PI_DURABLE_AGENT)) {
          throw new Error('the approved agent is not registered yet')
        }
      }, WAIT)
      if (!row.agent?.resolvedPath) {
        throw new Error('the approval names no program')
      }
      return row.agent.resolvedPath
    },
    folderWorkspace(): { worktree: string; path: string } {
      const path = join(testState.dir, 'plain-folder')
      mkdirSync(path, { recursive: true })
      const group = store.createProjectGroup({
        name: 'Plain folder',
        parentPath: path,
        createdFrom: 'manual'
      })
      const { id } = store.createFolderWorkspace({ projectGroupId: group.id, name: 'Plain folder' })
      return { worktree: `id:${folderWorkspaceKey(id)}`, path }
    },
    gitWorktree(): { worktree: string; path: string } {
      const path = join(testState.dir, 'repository')
      mkdirSync(path, { recursive: true })
      const git = (...args: string[]) => execFileSync('git', args, { cwd: path, stdio: 'ignore' })
      git('init', '-b', 'main')
      writeFileSync(join(path, 'README.md'), 'A repository.\n')
      git('add', '.')
      git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'first')
      store.addRepo({
        id: 'repo-1',
        path,
        displayName: 'Repository',
        badgeColor: 'blue',
        addedAt: 1,
        worktreeBaseRef: 'main'
      })
      return { worktree: `id:repo-1::${path}`, path }
    },
    createChat: (
      sessionId: string,
      worktree: string,
      options: { as?: CallerName; text?: string; choice?: Record<string, string> } = {}
    ) =>
      mutate(
        'agentSession.create',
        sessionId,
        {
          worktree,
          agent: PI_DURABLE_AGENT,
          ...(options.choice ? { options: options.choice } : {}),
          ...(options.text
            ? {
                firstMessage: {
                  clientMessageId: nextOperationId(),
                  body: hostTestMessage(options.text)
                }
              }
            : {})
        },
        { as: options.as, fence: null }
      ),
    send: (sessionId: string, text: string, options: { as?: CallerName; id?: string } = {}) =>
      mutate('agentSession.send', sessionId, { body: hostTestMessage(text) }, options),
    answer: (sessionId: string, card: AgentJournalRenderItem, optionId: string, as?: CallerName) =>
      mutate(
        'agentSession.respondToApproval',
        sessionId,
        { itemId: card.itemId, expectedRevision: card.revision, optionId },
        { as, signedAs: 'agentSession.respondTo:approval' }
      ),
    /** Forks the whole chat, and answers with the new chat's id. */
    async forkChat(sessionId: string): Promise<string> {
      const reply = await mutate('agentSession.fork', sessionId, {})
      return z.object({ sessionId: z.string() }).parse(reply.ok ? reply.result : reply).sessionId
    },
    status: (sessionId: string) => chatHost().readStatusSummary(sessionId)?.status,
    /** What the chat shows, as `[who, text]`. */
    async conversation(sessionId: string): Promise<[string, string][]> {
      return (await journal(sessionId)).items.flatMap(({ body }): [string, string][] => {
        if (body?.kind === 'message') {
          const text = body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          return [[body.role, text.join('\n')]]
        }
        return body?.kind === 'status' ? [['status', body.text]] : []
      })
    },
    async turns(sessionId: string) {
      return (await journal(sessionId)).items.flatMap(
        ({ body }) => readAgentJournalTurn(body) ?? []
      )
    },
    /** The folder of the conversation the chat is on now. */
    conversationFolder(sessionId: string): string {
      const link = peekOpenedAgentSessionRecordStore()
        ?.getRecord(sessionId)
        ?.providerHandleChain.at(-1)
      if (!link) {
        throw new Error('the chat has opened no conversation')
      }
      return dirname(link.handle.nativeId)
    },
    /** Ends the host as quitting does; what the worker saved and the journal stay on disk. */
    async quit() {
      await stopStructuredAgentSessionRuntime()
      await stopPlugins?.()
      stopPlugins = undefined
      await structuredAgentRoster.remove(PI_DURABLE_AGENT)
    },
    async dispose() {
      await this.quit()
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    }
  }
}
