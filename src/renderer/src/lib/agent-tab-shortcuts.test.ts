import { describe, expect, it } from 'vitest'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../shared/plugins/pi-bolt-agent-id'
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

describe('piBoltIsDefault', () => {
  it('is true only when Chat is the default agent on Pi-Bolt', () => {
    expect(
      piBoltIsDefault({ defaultAgentOpensChat: true, newChatEngine: { agent: PI_BOLT_AGENT_ID } })
    ).toBe(true)
  })

  it('is false for another engine, a non-chat default, or no settings', () => {
    expect(
      piBoltIsDefault({ defaultAgentOpensChat: true, newChatEngine: { agent: 'claude' } })
    ).toBe(false)
    expect(
      piBoltIsDefault({
        defaultAgentOpensChat: false,
        newChatEngine: { agent: PI_BOLT_AGENT_ID }
      })
    ).toBe(false)
    expect(piBoltIsDefault({ defaultAgentOpensChat: true })).toBe(false)
    expect(piBoltIsDefault(null)).toBe(false)
    expect(piBoltIsDefault(undefined)).toBe(false)
  })

  it('does not treat a stock Pi title or id as Pi-Bolt', () => {
    expect(piBoltIsDefault({ defaultAgentOpensChat: true, newChatEngine: { agent: 'pi' } })).toBe(
      false
    )
    expect(
      piBoltIsDefault({
        defaultAgentOpensChat: true,
        newChatEngine: { agent: 'pi-bolt-p0123456789' }
      })
    ).toBe(false)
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
