import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { getHostedReviewForBranch } from '../source-control/hosted-review'
import { __resetHostedReviewBranchCacheForTests } from '../source-control/hosted-review-branch-cache'
import type { ForgeProvider } from '../source-control/forge-provider'
import { repositoryInspector } from './plugin-repository-owner'

const { reviewForBranch } = vi.hoisted(() => ({
  reviewForBranch: vi.fn<ForgeProvider['getReviewForBranch']>()
}))
vi.mock('../source-control/forge-provider', () => ({
  getForgeProviderForRepository: async () => ({ id: 'github', getReviewForBranch: reviewForBranch })
}))
vi.mock('../git/runner', () => ({ gitExecFileAsync: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-23T16:20:00Z')
  __resetHostedReviewBranchCacheForTests()
  reviewForBranch.mockReset()
})
afterEach(() => vi.useRealTimers())

it.each(['github', 'gitlab'] as const)(
  'rechecks a remembered missing %s review for a workstream after a new commit',
  async (provider) => {
    const repo = { id: 'web', path: '/repo', displayName: 'Web', badgeColor: '', addedAt: 0 }
    const runtime = {
      getHostedReviewForBranch: vi.fn<QuirkyRuntimeService['getHostedReviewForBranch']>(
        async (input) =>
          getHostedReviewForBranch({
            repoPath: repo.path,
            executionHostId: 'local',
            ...input
          })
      )
    }
    const inspect = repositoryInspector({ getRepo: () => repo }, runtime)
    const query = {
      projectKey: 'project:web',
      repoId: repo.id,
      kind: 'review',
      branch: 'ws/copy-whats-left',
      headCommit: 'a'.repeat(40)
    } as const
    reviewForBranch.mockResolvedValue(null)
    expect(await inspect(query)).toEqual({ state: 'none' })
    const review: HostedReviewInfo = {
      provider,
      number: 19,
      state: 'open',
      title: 'Copy what’s left',
      url: 'https://example.com/review/19',
      status: 'success',
      mergeable: 'MERGEABLE',
      updatedAt: '2026-12-23T16:27:44Z',
      headSha: 'b'.repeat(40),
      githubRepository: { owner: 'owner', repo: 'web' },
      gitlabProject: { host: 'gitlab.com', path: 'owner/web' }
    }
    reviewForBranch.mockResolvedValue(review)
    vi.setSystemTime('2026-12-23T16:32:54Z')
    expect(await inspect({ ...query, headCommit: 'c'.repeat(40) })).toEqual({
      state: 'open',
      identity: { provider, repo: 'owner/web', number: 19 },
      headSha: 'b'.repeat(40)
    })
    expect(await inspect({ ...query, headCommit: 'c'.repeat(40) })).toMatchObject({ state: 'open' })
    expect(reviewForBranch).toHaveBeenCalledTimes(2)
    expect(runtime.getHostedReviewForBranch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currentHeadOid: 'c'.repeat(40),
        active: true
      })
    )
  }
)
