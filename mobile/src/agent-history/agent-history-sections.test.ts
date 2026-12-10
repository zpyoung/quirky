import { expect, it } from 'vitest'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import { buildMobileAgentHistorySections } from './agent-history-sections'

function row(
  id: string,
  agent: AiVaultSession['agent'],
  createdAt: string,
  updatedAt: string
): AiVaultSession {
  return {
    id,
    agent,
    sessionId: id,
    title: id,
    createdAt,
    updatedAt,
    modifiedAt: updatedAt,
    executionHostId: 'local',
    cwd: '/worktree',
    filePath: `/sessions/${id}.jsonl`,
    branch: null,
    model: null,
    codexHome: null,
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

it('filters to the selected agents within search results and can sort by creation instead of activity', () => {
  const older = '2026-11-01T00:00:00Z'
  const newer = '2026-11-02T00:00:00Z'
  const latest = '2026-11-03T00:00:00Z'
  const sessions = [
    row('Review with Claude', 'claude', newer, newer),
    row('Review with Codex', 'codex', older, latest),
    row('Review with Pi', 'pi', latest, latest),
    row('Unrelated work', 'claude', latest, latest)
  ]
  const visible = (sort: 'updated' | 'created', agents: readonly AiVaultSession['agent'][]) =>
    buildMobileAgentHistorySections(sessions, {
      query: 'Review',
      agents,
      sort,
      scope: 'all',
      scopeFilterPaths: [],
      activeWorktreePath: '/worktree',
      now: Date.parse(latest)
    }).flatMap(({ data }) => data.map(({ id }) => id))
  expect(visible('updated', ['claude', 'codex'])).toEqual([
    'Review with Codex',
    'Review with Claude'
  ])
  expect(visible('created', ['claude', 'codex'])).toEqual([
    'Review with Claude',
    'Review with Codex'
  ])
  expect(visible('created', [])).toEqual([])
})
