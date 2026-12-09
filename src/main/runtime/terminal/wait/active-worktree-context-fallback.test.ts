import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host'
import {
  activeSessionWorkspaceId,
  resolveStoredWorkspaceContext,
  type StoredWorkspaceContextStore
} from './active-worktree-context-fallback'

const REMOTE = toRuntimeExecutionHostId('server-1')
const repo = { id: 'repo-1', displayName: 'App', executionHostId: REMOTE }
const store: StoredWorkspaceContextStore = {
  getRepos: () => [repo],
  getWorktreeMetaForHost: (_id, hostId) =>
    hostId === REMOTE ? { displayName: 'Feature' } : undefined,
  getFolderWorkspaces: () => [
    { id: 'f1', name: 'Docs', folderPath: '/srv/docs', executionHostId: REMOTE },
    { id: 'f2', name: 'Mine', folderPath: '/Users/me/mine', executionHostId: 'local' }
  ]
}

describe('resolveStoredWorkspaceContext', () => {
  it('keeps the raw id and path of a remote worktree row', () => {
    expect(resolveStoredWorkspaceContext(store, 'repo-1::/srv/app', REMOTE)).toEqual({
      worktreeId: 'repo-1::/srv/app',
      path: '/srv/app',
      branch: '',
      displayName: 'Feature'
    })
  })

  it('describes a remote folder workspace by its scoped key', () => {
    expect(resolveStoredWorkspaceContext(store, 'folder:f1', REMOTE)).toMatchObject({
      worktreeId: 'folder:f1',
      path: '/srv/docs',
      displayName: 'Docs'
    })
  })

  it('never answers for a local focus, so a removed local worktree stays null', () => {
    expect(resolveStoredWorkspaceContext(store, 'repo-1::/srv/app', 'local')).toBeNull()
    expect(resolveStoredWorkspaceContext(store, 'folder:f2')).toBeNull()
  })

  it('does not borrow a row from another host', () => {
    expect(resolveStoredWorkspaceContext(store, 'repo-1::/srv/app', 'runtime:other')).toBeNull()
  })
})

describe('activeSessionWorkspaceId', () => {
  it('prefers the scoped key, which folder and remote focus set', () => {
    expect(
      activeSessionWorkspaceId({ activeWorkspaceKey: 'folder:f1', activeWorktreeId: null })
    ).toBe('folder:f1')
    expect(activeSessionWorkspaceId({ activeWorktreeId: 'repo-1::/a' })).toBe('repo-1::/a')
  })
})
