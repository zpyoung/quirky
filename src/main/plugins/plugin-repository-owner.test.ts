import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import { gitExecFileAsync } from '../git/runner'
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
  vi.mocked(gitExecFileAsync).mockReset()
})
afterEach(() => vi.useRealTimers())

it.each([
  {
    name: 'a local default branch',
    refs: ['refs/heads/main'],
    baseRef: 'refs/heads/main'
  },
  {
    name: "origin's default branch",
    refs: ['refs/remotes/origin/main', 'refs/heads/main'],
    baseRef: 'refs/remotes/origin/main'
  },
  {
    name: 'a configured remote base',
    configured: ' origin/develop ',
    refs: ['refs/remotes/origin/main', 'refs/remotes/origin/develop', 'refs/heads/develop'],
    baseRef: 'refs/remotes/origin/develop'
  },
  {
    name: 'a configured local base',
    configured: 'develop',
    refs: ['refs/remotes/origin/main', 'refs/remotes/origin/develop', 'refs/heads/develop'],
    baseRef: 'refs/heads/develop'
  },
  {
    name: 'a configured base on another remote',
    configured: 'upstream/develop',
    refs: ['refs/remotes/origin/main', 'refs/remotes/upstream/develop'],
    baseRef: 'refs/remotes/upstream/develop'
  },
  {
    name: 'the default branch when the configured base is gone',
    configured: 'refs/remotes/origin/gone',
    refs: ['refs/remotes/origin/main'],
    baseRef: 'refs/remotes/origin/main'
  },
  {
    name: 'the default branch when the configured base is a commit',
    configured: 'c'.repeat(40),
    refs: ['refs/remotes/origin/main'],
    baseRef: 'refs/remotes/origin/main'
  }
])('names $name as a base that a contains query can use', async ({ configured, refs, baseRef }) => {
  vi.mocked(gitExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'for-each-ref') {
      return { stdout: refs.map((ref) => `${ref}\0\n`).join(''), stderr: '' }
    }
    const revision = args.at(-1)?.replace('^{commit}', '') ?? ''
    const known = args[0] === 'merge-base' ? revision === baseRef : refs.includes(revision)
    if (!known && revision !== 'c'.repeat(40)) {
      throw Object.assign(new Error('not a valid object name'), { code: 128 })
    }
    return { stdout: 'd'.repeat(40), stderr: '' }
  })
  const repo = {
    id: 'web',
    path: '/repo',
    displayName: 'Web',
    badgeColor: '',
    addedAt: 0,
    worktreeBaseRef: configured
  }
  const inspect = repositoryInspector(
    { getRepo: () => repo },
    { getHostedReviewForBranch: async () => null }
  )
  const source = { projectKey: 'project:web', repoId: repo.id }

  expect(await inspect({ ...source, kind: 'default-base' })).toEqual({ state: 'base', baseRef })
  expect(await inspect({ ...source, kind: 'contains', commit: 'a'.repeat(40), baseRef })).toEqual({
    state: 'yes'
  })
})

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
