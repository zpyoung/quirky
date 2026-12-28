import { describe, expect, it } from 'vitest'

import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import {
  normalizeWorkspaceAgent,
  pickWorkspaceAgent,
  resolveWorkspaceAgentSelection,
  workspaceAgentLabel
} from './workspace-agent-selection'

describe('workspace agent selection', () => {
  it.each([
    ['uses an installed explicit default agent', 'codex', [], ['claude', 'codex'], 'codex'],
    [
      'falls back by desktop auto-pick order when the default is unavailable on the target host',
      'codex',
      [],
      ['claude'],
      'claude'
    ],
    ['skips a disabled preferred agent', 'codex', ['codex'], ['claude', 'codex'], 'claude'],
    [
      'skips disabled fallback agents',
      null,
      ['claude', 'codex', 'not-real'],
      ['claude', 'codex'],
      'blank'
    ],
    ['honors blank terminal as an explicit no-agent preference', 'blank', [], ['claude'], 'blank'],
    ['returns blank when no known agent was detected', null, [], ['unknown-agent'], 'blank'],
    ['shows the preferred agent while detection is pending', 'codex', [], null, 'codex'],
    ['shows the default agent while detection is pending', null, [], null, 'claude'],
    ['skips a disabled agent while detection is pending', 'codex', ['codex'], null, 'claude']
  ] as const)('%s', (_name, defaultTuiAgent, disabled, detected, expected) => {
    const settings = { defaultTuiAgent, disabledTuiAgents: [...disabled] }
    expect(pickWorkspaceAgent(settings, detected && new Set(detected))).toBe(expected)
  })

  it('picks Pi-Bolt only as the default chat when the roster offers it', () => {
    const settings = {
      defaultTuiAgent: 'codex' as const,
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    }
    expect(pickWorkspaceAgent(settings, new Set(['codex']), { piBoltAvailable: true })).toBe(
      'pi-bolt'
    )
    expect(pickWorkspaceAgent(settings, new Set(['codex']))).toBe('codex')
    expect(
      pickWorkspaceAgent(
        { ...settings, nativeChatProviders: { [PI_BOLT_AGENT_ID]: false } },
        new Set(['codex']),
        { piBoltAvailable: true }
      )
    ).toBe('codex')
    expect(normalizeWorkspaceAgent(PI_BOLT_AGENT_ID)).toBe('pi-bolt')
    expect(workspaceAgentLabel('pi-bolt')).toBe('Pi-Bolt')
  })

  it('normalizes legacy blank sentinel and labels known choices', () => {
    expect(normalizeWorkspaceAgent('__blank__')).toBe('blank')
    expect(workspaceAgentLabel('codex')).toBe('Codex')
  })

  it.each([
    {
      title: 'keeps automatic selection current while create selection is active',
      defaultTuiAgent: 'codex' as const,
      detected: ['claude', 'codex'],
      agent: null,
      overridden: false,
      expected: { agent: 'codex', overridden: false }
    },
    {
      title: 'preserves a valid user override',
      defaultTuiAgent: 'claude' as const,
      detected: ['claude', 'codex'],
      agent: 'codex' as const,
      overridden: true,
      expected: { agent: 'codex', overridden: true }
    },
    {
      title: 'falls back when a user override is unavailable after detection settles',
      defaultTuiAgent: 'codex' as const,
      detected: ['claude'],
      agent: 'codex' as const,
      overridden: true,
      expected: { agent: 'claude', overridden: false }
    },
    {
      title: 'does not repair inactive selection state',
      selectionActive: false,
      defaultTuiAgent: 'codex' as const,
      detected: ['codex'],
      agent: null,
      overridden: false,
      expected: { agent: null, overridden: false }
    }
  ])('$title', ({ selectionActive = true, defaultTuiAgent, detected, expected, ...rest }) => {
    expect(
      resolveWorkspaceAgentSelection({
        selectionActive,
        settings: { defaultTuiAgent },
        detectedAgentIds: new Set(detected),
        agent: rest.agent,
        overridden: rest.overridden
      })
    ).toEqual(expected)
  })
})
