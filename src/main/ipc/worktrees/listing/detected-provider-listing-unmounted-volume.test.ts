import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'

const { listRepoWorktreesMock } = vi.hoisted(() => ({ listRepoWorktreesMock: vi.fn() }))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  app: { getPath: () => '/tmp/quirky-test' }
}))
vi.mock('../../../repo-worktrees', () => ({
  listRepoWorktreesForDetectedScan: listRepoWorktreesMock
}))
vi.mock('../../registered-worktree-roots-cache', () => ({
  getRegisteredWorktreeRootsRevision: () => 1,
  registerWorktreeRootsForRepo: vi.fn()
}))
vi.mock('../../../worktree-lineage-pruning', () => ({
  pruneLineageForMissingRepoWorktrees: vi.fn()
}))
vi.mock('./authoritative-local-worktree-metadata-pruning', () => ({
  pruneMetadataMissingFromAuthoritativeLocalScan: vi
    .fn()
    .mockResolvedValue({ scanGenerationCurrent: true, preservedMetadataCandidateIds: new Set() })
}))

const { listDetectedWorktreesForCapturedRepo } = await import('./detected-provider-listing')
const { __resetDetectedWorktreeScanCacheForTests } = await import('./detected-worktree-scan-cache')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only id, path, displayName and connectionId off the repo row.
const repo = { id: 'repo-local', path: '/repos/local', displayName: 'local' } as Repo

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only these store methods; the pruning that would need more is mocked above.
const store = {
  getRepo: () => repo,
  getRepos: () => [repo],
  getProjects: () => [],
  getSettings: () => ({}),
  getAllWorktreeMeta: () => ({}),
  getProjectHostSetups: () => [],
  getWorktreeMeta: () => undefined,
  setWorktreeMeta: vi.fn(),
  getAllWorktreeLineage: () => ({}),
  getAllWorkspaceLineage: () => ({}),
  removeWorktreeLineage: vi.fn(),
  captureNativeLocalWorktreeMetadataScanExpectation: () => undefined
} as never

function worktreeAt(path: string, prunable = false): GitWorktreeInfo {
  return {
    path,
    head: 'abc',
    branch: 'main',
    isBare: false,
    isMainWorktree: path === repo.path,
    ...(prunable ? { prunable } : {})
  }
}

describe('a listing with prunable worktrees', () => {
  beforeEach(() => {
    __resetDetectedWorktreeScanCacheForTests()
    listRepoWorktreesMock.mockReset()
  })

  it('hides every prunable row but names those whose volume may only be unmounted', async () => {
    listRepoWorktreesMock.mockResolvedValue([
      worktreeAt(repo.path),
      worktreeAt('/Volumes/X/unplugged', true),
      worktreeAt('/Volumes/Y/mounted'),
      worktreeAt('/work/deleted', true)
    ])

    const listing = await listDetectedWorktreesForCapturedRepo(store, repo, () => true)

    if (!listing || 'providerAbortStatus' in listing) {
      throw new Error('expected a listing')
    }
    expect(listing.authoritative).toBe(true)
    expect(listing.worktrees.map((worktree) => worktree.path)).toEqual([
      repo.path,
      '/Volumes/Y/mounted'
    ])
    expect(listing.unmountedWorktreeIds).toEqual(['repo-local::/Volumes/X/unplugged'])
  })
})
