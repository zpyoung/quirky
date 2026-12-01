import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { WORKTREE_METHODS } from './worktree'
import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../../../shared/runtime-types'

function agentRow(overrides: Partial<RuntimeWorktreeAgentRow>): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'pane-1',
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: 'fix it',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only `agents`.
const psRow = {
  worktreeId: 'repo-1::/w/a',
  agents: []
} as unknown as RuntimeWorktreePsSummary

const chatRow = agentRow({
  paneKey: 'chat-pane',
  chatProvider: true,
  engine: 'claude',
  model: 'opus-5.5'
})
const terminalRow = agentRow({ paneKey: 'terminal-pane' })

async function psAgents(
  params: Record<string, unknown>,
  clientCapabilities?: string[]
): Promise<RuntimeWorktreeAgentRow[]> {
  const worktree: RuntimeWorktreePsSummary = {
    ...psRow,
    agents: [chatRow, terminalRow]
  }
  const getWorktreePs = vi
    .fn()
    .mockResolvedValue({ worktrees: [worktree], totalCount: 1, truncated: false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.ps reads only these two runtime members.
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    getWorktreePs
  } as unknown as QuirkyRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  const response = await dispatcher.dispatch(
    { id: 'ps', authToken: 'token', method: 'worktree.ps', params },
    { clientCapabilities }
  )
  if (!response.ok || !isPsResult(response.result)) {
    throw new Error(`worktree.ps failed: ${JSON.stringify(response)}`)
  }
  return response.result.worktrees[0].agents
}

function isPsResult(value: unknown): value is RuntimeWorktreePsResult {
  return typeof value === 'object' && value !== null && 'worktrees' in value
}

describe('worktree.ps chat identity', () => {
  it('sends chat rows as chat with the engine beside them to a reader that declared the capability', async () => {
    const agents = await psAgents({ limit: 10 }, [CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY])

    expect(agents).toEqual([
      { ...chatRow, agentType: 'chat', engine: 'claude', model: 'opus-5.5', chatProvider: true },
      terminalRow
    ])
  })

  it('treats the request parameter as an opt-in for a socket that declares nothing', async () => {
    const agents = await psAgents({ limit: 10, supportsChatProviderIdentity: true })

    expect(agents[0]).toMatchObject({ agentType: 'chat', engine: 'claude', chatProvider: true })
  })

  it.each([
    ['a socket that declares nothing', undefined],
    ['a reader with other capabilities only', []]
  ])('keeps the engine as the agent for %s', async (_name, capabilities) => {
    const agents = await psAgents({ limit: 10 }, capabilities)

    expect(agents).toEqual([agentRow({ paneKey: 'chat-pane' }), terminalRow])
    expect(agents[0]).not.toHaveProperty('chatProvider')
    expect(agents[0]).not.toHaveProperty('engine')
    expect(agents[0]).not.toHaveProperty('model')
  })
})
