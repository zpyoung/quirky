import { describe, expect, it } from 'vitest'

import {
  NEW_WORKTREE_BLANK_AGENT,
  newWorktreeAgentOptionFor,
  pickPreferredNewWorktreeAgent,
  resolveNewWorktreeAgentSelection
} from './new-worktree-agent-selection'

const claude = newWorktreeAgentOptionFor('claude')
const codex = newWorktreeAgentOptionFor('codex')
const blank = NEW_WORKTREE_BLANK_AGENT

type Selection = Parameters<typeof resolveNewWorktreeAgentSelection>[0]

describe('new worktree agent selection', () => {
  it.each<[string, Partial<Selection>, typeof claude, boolean]>([
    [
      'picks the preferred detected agent when there is no user override',
      {
        selectedAgent: claude,
        agentOverridden: false,
        runtimeSettings: { defaultTuiAgent: 'codex' }
      },
      codex,
      false
    ],
    ['keeps an available user override', { selectedAgent: codex }, codex, true],
    [
      'clears an unavailable user override after detection completes',
      { selectedAgent: codex, detectedAgentIds: new Set(['claude']) },
      claude,
      false
    ],
    [
      'clears a disabled user override after detection completes',
      {
        selectedAgent: codex,
        runtimeSettings: { defaultTuiAgent: 'claude', disabledTuiAgents: ['codex'] }
      },
      claude,
      false
    ],
    [
      'keeps blank terminal as an explicit override',
      { selectedAgent: blank, detectedAgentIds: new Set(['claude']) },
      blank,
      true
    ],
    [
      'leaves closed modal state untouched',
      { visible: false, selectedAgent: codex, detectedAgentIds: new Set(['claude']) },
      codex,
      true
    ]
  ])('%s', (_name, input, selectedAgent, agentOverridden) => {
    const resolved = resolveNewWorktreeAgentSelection({
      visible: true,
      selectedAgent: claude,
      agentOverridden: true,
      runtimeSettings: { defaultTuiAgent: 'claude' },
      detectedAgentIds: new Set(['claude', 'codex']),
      ...input
    })

    expect(resolved).toEqual({ selectedAgent, agentOverridden })
  })

  it('uses blank when no detected agent is known', () => {
    expect(pickPreferredNewWorktreeAgent({ defaultTuiAgent: null }, new Set()).id).toBe('__blank__')
  })
})
