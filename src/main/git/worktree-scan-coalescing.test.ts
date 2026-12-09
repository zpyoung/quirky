import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListing from './worktree-listing'
import type { GitWorktreeInfo } from '../../shared/worktree/types'

const { readTranslatedWorktreeGraph, annotateSparseCheckoutStatus } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  annotateSparseCheckoutStatus: vi.fn(
    async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
  )
}))

vi.mock('./worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))

vi.mock('./worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListing>()
  return {
    ...actual,
    annotateSparseCheckoutStatus
  }
})

import {
  _resetWorktreeScanCacheForTests,
  bumpWorktreeScanGeneration,
  listWorktreeGraph,
  listWorktrees,
  listWorktreesSharedStrict,
  listWorktreesSharedStrictAllowingTrueEmpty
} from './worktree-scan-cache'

function mainRow(repoPath: string, head: string): GitWorktreeInfo {
  return {
    path: repoPath,
    head,
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true
  }
}

describe('worktree scan coalescing', () => {
  beforeEach(() => {
    _resetWorktreeScanCacheForTests()
    readTranslatedWorktreeGraph.mockReset()
    annotateSparseCheckoutStatus.mockClear()
  })

  afterEach(() => {
    _resetWorktreeScanCacheForTests()
  })

  it('coalesces concurrent worktree scans across all kinds and AbortSignals into one raw Git scan', async () => {
    let releaseScan!: (rows: GitWorktreeInfo[]) => void
    readTranslatedWorktreeGraph.mockImplementation(
      () =>
        new Promise<GitWorktreeInfo[]>((resolve) => {
          releaseScan = resolve
        })
    )
    const abortedController = new AbortController()
    const liveController = new AbortController()
    const repoPath = '/repos/coalesce-all-kinds'

    const pLenient = listWorktrees(repoPath)
    const pGraph = listWorktreeGraph(repoPath, { includeCreatePreparations: true })
    const pStrict = listWorktreesSharedStrict(repoPath, { signal: liveController.signal })
    const pStrictEmpty = listWorktreesSharedStrictAllowingTrueEmpty(repoPath)
    const pAborted = listWorktreesSharedStrict(repoPath, { signal: abortedController.signal })

    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)

    // Aborting one caller rejects only that caller without cancelling the shared Git scan.
    abortedController.abort(new Error('caller cancelled'))
    await expect(pAborted).rejects.toThrow('caller cancelled')

    releaseScan([
      mainRow(repoPath, 'a'.repeat(40)),
      { ...mainRow(`${repoPath}-wt-1`, 'b'.repeat(40)) }
    ])

    const results = await Promise.all([pLenient, pGraph, pStrict, pStrictEmpty])
    expect(results.map((rows) => rows.length)).toEqual([2, 2, 2, 2])
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  })

  it('still fences post-mutation scans into a fresh generation', async () => {
    const resolvers: ((rows: GitWorktreeInfo[]) => void)[] = []
    readTranslatedWorktreeGraph.mockImplementation(
      () =>
        new Promise<GitWorktreeInfo[]>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const repoPath = '/repos/gen-fence'
    const first = listWorktreesSharedStrict(repoPath)
    bumpWorktreeScanGeneration(repoPath)
    const second = listWorktreesSharedStrict(repoPath)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)

    resolvers[0]([mainRow(repoPath, '1'.repeat(40))])
    resolvers[1]([mainRow(repoPath, '2'.repeat(40))])
    expect((await first)[0]?.head).toBe('1'.repeat(40))
    expect((await second)[0]?.head).toBe('2'.repeat(40))
  })
})
