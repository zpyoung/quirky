import { describe, expect, it } from 'vitest'
import { ALL_TUI_AGENTS } from '../../../../shared/tui-agent-display-names'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../../../../shared/tui-agent-config'
import { getAgentCatalog, getAgentLabel } from '../../lib/agent-catalog'
import { agentKindForAgentType, agentTypeToIconAgent } from '../../lib/agent-status'
import {
  buildTabAgentLaunchOptions,
  buildTabAgentLaunchOptionsFromRows,
  findMatchingTabAgentLaunchOptions,
  orderTabLaunchAgents
} from './tab-agent-launch-options'

describe('tab agent launch options', () => {
  it('orders detected agents by the configured default first', () => {
    expect(orderTabLaunchAgents('codex', ['claude', 'codex', 'gemini'])).toEqual([
      'codex',
      'claude',
      'gemini'
    ])
  })

  it('excludes disabled agents from the launch list', () => {
    expect(orderTabLaunchAgents(null, ['claude', 'codex', 'openclaude'], ['openclaude'])).toEqual([
      'claude',
      'codex'
    ])
  })

  it('labels DeepSeek Build without offering it in the launch catalog', () => {
    expect(getAgentLabel('dsb')).toBe('DeepSeek Build')
    expect(agentTypeToIconAgent('dsb')).toBe('dsb')
    expect(agentKindForAgentType('dsb')).toBe('other')
    expect(isTuiAgent('dsb')).toBe(false)
    expect(Object.hasOwn(TUI_AGENT_CONFIG, 'dsb')).toBe(false)
    expect(ALL_TUI_AGENTS).not.toContain('dsb')
    expect(getAgentCatalog().map((entry) => entry.id)).not.toContain('dsb')
  })
  it('drops a disabled default agent instead of surfacing it first', () => {
    const ordered = orderTabLaunchAgents(
      'openclaude',
      ['claude', 'codex', 'openclaude'],
      ['openclaude']
    )
    expect(ordered).not.toContain('openclaude')
    expect(ordered).toEqual(['claude', 'codex'])
  })

  it('keeps a disabled agent out of new-tab search results', () => {
    const options = buildTabAgentLaunchOptions(
      orderTabLaunchAgents('codex', ['claude', 'codex', 'openclaude'], ['openclaude'])
    )
    expect(findMatchingTabAgentLaunchOptions('open', options).map((o) => o.agent)).toEqual([])
  })

  it('matches detected agents by id, label, command, and command override', () => {
    const options = buildTabAgentLaunchOptions(['claude', 'codex', 'antigravity'], {
      codex: 'codex-beta'
    })

    expect(
      findMatchingTabAgentLaunchOptions('Claude', options).map((option) => option.agent)
    ).toEqual(['claude'])
    expect(findMatchingTabAgentLaunchOptions('openai codex', options)).toEqual([])
    expect(
      findMatchingTabAgentLaunchOptions('codex-beta', options).map((option) => option.agent)
    ).toEqual(['codex'])
    expect(findMatchingTabAgentLaunchOptions('agy', options).map((option) => option.agent)).toEqual(
      ['antigravity']
    )
  })

  it('matches agents on a partial prefix so the launcher actually searches', () => {
    const options = buildTabAgentLaunchOptions(['claude', 'codex', 'gemini', 'antigravity'])

    // Each is one character short of the full agent name.
    expect(findMatchingTabAgentLaunchOptions('gemin', options).map((o) => o.agent)).toEqual([
      'gemini'
    ])
    expect(findMatchingTabAgentLaunchOptions('clau', options).map((o) => o.agent)).toEqual([
      'claude'
    ])
    expect(findMatchingTabAgentLaunchOptions('anti', options).map((o) => o.agent)).toEqual([
      'antigravity'
    ])
  })

  it('ranks an exact alias above weaker prefix matches', () => {
    const options = buildTabAgentLaunchOptions(['codex', 'copilot', 'codebuff'])

    // "co" prefixes all three; "codex" exactly matches one and must lead.
    expect(findMatchingTabAgentLaunchOptions('codex', options)[0]?.agent).toBe('codex')
    expect(findMatchingTabAgentLaunchOptions('co', options).map((o) => o.agent)).toEqual(
      expect.arrayContaining(['codex', 'copilot', 'codebuff'])
    )
  })

  it('does not match on a mid-string substring that would hijack file results', () => {
    const options = buildTabAgentLaunchOptions(['opencode', 'claude'])

    // "ode" is inside "opencode" but not a prefix — agents rank above files, so
    // a noisy mid-string hit must not surface.
    expect(findMatchingTabAgentLaunchOptions('ode', options)).toEqual([])
  })

  it('requires at least two characters before a prefix matches (no single-key flood)', () => {
    const options = buildTabAgentLaunchOptions(['claude', 'codex', 'copilot', 'cursor'])

    // A lone "c" must not surface (and auto-launch) an agent.
    expect(findMatchingTabAgentLaunchOptions('c', options)).toEqual([])
    // Two characters is enough to start searching.
    expect(findMatchingTabAgentLaunchOptions('co', options).map((o) => o.agent)).toEqual(
      expect.arrayContaining(['codex', 'copilot'])
    )
  })
})

