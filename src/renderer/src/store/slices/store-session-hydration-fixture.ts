import type { WorkspaceSessionState } from '../../../../shared/workspace-session-state-types'
import type { AppState } from '../types'
import { createTestStore, makeWorktree } from './store-test-helpers'

export const SESSION_REPO = {
  id: 'repo1',
  path: '/repo1',
  displayName: 'Repo 1',
  badgeColor: '#000',
  addedAt: 0
}

export function sessionWorktree(
  id: string,
  overrides: Partial<ReturnType<typeof makeWorktree>> = {}
) {
  return makeWorktree({ id, repoId: 'repo1', path: id.slice('repo1::'.length), ...overrides })
}

/** A store that knows `repo1` and the given workspaces, as at boot before a session hydrates. */
export function bootStore(worktreeIds: string[], state: Partial<AppState> = {}) {
  const store = createTestStore()
  store.setState({
    repos: [SESSION_REPO],
    worktreesByRepo: { repo1: worktreeIds.map((id) => sessionWorktree(id)) },
    ...state
  })
  return store
}

export function savedSession(
  overrides: Partial<WorkspaceSessionState> = {}
): WorkspaceSessionState {
  return {
    activeRepoId: 'repo1',
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...overrides
  }
}
