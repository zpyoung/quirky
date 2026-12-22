import { describe, expect, it } from 'vitest'
import { buildMobileSessionTabSnapshots } from './sync-runtime-graph/mobile-session-snapshots'
import {
  browserPage,
  browserWorkspace,
  makeGraphState,
  openFile,
  tabGroup
} from './sync-runtime-graph-test-harness'

const terminalIn = (worktreeId: string) => ({
  [worktreeId]: [{ id: 'term-1', title: 'Terminal 1' }]
})

describe('buildMobileSessionTabSnapshots', () => {
  it('does not publish state for a removed folder workspace', () => {
    const state = makeGraphState({
      folderWorkspaces: [],
      tabsByWorktree: terminalIn('folder:removed-folder')
    })

    expect(buildMobileSessionTabSnapshots(state)).toEqual([])
  })

  it('publishes state for a live folder workspace', () => {
    const folderKey = 'folder:live-folder'
    const state = makeGraphState({
      folderWorkspaces: [{ id: 'live-folder' }],
      tabsByWorktree: terminalIn(folderKey)
    })

    expect(buildMobileSessionTabSnapshots(state)).toEqual([
      expect.objectContaining({ worktree: folderKey })
    ])
  })

  it('evicts a removed folder workspace from the snapshot cache', () => {
    const liveState = makeGraphState({
      folderWorkspaces: [{ id: 'cache-eviction-folder' }],
      tabsByWorktree: terminalIn('folder:cache-eviction-folder')
    })
    const removedState = makeGraphState({
      folderWorkspaces: [],
      tabsByWorktree: liveState.tabsByWorktree
    })

    const initial = buildMobileSessionTabSnapshots(liveState)[0]!
    expect(buildMobileSessionTabSnapshots(removedState)).toEqual([])
    const restored = buildMobileSessionTabSnapshots(liveState)[0]!

    expect(restored.snapshotVersion).toBeGreaterThan(initial.snapshotVersion)
  })

  it('publishes a new instance identity when unchanged content is recreated', () => {
    const worktree = {
      id: 'wt-1',
      instanceId: 'old-instance',
      repoId: 'repo-1'
    }
    const base = makeGraphState({
      worktreesByRepo: { 'repo-1': [worktree] },
      tabsByWorktree: terminalIn('wt-1')
    })
    const initial = buildMobileSessionTabSnapshots(base)[0]!
    const recreated = makeGraphState({
      ...base,
      worktreesByRepo: { 'repo-1': [{ ...worktree, instanceId: 'new-instance' }] }
    })

    const next = buildMobileSessionTabSnapshots(recreated)[0]!

    expect(initial.worktreeInstanceId).toBe('old-instance')
    expect(next.worktreeInstanceId).toBe('new-instance')
    expect(next.snapshotVersion).toBeGreaterThan(initial.snapshotVersion)
  })

  it('publishes a cross-host id collision without an instance identity', () => {
    const duplicate = (hostId: string, instanceId: string) => ({
      id: 'wt-duplicate',
      repoId: 'repo-1',
      hostId,
      instanceId
    })
    const state = makeGraphState({
      worktreesByRepo: {
        'repo-1': [duplicate('local', 'local-instance'), duplicate('ssh:ssh-1', 'ssh-instance')]
      },
      tabsByWorktree: terminalIn('wt-duplicate')
    })

    const snapshots = buildMobileSessionTabSnapshots(state)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.worktree).toBe('wt-duplicate')
    expect(snapshots[0]?.worktreeInstanceId).toBeUndefined()
  })

  it('publishes browser and editor color + pin state from unified tabs', () => {
    const readme = openFile('README.md', { language: 'markdown' })
    const tab = (id: string, contentType: string, entityId: string, color: string) => ({
      id,
      entityId,
      groupId: 'group-1',
      worktreeId: 'wt-1',
      contentType,
      label: contentType,
      customLabel: null,
      color,
      sortOrder: 0,
      createdAt: 1,
      isPreview: false,
      isPinned: false
    })
    const url = 'https://example.com/'
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      groupsByWorktree: {
        'wt-1': [
          tabGroup('group-1', 'browser-tab-1', ['browser-tab-1', 'editor-tab-1'], ['browser-tab-1'])
        ]
      },
      unifiedTabsByWorktree: {
        'wt-1': [
          tab('browser-tab-1', 'browser', 'browser-workspace-1', '#3b82f6'),
          tab('editor-tab-1', 'editor', readme.id, '#16a34a')
        ]
      },
      browserTabsByWorktree: {
        'wt-1': [browserWorkspace('browser-workspace-1', url, 'Example Domain')]
      },
      browserPagesByWorkspace: {
        'browser-workspace-1': [browserPage('browser-workspace-1', url, 'Example Domain')]
      },
      openFiles: [readme]
    })

    const snapshot = buildMobileSessionTabSnapshots(state)[0]

    expect(snapshot?.tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'browser',
          id: 'browser-tab-1',
          color: '#3b82f6',
          isPinned: false
        }),
        expect.objectContaining({
          type: 'markdown',
          id: 'editor-tab-1',
          color: '#16a34a',
          isPinned: false
        })
      ])
    )
  })
})
