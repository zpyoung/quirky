import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { coordinatorMocks, moduleMocks } = await vi.hoisted(async () => {
  const moduleMocks = await import('./pr-refresh-coordinator-test-mocks')
  return { coordinatorMocks: moduleMocks.createPRRefreshCoordinatorMocks(), moduleMocks }
})

vi.mock('electron', () => moduleMocks.electronModuleMock(coordinatorMocks))
vi.mock('./client', () => moduleMocks.clientModuleMock(coordinatorMocks))
vi.mock('./github-api-repository', () =>
  moduleMocks.githubApiRepositoryModuleMock(coordinatorMocks)
)
vi.mock('./rate-limit', () => moduleMocks.rateLimitModuleMock(coordinatorMocks))
vi.mock('../ipc/ui', () => moduleMocks.ipcUiModuleMock(coordinatorMocks))

import { makeCandidate, makePR } from './pr-refresh-coordinator-test-harness'
import type { GitHubPRRefreshCandidate } from '../../shared/github/pull-request-refresh-types'

const { getAllWebContentsMock, getPRForBranchOutcomeMock } = coordinatorMocks

function boardCandidate(id: string): GitHubPRRefreshCandidate {
  return makeCandidate({
    worktreeId: id,
    branch: id,
    cacheKey: `/repo::${id}`,
    isBoardOnly: true
  })
}

describe('board review refresh demand', () => {
  beforeEach(() => {
    moduleMocks.resetPRRefreshCoordinatorMocks(coordinatorMocks)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the sidebar’s normal follow-up ahead of 150 stale board cards in report order', async () => {
    const { reportVisiblePRRefreshCandidates } = await import('./pr-refresh-coordinator')
    const fetched: { branch: string; at: number }[] = []
    getPRForBranchOutcomeMock.mockImplementation(async (_repoPath: string, branch: string) => {
      fetched.push({ branch, at: Date.now() })
      return {
        kind: 'found',
        pr: makePR({ state: branch === 'sidebar' ? 'open' : 'merged', checksStatus: 'success' }),
        fetchedAt: Date.now()
      }
    })
    const board = Array.from({ length: 150 }, (_, index) => boardCandidate(`board-${150 - index}`))
    const sidebar = makeCandidate({
      worktreeId: 'sidebar',
      branch: 'sidebar',
      cacheKey: '/repo::sidebar'
    })
    reportVisiblePRRefreshCandidates([sidebar, ...board], 1, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetched).toEqual([{ branch: 'sidebar', at: 1_000 }])

    await vi.advanceTimersByTimeAsync(130_000)
    const sidebarFetches = fetched.filter((request) => request.branch === 'sidebar')
    expect(sidebarFetches).toHaveLength(2)
    expect(sidebarFetches[1].at - sidebarFetches[0].at).toBeLessThanOrEqual(130_000)
    expect(fetched[1].branch).toBe(board[0].branch)
    expect(fetched.some((request) => request.branch === board[149].branch)).toBe(false)

    await vi.advanceTimersByTimeAsync(60 * 60_000)
    const boardFetches = fetched.filter((request) => request.branch.startsWith('board-'))
    expect(boardFetches.map((request) => request.branch)).toEqual(
      board.map((candidate) => candidate.branch)
    )
  })

  it.each([undefined, false])(
    'preserves foreground ownership from another window (board flag: %s)',
    async (isBoardOnly) => {
      const { reportVisiblePRRefreshCandidates, clearVisiblePRRefreshWindow } =
        await import('./pr-refresh-coordinator')
      getAllWebContentsMock.mockReturnValue([1, 2].map((id) => ({ id, isDestroyed: () => false })))
      const fetched: string[] = []
      getPRForBranchOutcomeMock.mockImplementation(async (_repoPath: string, branch: string) => {
        fetched.push(branch)
        return { kind: 'found', pr: makePR({ checksStatus: 'success' }), fetchedAt: Date.now() }
      })
      const first = boardCandidate('first-board-card')
      const shared = boardCandidate('shared-sidebar-card')
      reportVisiblePRRefreshCandidates([first, shared], 1, 1)
      reportVisiblePRRefreshCandidates([{ ...shared, isBoardOnly }], 1, 2)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetched).toEqual([shared.branch])
      clearVisiblePRRefreshWindow(2)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetched).toEqual([shared.branch, first.branch])
    }
  )

  it('demotes an initial request when its foreground window closes before it runs', async () => {
    const { reportVisiblePRRefreshCandidates, clearVisiblePRRefreshWindow } =
      await import('./pr-refresh-coordinator')
    getAllWebContentsMock.mockReturnValue([1, 2].map((id) => ({ id, isDestroyed: () => false })))
    const fetched: string[] = []
    getPRForBranchOutcomeMock.mockImplementation(async (_repoPath: string, branch: string) => {
      fetched.push(branch)
      return {
        kind: 'found',
        pr: makePR({ state: 'merged', checksStatus: 'success' }),
        fetchedAt: Date.now()
      }
    })
    const first = boardCandidate('first-board-card')
    const shared = boardCandidate('shared-sidebar-card')
    reportVisiblePRRefreshCandidates([first, shared], 1, 1)
    reportVisiblePRRefreshCandidates([{ ...shared, isBoardOnly: false }], 1, 2)
    clearVisiblePRRefreshWindow(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetched).toEqual([first.branch])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetched).toEqual([first.branch, shared.branch])
  })

  it('promotes and demotes queued cards when the sidebar exposes or hides them', async () => {
    const { reportVisiblePRRefreshCandidates } = await import('./pr-refresh-coordinator')
    const fetched: string[] = []
    getPRForBranchOutcomeMock.mockImplementation(async (_repoPath: string, branch: string) => {
      fetched.push(branch)
      return {
        kind: 'found',
        pr: makePR({ state: 'merged', checksStatus: 'success' }),
        fetchedAt: Date.now()
      }
    })
    const first = boardCandidate('first-board-card')
    const promoted = boardCandidate('promoted-card')
    const demoted = boardCandidate('demoted-card')
    reportVisiblePRRefreshCandidates([first, promoted, { ...demoted, isBoardOnly: false }], 1, 1)
    reportVisiblePRRefreshCandidates([first, { ...promoted, isBoardOnly: false }, demoted], 2, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetched).toEqual([promoted.branch])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetched).toEqual([promoted.branch, first.branch, demoted.branch])
  })
})
