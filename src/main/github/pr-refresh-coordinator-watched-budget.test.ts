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

import { isBudgetedBackground } from './pr-refresh-candidate-policy'
import { makeCandidate, makePR } from './pr-refresh-coordinator-test-harness'

const { getPRForBranchOutcomeMock } = coordinatorMocks

describe('watched refreshes for bots', () => {
  beforeEach(() => {
    moduleMocks.resetPRRefreshCoordinatorMocks(coordinatorMocks)
    getPRForBranchOutcomeMock.mockImplementation(async () => ({
      kind: 'found',
      pr: makePR({ checksStatus: 'success' }),
      fetchedAt: Date.now()
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('count against the background budget like visible refreshes', () => {
    expect(isBudgetedBackground('watched')).toBe(true)
  })

  it('run with no window showing them, spaced by the shared background budget', async () => {
    const { enqueuePRRefresh } = await import('./pr-refresh-coordinator')
    for (let index = 0; index < 3; index++) {
      enqueuePRRefresh(
        makeCandidate({
          cacheKey: `/repo::feature/${index}`,
          branch: `feature/${index}`,
          worktreeId: `wt-${index}`
        }),
        'watched',
        20
      )
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(getPRForBranchOutcomeMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(getPRForBranchOutcomeMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(getPRForBranchOutcomeMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getPRForBranchOutcomeMock).toHaveBeenCalledTimes(3)
  })

  it('reach the outcome observers that turn them into PR events', async () => {
    const { addPRRefreshOutcomeObserver, enqueuePRRefresh } =
      await import('./pr-refresh-coordinator')
    const seen: string[] = []
    const stop = addPRRefreshOutcomeObserver((candidate, outcome) => {
      seen.push(`${candidate.worktreeId}:${outcome.kind}`)
    })
    enqueuePRRefresh(makeCandidate({ worktreeId: 'wt-watched' }), 'watched', 20)
    await vi.advanceTimersByTimeAsync(0)
    stop()
    expect(seen).toEqual(['wt-watched:found'])
  })
})
