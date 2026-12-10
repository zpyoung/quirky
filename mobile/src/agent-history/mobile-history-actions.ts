import { z } from 'zod'
import {
  agentForksConversations,
  agentForksThroughChat
} from '../../../src/shared/agent-resume-argv'
import { AI_VAULT_MOBILE_HISTORY_ACTIONS_CAPABILITY } from '../../../src/shared/ai-vault-runtime-capabilities'
import {
  aiVaultHistoryAgents,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../src/shared/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import {
  launchAgentInExistingWorkspace,
  supportsMobileExistingAgentLaunch
} from '../session/mobile-existing-agent-launch'
import type { MobileNewTabAgentOption } from '../session/mobile-new-tab-agent-options'
import {
  hostRefusesOtherRuntimeWorkspace,
  loadMobileNewTabAgentOptions
} from '../session/mobile-new-tab-agent-loader'
import type { RpcClient } from '../transport/rpc-client'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../src/shared/structured-agent-session-projection'

export function savedHistorySessionRef(session: AiVaultSession) {
  return {
    id: session.id,
    agent: session.agent,
    sessionId: session.sessionId,
    filePath: session.filePath,
    ...(session.cwd ? { cwd: session.cwd } : {})
  }
}

export function historyActionAvailability(
  session: AiVaultSession,
  capabilities: readonly string[] | undefined
) {
  const eligible =
    session.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    Boolean(session.sessionId) &&
    isAiVaultSessionResumableContent(session)
  const supported = capabilities?.includes(AI_VAULT_MOBILE_HISTORY_ACTIONS_CAPABILITY) === true
  return {
    eligible,
    fork:
      eligible &&
      agentForksConversations(session.agent) &&
      (!agentForksThroughChat(session.agent) || Boolean(session.structuredSession)),
    supported,
    handoffSupported: supported && supportsMobileExistingAgentLaunch(capabilities)
  }
}

const handoffPromptsSchema = z.object({
  focused: z.string().min(1),
  full: z.string().min(1).optional()
})
export type HistoryHandoffPrompts = z.output<typeof handoffPromptsSchema>

export const historyHandoffPrepare = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'aiVault.prepare-history-handoff',
    method: 'aiVault.prepareHistoryHandoff',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('history-handoff-prompts', handoffPromptsSchema)
  })
)

export const historyCliFork = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'session.create-history-fork-terminal',
    method: 'session.tabs.createTerminal',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'history-fork-terminal',
      z.object({
        tab: z.object({
          type: z.literal('terminal'),
          parentTabId: z.string().min(1),
          leafId: z.string().min(1)
        })
      })
    )
  })
)

export type HistoryHandoff = {
  session: AiVaultSession
  worktreeId: string
  agents: MobileNewTabAgentOption[]
  prompts: HistoryHandoffPrompts
  assertCurrent: () => void
}

export async function prepareHistoryHandoff(
  client: RpcClient,
  hostCapabilities: readonly string[] | undefined,
  session: AiVaultSession,
  worktreeId: string,
  assertCurrent: () => void
): Promise<HistoryHandoff> {
  const [reply, inventory] = await Promise.all([
    historyHandoffPrepare.request(
      client,
      { source: savedHistorySessionRef(session) },
      { timeoutMs: 30_000 }
    ),
    loadMobileNewTabAgentOptions({
      client,
      worktreeId,
      hostCapabilities,
      hostRefusesOtherRuntime: hostRefusesOtherRuntimeWorkspace(hostCapabilities),
      localFolderWorkspace: parseWorkspaceKey(worktreeId)?.type === 'folder'
    })
  ])
  assertCurrent()
  const prompts = historyHandoffPrepare.interpret(reply)
  const sameAgent = aiVaultHistoryAgents(session.agent)
  const agents = inventory.options.filter(({ agent }) => !sameAgent.some((id) => id === agent))
  if (agents.length === 0) {
    throw new Error('No other agents are available on the recording host.')
  }
  return { session, worktreeId, agents, prompts, assertCurrent }
}

export async function launchHistoryHandoff(
  client: RpcClient,
  hostCapabilities: readonly string[] | undefined,
  handoff: HistoryHandoff,
  agent: MobileNewTabAgentOption,
  prompt: string
): Promise<{ paneKey?: string; message?: string; unsentPrompt?: string }> {
  handoff.assertCurrent()
  const launched = await launchAgentInExistingWorkspace({
    client,
    hostCapabilities,
    worktreeId: handoff.worktreeId,
    agent: agent.agent,
    prompt: { text: prompt, delivery: 'submit' },
    launchSource: 'sidebar'
  })
  handoff.assertCurrent()
  if (launched.kind !== 'launched') {
    throw new Error(
      launched.kind === 'unsupported'
        ? 'Update Quirky on the recording host to hand off a session.'
        : launched.message
    )
  }
  const { outcome, warning } = launched.result
  if (launched.result.worktreeId !== handoff.worktreeId) {
    throw new Error('The host did not confirm the destination workspace.')
  }
  const paneKey =
    outcome.kind === 'terminal'
      ? outcome.paneKey
      : structuredAgentSessionPaneKey(
          outcome.tabId ?? structuredAgentSessionTabId(outcome.sessionId),
          outcome.sessionId
        )
  const deliveryWarning =
    launched.result.prompt?.outcome === 'unconfirmed'
      ? 'Check the new agent before resending. The host could not confirm delivery.'
      : !launched.promptDelivered
        ? 'The agent started, but the handoff context was not sent.'
        : null
  const message = [deliveryWarning, warning].filter(Boolean).join(' ')
  return {
    paneKey,
    ...(message ? { message } : {}),
    ...(!launched.promptDelivered ? { unsentPrompt: prompt } : {})
  }
}
