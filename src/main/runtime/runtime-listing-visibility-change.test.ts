import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  const ipcMain = {
    on: vi.fn(() => ipcMain),
    removeListener: vi.fn(() => ipcMain),
    emit: vi.fn(() => true)
  }
  return {
    BrowserWindow: { fromId: vi.fn(() => null) },
    webContents: { fromId: vi.fn(() => null) },
    ipcMain,
    app: { getPath: vi.fn(() => '/tmp'), isPackaged: false }
  }
})

const localScanMock = vi.hoisted(() => vi.fn())
vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution: localScanMock
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  readRepoWorktreeAdminFingerprint: vi.fn(async () => null)
}))

import { QuirkyRuntimeService } from './quirky-runtime'

describe('runtime listing whose repo changes visibility while Git runs', () => {
  it('classifies rows by the visibility in force when it answers', async () => {
    const hidden = {
      id: 'repo-1',
      path: '/repos/local',
      displayName: 'local',
      badgeColor: 'blue',
      addedAt: 1,
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: false
    }
    let current = hidden
    const store = {
      getRepo: () => current,
      getRepos: () => [current],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: vi.fn(),
      removeWorktreeMeta: vi.fn(),
      getAllWorktreeLineage: () => ({}),
      getAllWorkspaceLineage: () => ({}),
      getSettings: () => ({
        workspaceDir: '/tmp/workspaces',
        nestWorkspaces: false,
        refreshLocalBaseRefOnWorktreeCreate: false,
        branchPrefix: 'none',
        branchPrefixCustom: ''
      }),
      getProjects: () => []
    }
    localScanMock.mockImplementation(async () => {
      current = { ...hidden, externalWorktreeVisibility: 'show' }
      return {
        ok: true,
        worktrees: [
          {
            path: '/elsewhere/external',
            head: 'abc',
            branch: 'refs/heads/external',
            isBare: false,
            isMainWorktree: false
          }
        ]
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub carries the reads a worktree listing makes.
    const runtime = new QuirkyRuntimeService(store as never)

    const detected = await runtime.listDetectedManagedWorktrees('id:repo-1')

    expect(detected.worktrees[0].visible).toBe(true)
  })
})
