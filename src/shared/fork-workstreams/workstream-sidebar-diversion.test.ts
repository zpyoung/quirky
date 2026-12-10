import { describe, expect, it } from 'vitest'
import type { Workstream } from './workstream-types'
import { buildWorkstreamDiversion } from './workstream-sidebar-diversion'

type Input = Pick<Workstream, 'id' | 'archivedAt' | 'members' | 'home' | 'oneOff'>

function member(hostId: string, workspaceKey: `worktree:${string}`): Input['members'][number] {
  return {
    hostId,
    workspaceKey,
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: '2026-12-01T00:00:00.000Z',
    addedBy: 'orchestrator'
  }
}

function workstream(overrides: Partial<Input> & { id: string }): Input {
  return {
    archivedAt: null,
    members: [],
    home: { hostId: 'h1', workspaceKey: `folder:${overrides.id}-home`, folderPath: '/tmp/ws' },
    ...overrides
  }
}

describe('buildWorkstreamDiversion', () => {
  it('maps this host members and the home key to the workstream id', () => {
    const map = buildWorkstreamDiversion(
      [workstream({ id: 'ws_1', members: [member('h1', 'worktree:a')] })],
      'h1'
    )
    expect(Object.fromEntries(map)).toEqual({ 'worktree:a': 'ws_1', 'folder:ws_1-home': 'ws_1' })
  })

  it('contributes nothing for archived workstreams', () => {
    const map = buildWorkstreamDiversion(
      [
        workstream({
          id: 'ws_1',
          archivedAt: '2026-12-02T00:00:00.000Z',
          members: [member('h1', 'worktree:a')]
        })
      ],
      'h1'
    )
    expect(map.size).toBe(0)
  })

  it('contributes nothing for one-off runs', () => {
    const map = buildWorkstreamDiversion(
      [
        workstream({
          id: 'ws_1',
          members: [member('h1', 'worktree:a')],
          oneOff: {
            workspaceKey: 'worktree:a',
            hostId: 'h1',
            workspaceLabel: 'feature',
            goal: 'fix it',
            startedBy: { kind: 'user' },
            startedAt: '2026-12-02T00:00:00.000Z',
            outcome: null,
            prUrl: null
          }
        })
      ],
      'h1'
    )
    expect(map.size).toBe(0)
  })

  it('excludes members and homes on other hosts', () => {
    const map = buildWorkstreamDiversion(
      [
        workstream({
          id: 'ws_1',
          members: [member('h2', 'worktree:a'), member('h1', 'worktree:b')],
          home: { hostId: 'h2', workspaceKey: 'folder:home', folderPath: '/tmp/ws' }
        })
      ],
      'h1'
    )
    expect(Object.fromEntries(map)).toEqual({ 'worktree:b': 'ws_1' })
  })

  it('keeps the first workstream when two claim one key', () => {
    const map = buildWorkstreamDiversion(
      [
        workstream({ id: 'ws_1', members: [member('h1', 'worktree:a')] }),
        workstream({ id: 'ws_2', members: [member('h1', 'worktree:a')] })
      ],
      'h1'
    )
    expect(map.get('worktree:a')).toBe('ws_1')
  })
})
