import { randomUUID } from 'node:crypto'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { isPluginAgentId } from '../../shared/plugins/plugin-agent-id'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { commitStructuredAgentSessionLaunchPrompt } from '../runtime/rpc/methods/agent-launch-structured-prompt'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from '../runtime/rpc/methods/agent-launch-worktree-creation'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from '../runtime/rpc/methods/structured-agent-session-create'
import { structuredCallerFor } from '../runtime/rpc/methods/structured-agent-session-gate'
import { resolveUncommittedStructuredCreate } from '../runtime/rpc/methods/structured-agent-session-precommit-refusal'
import { executeAgentLaunch } from './agent-launch-executor'
import type { ExecutableAgentLaunchIntent } from './agent-launch-execution'

/** The selector a workspace key resolves by: a folder workspace by its key, a worktree by its id. */
export function hostChatWorkspaceSelector(workspaceKey: WorkspaceKey): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (!scope) {
    throw new Error(`Not a workspace key: ${workspaceKey}`)
  }
  // a folder workspace is addressed by its key; a bare folder id resolves as a worktree id and fails
  return scope.type === 'worktree' ? `id:${scope.worktreeId}` : `id:${workspaceKey}`
}

/**
 * Starts a chat in `workspaceKey` with `prompt` as its first message, on the host's own behalf:
 * no calling client, so its tab opens in the background and never takes focus. `role` names the
 * chat in errors. Throws when the agent can't run as a chat.
 */
export async function launchHostChat(
  runtime: QuirkyRuntimeService,
  args: {
    agent: string
    workspaceKey: WorkspaceKey
    prompt: string
    sessionId: string
    sessionOptions?: Readonly<Record<string, unknown>>
    role: string
    beforePrompt?: (messageId: string) => Promise<void>
  }
): Promise<{ tabId: string | null; messageId: string | null }> {
  const { agent, role } = args
  if (!isTuiAgent(agent) && !isPluginAgentId(agent)) {
    throw new Error(`Unsupported ${role} agent: ${args.agent}`)
  }
  const scope = await runtime.showTerminalWorkspaceLaunchScope(
    hostChatWorkspaceSelector(args.workspaceKey)
  )
  const intent: ExecutableAgentLaunchIntent = {
    agent,
    target: {
      kind: 'existing',
      worktree: scope.id,
      workspacePath: scope.path,
      connectionId: scope.connectionId
    },
    prompt: { text: args.prompt, delivery: 'submit' },
    ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
    sessionId: args.sessionId,
    surface: 'chat'
  }
  const context: RpcContext = { runtime }
  const beforePrompt = args.beforePrompt
  const surfaces = agentLaunchSurfaceFactory(context, undefined, undefined, false, undefined, {
    early: null,
    presentation: 'background'
  })
  const result = await executeAgentLaunch({
    runtime,
    intent,
    surfaces: {
      ...surfaces,
      ...(beforePrompt
        ? {
            deliverStructuredPrompt: async ({ sessionId, fence, prompt }) => {
              const clientMessageId = createStructuredAgentSessionOperationId(randomUUID)
              await beforePrompt(clientMessageId)
              return commitStructuredAgentSessionLaunchPrompt({
                host: getStructuredAgentSessionHost(),
                caller: structuredCallerFor(context),
                sessionId,
                fence,
                text: prompt.text,
                clientMessageId
              })
            }
          }
        : {}),
      createTerminalAgent: () => {
        throw new Error(`The ${role} needs a native chat, but ${agent} can't start one here.`)
      }
    },
    // An existing workspace is never created, so a plugin's chat needs no factory.
    ...(isTuiAgent(agent) ? { workspaces: agentLaunchWorkspaceFactory(context, agent) } : {})
  })
  if (result.outcome.kind !== 'structured') {
    throw new Error(`The ${role} needs a chat session, but the agent launched as a terminal.`)
  }
  return {
    tabId: result.outcome.tabId ?? null,
    messageId: result.prompt?.outcome === 'journaled' ? result.prompt.messageId : null
  }
}

/** Continues a dead chat's provider conversation as a new chat in `workspaceKey`, on the host's own behalf. */
export async function resumeHostChat(
  runtime: QuirkyRuntimeService,
  args: {
    agent: string
    workspaceKey: WorkspaceKey
    sessionId: string
    providerSessionId: string
    model: string | null
  }
): Promise<void> {
  const worktree = hostChatWorkspaceSelector(args.workspaceKey)
  const resumeFrom = { providerSessionId: args.providerSessionId }
  const options = args.model ? { model: args.model } : undefined
  const baseEnvelope = {
    sessionId: args.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const envelope = {
    ...baseEnvelope,
    payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
      envelope: baseEnvelope,
      worktree,
      agent: args.agent,
      resumeFrom,
      ...(options ? { options } : {})
    })
  }
  const caller = structuredCallerFor({ runtime })
  const prepared = await resolveUncommittedStructuredCreate(() =>
    prepareStructuredAgentSessionCreateForWorktree({
      runtime,
      ensureHost: async () => {
        await runtime.ensureStructuredAgentSessionHost()
        const host = getStructuredAgentSessionHost()
        if (!host) {
          throw new Error('The agent session host is not installed.')
        }
        return host
      },
      envelope,
      worktree,
      agent: args.agent,
      caller,
      resumeFrom,
      ...(options ? { options } : {})
    })
  )
  if ('refusal' in prepared) {
    throw new Error(prepared.refusal.message)
  }
  const result = await commitStructuredAgentSessionCreate({
    runtime,
    caller,
    prepared,
    activate: false
  })
  if (!result.ok) {
    throw new Error(result.refusal.message)
  }
}

/**
 * Starts a chat of a structured agent no terminal launch knows (Mercury's) in `workspaceKey`, on the
 * host's own behalf, with `prompt` as its first message. The tab opens in the background.
 */
export async function launchStructuredHostChat(
  runtime: QuirkyRuntimeService,
  args: { agent: string; workspaceKey: WorkspaceKey; sessionId: string; prompt: string }
): Promise<{ tabId: string | null }> {
  const worktree = hostChatWorkspaceSelector(args.workspaceKey)
  const baseEnvelope = {
    sessionId: args.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const envelope = {
    ...baseEnvelope,
    payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
      envelope: baseEnvelope,
      worktree,
      agent: args.agent
    })
  }
  const caller = structuredCallerFor({ runtime })
  const prepared = await resolveUncommittedStructuredCreate(() =>
    prepareStructuredAgentSessionCreateForWorktree({
      runtime,
      ensureHost: async () => {
        await runtime.ensureStructuredAgentSessionHost()
        const host = getStructuredAgentSessionHost()
        if (!host) {
          throw new Error('The agent session host is not installed.')
        }
        return host
      },
      envelope,
      worktree,
      agent: args.agent,
      caller
    })
  )
  if ('refusal' in prepared) {
    throw new Error(prepared.refusal.message)
  }
  const result = await commitStructuredAgentSessionCreate({
    runtime,
    caller,
    prepared,
    activate: false
  })
  if (!result.ok) {
    throw new Error(result.refusal.message)
  }
  const sent = await commitStructuredAgentSessionLaunchPrompt({
    host: getStructuredAgentSessionHost(),
    caller,
    sessionId: args.sessionId,
    fence: result.value.fence,
    text: args.prompt
  })
  if (sent === null && args.prompt.trim() !== '') {
    throw new Error('The first message was not admitted.')
  }
  return { tabId: result.value.tabId ?? null }
}