it('projects the same label, unavailable reason and stable ID as static rows', () => {
  const unavailable = buildTabAgentLaunchOptionsFromRows([
    { kind: 'chat-unavailable', reason: 'ssh' },
    { kind: 'terminal', agent: 'claude' }
  ])
  expect(unavailable).toMatchObject([
    { id: 'chat', label: 'Chat', reason: 'Needs a Quirky host', disabled: true },
    { id: 'agent:claude', label: 'Claude', disabled: false }
  ])
  // Typing "chat" lists the disabled row, and an agent's name still launches its terminal.
  expect(findMatchingTabAgentLaunchOptions('chat', unavailable)[0]?.id).toBe('chat')
  expect(findMatchingTabAgentLaunchOptions('claude', unavailable)[0]?.id).toBe('agent:claude')
})

it('finds the Chat row by name and launches it for the engine it names', () => {
  const options = buildTabAgentLaunchOptionsFromRows([
    { kind: 'chat', engine: 'codex' },
    { kind: 'terminal', agent: 'claude' }
  ])

  expect(options[0]).toMatchObject({ id: 'chat', label: 'Chat', agent: 'codex' })
  expect(findMatchingTabAgentLaunchOptions('chat', options)[0]?.row).toEqual({
    kind: 'chat',
    engine: 'codex'
  })
})

it('finds Pi-Bolt separately from Pi and Chat, but never as a terminal', () => {
  const direct = { kind: 'chat', engine: PI_BOLT_AGENT_ID, direct: true } as const
  const options = buildTabAgentLaunchOptionsFromRows([
    { kind: 'chat', engine: 'codex' },
    direct,
    { kind: 'terminal', agent: 'pi' }
  ])
  for (const query of ['pi-bolt', 'pibolt', 'pi bolt']) {
    expect(findMatchingTabAgentLaunchOptions(query, options)[0]?.row).toEqual(direct)
  }
  expect(findMatchingTabAgentLaunchOptions('pi', options)[0]?.row).toEqual({
    kind: 'terminal',
    agent: 'pi'
  })
  expect(findMatchingTabAgentLaunchOptions('chat', options)[0]?.agent).toBe('codex')
})

describe("the Chat row of a plugin's agent", () => {
  it('keeps the plugin agent rather than standing in Claude', () => {
    const [option] = buildTabAgentLaunchOptionsFromRows([
      { kind: 'chat', engine: 'pi-bolt-p0123456789' }
    ])

    expect(option?.agent).toBe('pi-bolt-p0123456789')
  })
})
