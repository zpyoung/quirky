import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../src/shared/agent-status-types'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import type { MobileSessionTab } from './mobile-session-route-types'
import {
  getMobileSessionTabTitle,
  resolveMobileTerminalTabAgentId,
  resolveMobileTerminalTabOwnedAgentId
} from './mobile-terminal-tab-agent'

function agentStatus(
  agentType: string | undefined,
  state: AgentStatusEntry['state'] = 'working'
): AgentStatusEntry {
  return {
    state,
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    paneKey: 'tab-1:leaf-1',
    ...(agentType ? { agentType } : {}),
    stateHistory: []
  }
}

function terminalTab(
  title: string,
  options: {
    agentType?: string
    state?: AgentStatusEntry['state']
    id?: string
    launchAgent?: TuiAgent
  } = {}
): Extract<MobileSessionTab, { type: 'terminal' }> {
  return {
    type: 'terminal',
    id: options.id ?? 'tab-1',
    title,
    terminal: 'pty-1',
    isActive: true,
    ...(options.launchAgent ? { launchAgent: options.launchAgent } : {}),
    ...(options.agentType === undefined
      ? {}
      : { agentStatus: agentStatus(options.agentType, options.state) })
  }
}

describe('resolveMobileTerminalTabAgentId', () => {
  it.each<[string, string, Parameters<typeof terminalTab>[1], string | null]>([
    [
      'uses hook-reported agent identity before title fallback',
      'Terminal',
      { agentType: 'codex' },
      'codex'
    ],
    [
      'uses host launch identity before title fallback',
      'Terminal',
      { launchAgent: 'claude' },
      'claude'
    ],
    [
      'falls back to explicit terminal titles when hook identity is unavailable',
      '✦ Gemini CLI',
      {},
      'gemini'
    ],
    [
      'does not let title fallback override launch identity',
      'Codex ready',
      { launchAgent: 'claude' },
      'claude'
    ],
    [
      'lets a different agent reclaim a pane whose launched agent finished',
      'Codex ready',
      { agentType: 'claude', state: 'done', launchAgent: 'claude' },
      'codex'
    ],
    [
      'keeps an OMP-launched tab as OMP when its hook reports pi',
      'Terminal',
      { agentType: 'pi', launchAgent: 'omp' },
      'omp'
    ],
    [
      'treats unknown hook identity as unavailable',
      '✳ investigating',
      { agentType: 'unknown' },
      null
    ],
    [
      'falls back to the title past an unknown hook identity',
      'Codex ready',
      { agentType: 'unknown' },
      'codex'
    ]
  ])('%s', (_name, title, options, agent) => {
    expect(resolveMobileTerminalTabAgentId(terminalTab(title, options))).toBe(agent)
  })
})

describe('resolveMobileTerminalTabOwnedAgentId', () => {
  it('excludes display-only terminal titles from behavioral authority', () => {
    expect(resolveMobileTerminalTabOwnedAgentId(terminalTab('✦ Gemini CLI'))).toBeNull()
    expect(
      resolveMobileTerminalTabOwnedAgentId(terminalTab('Terminal', { launchAgent: 'gemini' }))
    ).toBe('gemini')
  })
})

describe('getMobileSessionTabTitle', () => {
  it.each<[string, string, Parameters<typeof terminalTab>[1], string]>([
    ['strips leading agent decorations when an icon is shown', '✦ Gemini CLI', {}, 'Gemini CLI'],
    ['falls back for glyph-only agent titles on mobile', '✳', { agentType: 'claude' }, 'Terminal'],
    [
      'strips decorations for launch-owned terminal tabs before hooks arrive',
      '✳ working',
      { launchAgent: 'claude' },
      'working'
    ],
    [
      'keeps generic status titles unstripped when no agent identity is known',
      '✳ investigating',
      {},
      '✳ investigating'
    ]
  ])('%s', (_name, title, options, expected) => {
    expect(getMobileSessionTabTitle(terminalTab(title, options))).toBe(expected)
  })

  it('preserves browser title fallbacks after moving the helper out of the route', () => {
    const blankBrowserTab: Extract<MobileSessionTab, { type: 'browser' }> = {
      type: 'browser',
      id: 'browser-1',
      title: '',
      url: 'about:blank',
      browserWorkspaceId: 'browser-workspace-1',
      browserPageId: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: true
    }

    expect(getMobileSessionTabTitle(blankBrowserTab)).toBe('New Browser')
  })

  it('labels structured agent-session tabs without terminal decoration rules', () => {
    expect(
      getMobileSessionTabTitle({
        type: 'agent-session',
        id: 'agent-tab-1',
        title: 'Codex Chat',
        sessionId: 'session-1',
        agent: 'codex',
        isActive: true
      })
    ).toBe('Codex Chat')
  })
  it('names an untitled Chat tab by its engine, and keeps a plain chat tab as Chat', () => {
    const tab = {
      type: 'agent-session' as const,
      id: 'agent-tab-1',
      title: '',
      sessionId: 'session-1',
      agent: 'claude',
      isActive: true
    }
    expect(getMobileSessionTabTitle({ ...tab, chatProvider: true })).toBe('Chat · Claude')
    expect(getMobileSessionTabTitle(tab)).toBe('Chat')
  })
})
