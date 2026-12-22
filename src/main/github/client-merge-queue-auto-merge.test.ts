import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  githubMocks,
  reply,
  viewPR,
  restPull,
  prViewArgs,
  QUIRKY,
  QUIRKY_DOTCOM,
  promptDisabled,
  ACME
} from './github-client-fixture'

import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { getWorkItemByOwnerRepo } from './client/fetch/get-work-item'
import { mergePR } from './client/merge/merge-pr'
import { resolveReviewThread } from './client/update/resolve-review-thread'
import { setPRAutoMerge } from './client/merge/pr-auto-merge'
import { updatePRTitle } from './client/update/pr-details'
import { _getMergeQueueCacheSizeForTests } from './client/detect/repository-merge-metadata-cache'
import { resetGraphQLRateLimitGuardMocks } from './client-test-harness'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  resolvePRRepositoryCandidatesMock,
  gitExecFileAsyncMock,
  rateLimitGuardMock,
  noteRateLimitSpendMock,
  acquireMock
} = githubMocks

const quirkyPR = (overrides: Record<string, unknown> = {}) =>
  viewPR(7, { url: 'https://github.com/stablyai/quirky/pull/7', ...overrides })
const APPROVED = { reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN', autoMergeRequest: null }
const repositoryReply = (repository: Record<string, unknown>) => reply({ data: { repository } })
const EMPTY = { stdout: '', stderr: '' }

/** The stack probe and identity read that precede every auto-merge mutation. */
const primeAutoMergeIdentity = (extra: Record<string, unknown> = {}) =>
  ghExecFileAsyncMock
    .mockResolvedValueOnce(reply({ stack: null }))
    .mockResolvedValueOnce(reply({ id: 'PR_kwDO123', headRefOid: 'head-oid', ...extra }))
const enableAutoMerge = (prNumber = 7) =>
  setPRAutoMerge('/repo-root', prNumber, true, 'squash', undefined, QUIRKY_DOTCOM)
const squashMerge = (repo: typeof QUIRKY | typeof QUIRKY_DOTCOM = QUIRKY_DOTCOM) =>
  mergePR('/repo-root', 7, 'squash', undefined, repo)
const graphqlCallsMade = () =>
  ghExecFileAsyncMock.mock.calls.filter(([args]) => args.includes('graphql'))
const someArgIncludes = (text: string) =>
  ghExecFileAsyncMock.mock.calls.some(([args]) => args.some((arg: string) => arg.includes(text)))

describe('GitHub GraphQL rate-limit guard', () => {
  beforeEach(() => {
    resetGraphQLRateLimitGuardMocks(githubMocks)
  })

  afterEach(() => vi.restoreAllMocks())

  it('uses explicit PR repo for merge and title mutations', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          number: 7,
          title: 'PR',
          state: 'open',
          head: { ref: 'feature', sha: 'head-oid' },
          base: { ref: 'main', sha: 'base-oid' },
          stack: null
        })
      )
      .mockResolvedValueOnce(reply(quirkyPR()))
      .mockResolvedValue(EMPTY)

    await expect(squashMerge()).resolves.toEqual({
      ok: true
    })
    await expect(
      updatePRTitle('/repo-root', 7, '  New title @literal  ', undefined, QUIRKY_DOTCOM)
    ).resolves.toBe(true)

    expect(getOwnerRepoMock).not.toHaveBeenCalled()
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      ['api', 'repos/stablyai/quirky/pulls/7', '--include'],
      {
        cwd: '/repo-root',
        host: 'github.com'
      }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(2, prViewArgs(7, 'stablyai/quirky'), {
      cwd: '/repo-root',
      host: 'github.com'
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['pr', 'merge', '7', '--squash', '--repo', 'stablyai/quirky'],
      promptDisabled({ cwd: '/repo-root', host: 'github.com' })
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      4,
      [
        'api',
        '-X',
        'PATCH',
        'repos/stablyai/quirky/pulls/7',
        '--raw-field',
        'title=  New title @literal  '
      ],
      { cwd: '/repo-root', host: 'github.com' }
    )
  })

  it('sets and disables PR auto-merge with explicit PR repos and SSH context', async () => {
    primeAutoMergeIdentity().mockResolvedValue(EMPTY)

    await expect(
      setPRAutoMerge('/remote/repo-root', 7, true, 'squash', 'ssh-1', QUIRKY_DOTCOM)
    ).resolves.toEqual({ ok: true })
    await expect(
      setPRAutoMerge('/remote/repo-root', 7, false, 'squash', 'ssh-1', QUIRKY_DOTCOM)
    ).resolves.toEqual({ ok: true })

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      ['api', 'repos/stablyai/quirky/pulls/7', '--include'],
      {
        host: 'github.com'
      }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      ['pr', 'view', '7', '--json', 'id,headRefOid,baseRefName', '--repo', 'stablyai/quirky'],
      { host: 'github.com' }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      expect.arrayContaining([
        'api',
        'graphql',
        '-f',
        'pullRequestId=PR_kwDO123',
        '-f',
        'mergeMethod=SQUASH',
        '-f',
        'expectedHeadOid=head-oid'
      ]),
      promptDisabled({ host: 'github.com' })
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      4,
      ['pr', 'merge', '7', '--disable-auto', '--repo', 'stablyai/quirky'],
      promptDisabled({ host: 'github.com' })
    )
    expect(ghExecFileAsyncMock.mock.calls[0]?.[1]).not.toHaveProperty('cwd')
  })

  it('enables auto-merge without invoking the direct merge command', async () => {
    primeAutoMergeIdentity().mockResolvedValue(EMPTY)

    await expect(enableAutoMerge()).resolves.toEqual({ ok: true })

    expect(someArgIncludes('enablePullRequestAutoMerge')).toBe(true)
    expect(
      ghExecFileAsyncMock.mock.calls.some(
        (call) =>
          call[0][0] === 'pr' && call[0][1] === 'merge' && (call[0] as string[]).includes('--auto')
      )
    ).toBe(false)
  })

  it('rejects auto-merge for GitHub-registered stacks', async () => {
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply({
        number: 202,
        title: 'Stack API',
        state: 'open',
        head: { ref: 'stack/api', sha: 'head-oid' },
        base: { ref: 'stack/models', sha: 'models-sha' },
        stack: { number: 51, position: 2, size: 2, base: { ref: 'main', sha: 'main-sha' } }
      })
    )

    await expect(enableAutoMerge(202)).resolves.toEqual({
      ok: false,
      error: 'GitHub does not support auto-merge for stacked pull requests.'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  const unstable =
    'gh: Pull request Pull request is in unstable status (enablePullRequestAutoMerge)'
  it.each([
    {
      name: 'translates the GitHub clean-status rejection into an actionable message',
      rejection: 'GraphQL: Pull request is in clean status',
      error: 'This pull request can already be merged. Use Merge instead of auto-merge.'
    },
    {
      name: 'preserves a provider rejection when eligibility changes before enabling auto-merge',
      rejection: unstable,
      error: `Failed to enable auto-merge for pull request: ${unstable}`
    }
  ])('$name', async ({ rejection, error }) => {
    primeAutoMergeIdentity().mockRejectedValueOnce(new Error(rejection))

    await expect(enableAutoMerge()).resolves.toEqual({ ok: false, error })
    expect(
      ghExecFileAsyncMock.mock.calls.some(([args]) => args[0] === 'pr' && args[1] === 'merge')
    ).toBe(false)
  })

  it('names a failed disable-auto-merge operation', async () => {
    ghExecFileAsyncMock.mockRejectedValueOnce(new Error('gh: pull request is already closed'))
    await expect(
      setPRAutoMerge('/repo-root', 7, false, 'squash', undefined, QUIRKY_DOTCOM)
    ).resolves.toEqual({
      ok: false,
      error: 'Failed to disable auto-merge for pull request: gh: pull request is already closed'
    })
  })

  it('preserves REST merge eligibility and an existing auto-merge request in PR details', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY)
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('GraphQL unavailable'))
      .mockResolvedValueOnce(
        reply(
          restPull(7, {
            html_url: 'https://github.com/stablyai/quirky/pull/7',
            mergeable: true,
            mergeable_state: 'blocked',
            auto_merge: { enabled_by: { login: 'octocat' }, merge_method: 'squash' },
            head: { ref: 'feature', sha: 'head-oid' },
            base: { ref: 'main' }
          })
        )
      )
      .mockResolvedValueOnce(reply({ reviewRequests: [], latestReviews: [] }))

    await expect(
      getWorkItemByOwnerRepo('/repo-root', QUIRKY_DOTCOM, 7, 'pr')
    ).resolves.toMatchObject({
      state: 'open',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      autoMergeEnabled: true
    })
  })

  it('uses the queue-aware gh merge path when the base branch has a merge queue', async () => {
    primeAutoMergeIdentity({ baseRefName: 'main' })
      .mockResolvedValueOnce(repositoryReply({ mergeQueue: { id: 'MQ_kw' } }))
      .mockResolvedValue(EMPTY)

    await expect(enableAutoMerge()).resolves.toEqual({ ok: true })

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      expect.arrayContaining(['api', 'graphql', '-f', 'branch=main']),
      { cwd: '/repo-root', host: 'github.com' }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      4,
      ['pr', 'merge', '7', '--auto', '--squash', '--repo', 'stablyai/quirky'],
      promptDisabled({ cwd: '/repo-root', host: 'github.com' })
    )
    expect(someArgIncludes('enablePullRequestAutoMerge')).toBe(false)
  })

  it('enqueues instead of gh pr merge --auto when a required merge queue disallows auto-merge', async () => {
    primeAutoMergeIdentity({ baseRefName: 'main' })
      .mockResolvedValueOnce(
        repositoryReply({ mergeQueue: { id: 'MQ_kw' }, autoMergeAllowed: false })
      )
      .mockResolvedValue(EMPTY)

    await expect(enableAutoMerge()).resolves.toEqual({ ok: true })

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(4)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      4,
      [
        'api',
        'graphql',
        '-f',
        expect.stringContaining('enqueuePullRequest('),
        '-f',
        'pullRequestId=PR_kwDO123',
        '-f',
        'expectedHeadOid=head-oid'
      ],
      promptDisabled({ cwd: '/repo-root', host: 'github.com' })
    )
  })

  it('blocks direct merge when GitHub reports required approval', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply({ stack: null }))
      .mockResolvedValueOnce(reply(quirkyPR({ ...APPROVED, reviewDecision: 'REVIEW_REQUIRED' })))

    await expect(squashMerge()).resolves.toEqual({
      ok: false,
      error: 'This pull request requires review approval before it can be merged.'
    })

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)
    expect(ghExecFileAsyncMock.mock.calls[2]?.[0]).toContain('graphql')
  })

  it('detects merge queues once per base branch and blocks direct merges', async () => {
    const prView = quirkyPR({ ...APPROVED, baseRefName: 'true' })
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply({ stack: null }))
      .mockResolvedValueOnce(reply(prView))
      .mockResolvedValueOnce(repositoryReply({ mergeQueue: { id: 'MQ_kw' } }))
      .mockResolvedValueOnce(reply({ stack: null }))
      .mockResolvedValueOnce(reply(prView))

    await expect(squashMerge()).resolves.toEqual({
      ok: false,
      error:
        'This pull request must be merged through GitHub merge queue. Use Merge when ready instead.'
    })
    await expect(squashMerge(QUIRKY)).resolves.toMatchObject({
      ok: false
    })

    expect(graphqlCallsMade()).toHaveLength(1)
    expect(ghExecFileAsyncMock.mock.calls[2]?.[0]).toEqual(
      expect.arrayContaining(['-f', 'owner=stablyai', '-f', 'repo=quirky', '-f', 'branch=true'])
    )
    expect(ghExecFileAsyncMock.mock.calls[2]?.[0]).not.toContain('-F')
  })

  it('caches unknown merge queue probes after GraphQL failures', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY)
    const prView = quirkyPR(APPROVED)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply(prView))
      .mockRejectedValueOnce(new Error('network is down'))
      .mockResolvedValueOnce({ stdout: '{}' })
      .mockResolvedValueOnce(reply(prView))
      .mockResolvedValueOnce({ stdout: '{}' })

    await expect(getPRForBranch('/repo-root', 'feature/test', 7)).resolves.toMatchObject({
      mergeQueueRequired: null
    })
    await expect(getPRForBranch('/repo-root', 'feature/test', 7)).resolves.toMatchObject({
      mergeQueueRequired: null
    })

    expect(graphqlCallsMade()).toHaveLength(1)
  })

  it('reuses repository metadata between PR details and sidebar refreshes', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY)
    const prView = quirkyPR(APPROVED)
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args.includes('graphql')) {
        return reply({
          data: { repository: { autoMergeAllowed: true, mergeQueue: { id: 'queue-id' } } }
        })
      }
      return reply(args[0] === 'pr' ? prView : { stack: null })
    })

    await expect(getWorkItemByOwnerRepo('/repo-root', QUIRKY, 7, 'pr')).resolves.toMatchObject({
      mergeQueueRequired: true,
      autoMergeAllowed: true
    })
    await expect(getPRForBranch('/repo-root', 'feature/test', 7)).resolves.toMatchObject({
      mergeQueueRequired: true,
      autoMergeAllowed: true
    })

    expect(graphqlCallsMade()).toHaveLength(1)
  })

  it('bounds merge metadata cache entries across many base branches', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY)
    let prViewCount = 0
    ghExecFileAsyncMock.mockImplementation(async (args) => {
      if (args.includes('graphql')) {
        return repositoryReply({ mergeQueue: null })
      }
      prViewCount += 1
      return reply(
        viewPR(prViewCount, {
          ...APPROVED,
          url: `https://github.com/stablyai/quirky/pull/${prViewCount}`,
          baseRefName: `base-${prViewCount}`
        })
      )
    })

    for (let i = 0; i < 260; i++) {
      await getPRForBranch('/repo-root', `feature/${i}`, i + 1)
    }

    expect(_getMergeQueueCacheSizeForTests()).toBe(256)
  })

  it('isolates merge metadata for the same slug on different GitHub hosts', async () => {
    const dotComRepo = { ...ACME, host: 'github.com' }
    const enterpriseRepo = { ...ACME, host: 'github.acme-corp.com' }
    resolvePRRepositoryCandidatesMock.mockResolvedValue({
      candidates: [dotComRepo, enterpriseRepo],
      headRepo: dotComRepo
    })
    const prView = viewPR(7)
    ghExecFileAsyncMock.mockImplementation(async (args, options) => {
      if (args.includes('graphql')) {
        const enterprise = options?.host === 'github.acme-corp.com'
        return repositoryReply({ mergeQueue: null, autoMergeAllowed: !enterprise })
      }
      return reply(prView)
    })

    const githubDotCom = await getWorkItemByOwnerRepo('/repo-root', dotComRepo, 7, 'pr')
    const enterprise = await getWorkItemByOwnerRepo('/repo-root', enterpriseRepo, 7, 'pr')

    expect(githubDotCom?.autoMergeAllowed).toBe(true)
    expect(enterprise?.autoMergeAllowed).toBe(false)
    expect(graphqlCallsMade()).toHaveLength(2)
    expect(graphqlCallsMade()[1]?.[1]).toEqual(
      expect.objectContaining({ host: 'github.acme-corp.com' })
    )
  })

  it('rejects explicit work-item lookups outside configured repository candidates', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [{ ...ACME, host: 'github.com' }],
      headRepo: { ...ACME, host: 'github.com' }
    })

    await expect(
      getWorkItemByOwnerRepo(
        '/repo-root',
        { owner: 'victim', repo: 'secrets', host: 'evil.example.test' },
        7,
        'pr'
      )
    ).resolves.toBeNull()

    expect(acquireMock).not.toHaveBeenCalled()
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('returns conflicting file details instead of running gh merge when PR is dirty', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply({ stack: null }))
      .mockResolvedValueOnce(reply(quirkyPR({ mergeable: 'CONFLICTING' })))
    gitExecFileAsyncMock
      .mockResolvedValueOnce({ stdout: '/repo-root/.git\n' })
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce({ stdout: 'latest-base-oid\n' })
      .mockResolvedValueOnce({ stdout: 'merge-base-oid\n' })
      .mockResolvedValueOnce({ stdout: '3\n' })
      .mockResolvedValueOnce({ stdout: 'result-tree-oid\u0000src/conflict.ts\u0000' })

    await expect(squashMerge()).resolves.toEqual({
      ok: false,
      error:
        'This pull request has merge conflicts and cannot be merged yet.\n' +
        '3 commits behind main (base commit: latest-).\n\n' +
        'Conflicting files:\n' +
        '- src/conflict.ts'
    })

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('does not run merge conflict preflight for SSH-backed repos', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply({ stack: null }))
      .mockResolvedValueOnce(reply(quirkyPR({ mergeable: 'CONFLICTING' })))
      .mockResolvedValueOnce(EMPTY)

    await expect(
      mergePR('/remote/repo-root', 7, 'squash', 'ssh-1', QUIRKY_DOTCOM)
    ).resolves.toEqual({ ok: true })

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['pr', 'merge', '7', '--squash', '--repo', 'stablyai/quirky'],
      promptDisabled()
    )
    expect(ghExecFileAsyncMock.mock.calls[0]?.[1]).not.toHaveProperty('cwd')
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('blocks review-thread resolve mutations before spawning gh when GraphQL is low', async () => {
    rateLimitGuardMock.mockReturnValue({
      blocked: true,
      remaining: 4,
      limit: 5000,
      resetAt: 1_800_000_000
    })

    await expect(resolveReviewThread('/repo-root', 'thread-1', true)).resolves.toBe(false)

    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    expect(noteRateLimitSpendMock).not.toHaveBeenCalled()
  })
})
