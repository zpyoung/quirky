import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../shared/worktree/types'

const { detectSparseCheckoutMock, readWorktreeListMock, readTranslatedWorktreeGraphMock } =
  vi.hoisted(() => ({
    detectSparseCheckoutMock: vi.fn(),
    readWorktreeListMock: vi.fn(),
    readTranslatedWorktreeGraphMock: vi.fn()
  }))

vi.mock('./worktree-sparse-state', () => ({
  detectSparseCheckout: detectSparseCheckoutMock,
  resolveGitCommonDir: vi.fn()
}))
vi.mock('./worktree-list-reader', () => ({
  readCheckedOutBranchRef: vi.fn(),
  readRepoCommonDirFromGit: vi.fn(),
  readRepoLocation: vi.fn(),
  readTranslatedWorktreeGraph: readTranslatedWorktreeGraphMock,
  readWorktreeHeadOid: vi.fn(),
  readWorktreeList: readWorktreeListMock
}))

import { __resetSparseCheckoutStateCacheForTests } from './worktree-sparse-checkout-cache'
import { listWorktreesStrict, listWorktreesUnshared } from './worktree-listing'

const ROW: GitWorktreeInfo = {
  path: '/wt/x',
  head: 'a'.repeat(40),
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false
}

describe('worktree listing sparse annotation', () => {
  beforeEach(() => {
    detectSparseCheckoutMock.mockReset()
    detectSparseCheckoutMock.mockResolvedValue(false)
    readWorktreeListMock.mockReset()
    readWorktreeListMock.mockResolvedValue([ROW])
    readTranslatedWorktreeGraphMock.mockReset()
    readTranslatedWorktreeGraphMock.mockResolvedValue([ROW])
    // The listing now reads through a repo-scoped cache; a warm entry would skip the probe.
    __resetSparseCheckoutStateCacheForTests()
  })

  it('probes sparse state for a strict listing', async () => {
    await listWorktreesStrict('/repo')

    expect(detectSparseCheckoutMock).toHaveBeenCalledWith('/wt/x')
  })

  it('probes sparse state for an unshared listing', async () => {
    await listWorktreesUnshared('/repo')

    expect(detectSparseCheckoutMock).toHaveBeenCalledWith('/wt/x')
  })
})
