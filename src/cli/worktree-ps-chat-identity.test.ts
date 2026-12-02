import { describe, expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../shared/runtime-types'
import { formatWorktreePsChatIdentity } from './worktree-ps-chat-identity'

function agentRow(over: Partial<RuntimeWorktreeAgentRow>): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab:leaf',
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: '',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1,
    updatedAt: 1,
    ...over
  }
}

describe('formatWorktreePsChatIdentity', () => {
  it('names the engine of a chat row and ignores terminal agents', () => {
    expect(
      formatWorktreePsChatIdentity([
        agentRow({ agentType: 'chat', engine: 'claude', chatProvider: true }),
        agentRow({ paneKey: 'tab:leaf-2', agentType: 'codex' })
      ])
    ).toBe('  chat (claude)')
  })

  it('lists each chat engine once', () => {
    expect(
      formatWorktreePsChatIdentity([
        agentRow({ agentType: 'chat', engine: 'claude' }),
        agentRow({ paneKey: 'tab:leaf-2', agentType: 'chat', engine: 'claude' }),
        agentRow({ paneKey: 'tab:leaf-3', agentType: 'chat', engine: 'codex' })
      ])
    ).toBe('  chat (claude), chat (codex)')
  })

  it('is empty when no row is a chat', () => {
    expect(formatWorktreePsChatIdentity(undefined)).toBe('')
    expect(formatWorktreePsChatIdentity([agentRow({})])).toBe('')
  })
})
