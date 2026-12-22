import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import {
  buildMobileAgentHistoryResumeActionState,
  buildMobileAgentHistoryCard,
  isSessionInActiveWorktree
} from './agent-history-session-card'
import { buildMobileAgentHistorySections } from './agent-history-sections'
import { MOBILE_AI_VAULT_CAPABILITY } from './agent-history-capability'
import { shouldShowMobileCurrentWorktreeBadge } from './agent-history-current-worktree-badge'

const NOW = Date.parse('2026-06-29T00:00:00.000Z')

function session(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'claude:1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session-1',
    title: 'Implement vault filters',
    cwd: '/Users/ada/repo/app',
    branch: 'feature/vault',
    model: 'claude-sonnet-4-5',
    filePath: '/Users/ada/.claude/projects/session-1.jsonl',
    codexHome: null,
    createdAt: '2026-06-28T23:00:00.000Z',
    updatedAt: '2026-06-28T23:55:00.000Z',
    modifiedAt: '2026-06-28T23:55:00.000Z',
    messageCount: 4,
    totalTokens: 1200,
    previewMessages: [
      { role: 'user', text: 'add the scope tabs', timestamp: null },
      { role: 'assistant', text: 'done — tabs added', timestamp: null }
    ],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

describe('buildMobileAgentHistoryCard', () => {
  it('maps the card view-model with time-ago, label, and last message', () => {
    const card = buildMobileAgentHistoryCard(session(), '/Users/ada/repo/app', NOW)
    expect(card.agentLabel).toBe('Claude')
    expect(card.timeAgo).toBe('5m')
    expect(card.lastMessage).toBe('done — tabs added')
    expect(card.messageCount).toBe(4)
    expect(card.isCurrentWorktree).toBe(true)
  })

  it('omits the current-worktree badge when cwd is outside the active worktree', () => {
    const card = buildMobileAgentHistoryCard(session(), '/Users/ada/other', NOW)
    expect(card.isCurrentWorktree).toBe(false)
  })

  it('falls back to a title for empty session titles', () => {
    const card = buildMobileAgentHistoryCard(session({ title: '' }), null, NOW)
    expect(card.title).toBe('Untitled session')
    expect(card.isCurrentWorktree).toBe(false)
  })
})

describe('buildMobileAgentHistoryResumeActionState', () => {
  it('disables all resume buttons while one session is launching', () => {
    const state = buildMobileAgentHistoryResumeActionState(
      [session({ id: 'claude:1' }), session({ id: 'codex:2', agent: 'codex' })],
      'codex:2'
    )
    expect(state.get('claude:1')).toEqual({ disabled: true, loading: false })
    expect(state.get('codex:2')).toEqual({ disabled: true, loading: true })
  })

  it('keeps resume buttons enabled when no launch is in flight', () => {
    const state = buildMobileAgentHistoryResumeActionState([session({ id: 'claude:1' })], null)
    expect(state.get('claude:1')).toEqual({ disabled: false, loading: false })
  })
})

describe('isSessionInActiveWorktree', () => {
  it('matches a nested cwd inside the worktree path', () => {
    expect(
      isSessionInActiveWorktree({ cwd: '/Users/ada/repo/app/src' }, '/Users/ada/repo/app')
    ).toBe(true)
  })

  it('is false without a cwd or active path', () => {
    expect(isSessionInActiveWorktree({ cwd: null }, '/Users/ada/repo/app')).toBe(false)
    expect(isSessionInActiveWorktree({ cwd: '/Users/ada/repo/app' }, null)).toBe(false)
  })
})

const allScope = {
  query: '',
  scope: 'all' as const,
  scopeFilterPaths: [] as string[],
  activeWorktreePath: null,
  now: NOW
}

const at = (id: string, cwd: string) => session({ id, cwd })

describe('buildMobileAgentHistorySections', () => {
  const visibleIds = (
    sessions: AiVaultSession[],
    options: Partial<Parameters<typeof buildMobileAgentHistorySections>[1]>
  ) =>
    buildMobileAgentHistorySections(sessions, { ...allScope, ...options })
      .flatMap((section) => section.data)
      .map((card) => card.id)
      .sort()

  it('hides empty sessions by default and groups remaining by folder', () => {
    // Preview turns alone count as resumable content, so "empty" means neither.
    const empty = session({ id: 'claude:empty', messageCount: 0, previewMessages: [] })
    expect(visibleIds([session(), empty], { activeWorktreePath: '/Users/ada/repo/app' })).toEqual([
      'claude:1'
    ])
  })

  it('applies the search query across sections', () => {
    const match = session({ id: 'claude:2', title: 'Repair terminal tabs' })
    expect(visibleIds([session(), match], { query: 'repair' })).toEqual(['claude:2'])
  })

  // The host union widens, so the client narrows scoped tabs by cwd path-prefix.
  it.each([
    {
      title: 'narrows Workspace scope to sessions whose cwd is inside the active worktree path',
      sessions: [
        at('claude:in', '/Users/ada/repo/app/src'),
        at('claude:out', '/Users/ada/other-repo')
      ],
      scope: 'workspace' as const,
      scopeFilterPaths: ['/Users/ada/repo/app'],
      activeWorktreePath: '/Users/ada/repo/app',
      expected: ['claude:in']
    },
    {
      title: 'narrows Project scope to the active worktree plus same-repo sibling paths',
      sessions: [
        at('claude:active', '/Users/ada/repo/app'),
        at('claude:sibling', '/Users/ada/repo/app-feature/lib'),
        at('claude:foreign', '/Users/ada/unrelated')
      ],
      scope: 'project' as const,
      scopeFilterPaths: ['/Users/ada/repo/app', '/Users/ada/repo/app-feature'],
      activeWorktreePath: '/Users/ada/repo/app',
      expected: ['claude:active', 'claude:sibling']
    },
    {
      // Before worktree.ps resolves there are no paths; filtering then would empty the list.
      title: 'falls back to unnarrowed when a scoped tab has no scopeFilterPaths yet',
      sessions: [at('claude:a', '/Users/ada/repo/app'), at('claude:b', '/Users/ada/elsewhere')],
      scope: 'workspace' as const,
      scopeFilterPaths: [],
      activeWorktreePath: null,
      expected: ['claude:a', 'claude:b']
    },
    {
      title: 'shows all sessions under All scope regardless of path',
      sessions: [at('claude:a', '/Users/ada/repo/app'), at('claude:b', '/Users/ada/elsewhere')],
      scope: 'all' as const,
      scopeFilterPaths: [],
      activeWorktreePath: '/Users/ada/repo/app',
      expected: ['claude:a', 'claude:b']
    }
  ])('$title', ({ sessions, expected, title: _title, ...options }) => {
    expect(visibleIds(sessions, options)).toEqual(expected)
  })
})

describe('MOBILE_AI_VAULT_CAPABILITY', () => {
  it('stays in lockstep with the host AI_VAULT_RUNTIME_CAPABILITY string', () => {
    // Why: mobile's protocol-version copy lacks the host constant; this literal
    // must match src/shared/protocol-version.ts AI_VAULT_RUNTIME_CAPABILITY.
    expect(MOBILE_AI_VAULT_CAPABILITY).toBe('aiVault.v1')
  })
})

describe('shouldShowMobileCurrentWorktreeBadge', () => {
  it('hides the repeated current-worktree badge in Workspace scope', () => {
    expect(shouldShowMobileCurrentWorktreeBadge('workspace')).toBe(false)
  })

  it('keeps the badge in mixed Project and All scopes', () => {
    expect(shouldShowMobileCurrentWorktreeBadge('project')).toBe(true)
    expect(shouldShowMobileCurrentWorktreeBadge('all')).toBe(true)
  })
})
