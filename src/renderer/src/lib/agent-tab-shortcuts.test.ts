import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../shared/tui-agent'
import { listBoundAgentTabActions, resolveDefaultAgentForNewTab } from './agent-tab-shortcuts'

describe('listBoundAgentTabActions', () => {
  it('returns only agents whose per-agent action has a user-assigned chord', () => {
    expect(
      listBoundAgentTabActions(
        {
          'tab.newAgent.claude': ['Mod+Alt+Shift+C'],
          'tab.newAgent.codex': [],
          'tab.newTerminal': ['Mod+T']
        },
        []
      )
    ).toEqual([{ agent: 'claude', actionId: 'tab.newAgent.claude' }])
  })

  it('skips disabled agents even when their action is bound', () => {
    expect(
      listBoundAgentTabActions(
        {
          'tab.newAgent.claude': ['Mod+Alt+Shift+C'],
          'tab.newAgent.codex': ['Mod+Alt+Shift+X']
        },
        ['claude']
      )
    ).toEqual([{ agent: 'codex', actionId: 'tab.newAgent.codex' }])
  })

  it('returns nothing without overrides', () => {
    expect(listBoundAgentTabActions(undefined, [])).toEqual([])
    expect(listBoundAgentTabActions({}, null)).toEqual([])
  })
})

describe('resolveDefaultAgentForNewTab', () => {
  it('prefers the configured default agent when detected and enabled', () => {
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'codex',
        detectedAgentIds: ['claude', 'codex'],
        disabledTuiAgents: []
      })
    ).toBe('codex')
  })

  it('falls back to the auto-pick order when the default is blank', () => {
    // Why: 'blank' configures agent-less new workspaces, but an explicit
    // new-agent-tab chord still wants an agent.
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'blank',
        detectedAgentIds: ['codex', 'claude'],
        disabledTuiAgents: []
      })
    ).toBe('claude')
  })

  it.each<{ name: string; detected: TuiAgent[]; disabled: TuiAgent[]; expected: TuiAgent | null }>([
    {
      name: 'disabled saved agent',
      detected: ['codex', 'claude'],
      disabled: ['codex'],
      expected: 'claude'
    },
    {
      name: 'undetected or removed saved agent',
      detected: ['claude'],
      disabled: [],
      expected: 'claude'
    },
    { name: 'no detected agents', detected: [], disabled: [], expected: null },
    {
      name: 'all detected agents disabled',
      detected: ['claude'],
      disabled: ['claude'],
      expected: null
    }
  ])('selects $expected for a $name', ({ detected, disabled, expected }) => {
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'codex',
        detectedAgentIds: detected,
        disabledTuiAgents: disabled
      })
    ).toBe(expected)
  })

  it('skips disabled agents and returns null when nothing is launchable', () => {
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'claude',
        detectedAgentIds: ['claude'],
        disabledTuiAgents: ['claude']
      })
    ).toBeNull()
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: null,
        detectedAgentIds: null,
        disabledTuiAgents: []
      })
    ).toBeNull()
  })

  it('is Chat when Chat is the default agent, whatever is installed', () => {
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'codex',
        detectedAgentIds: null,
        disabledTuiAgents: ['codex'],
        defaultAgentOpensChat: true
      })
    ).toBe('chat')
  })

  it('keeps the real default agent when Chat is not the default', () => {
    expect(
      resolveDefaultAgentForNewTab({
        defaultTuiAgent: 'codex',
        detectedAgentIds: ['codex'],
        disabledTuiAgents: [],
        defaultAgentOpensChat: false
      })
    ).toBe('codex')
  })
})
