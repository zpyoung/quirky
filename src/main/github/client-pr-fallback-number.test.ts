import { beforeEach, describe, expect, it } from 'vitest'
import {
  githubMocks,
  reply,
  viewPR,
  restPull,
  prViewArgs,
  prListArgs,
  branchPullsArgs,
  ACME,
  QUIRKY,
  IN_REPO
} from './github-client-fixture'

import { getPRForBranchOutcome } from './client/lookup/pr-for-branch-outcome'
import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { resetPRForBranchMocks } from './client-test-harness'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  getOwnerRepoForRemoteMock,
  resolvePRRepositoryCandidatesMock,
  gitExecFileAsyncMock
} = githubMocks

const ORIGIN_FORK = { owner: 'origin-owner', repo: 'quirky' }

const primeQuirkyCandidate = (): void => {
  resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({ candidates: [QUIRKY], headRepo: null })
}

/** The branch-list entry and the exact view that follows it for one merged PR. */
function primeMergedBranchPR(number: number, repo: string, branch: string, title = 'PR'): void {
  const url = `https://github.com/${repo}/pull/${number}`
  const head = { ref: branch, sha: 'merged-head-oid' }
  ghExecFileAsyncMock
    .mockResolvedValueOnce(
      reply([
        restPull(number, {
          title,
          state: 'closed',
          merged_at: '2026-06-16T17:15:33Z',
          html_url: url,
          mergeable_state: 'clean',
          head
        })
      ])
    )
    .mockResolvedValueOnce(
      reply(
        viewPR(number, {
          title,
          url,
          state: 'MERGED',
          headRefName: branch,
          headRefOid: head.sha
        })
      )
    )
}

describe('getPRForBranch', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  it('prefers branch lookup over a fallback PR number', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply([
          restPull(43, {
            mergeable: true,
            head: { ref: 'feature/test', sha: 'branch-head-oid' },
            base: { ref: 'main', sha: 'branch-base-oid' }
          })
        ])
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(43, {
            title: 'Hydrated branch PR wins',
            baseRefOid: 'branch-base-oid',
            headRefOid: 'branch-head-oid'
          })
        )
      )

    const pr = await getPRForBranch('/repo-root', 'feature/test', null, null, 42)

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      branchPullsArgs('acme/widgets', 'acme:feature/test'),
      IN_REPO
    )
    expect(pr).toMatchObject({ number: 43, title: 'Hydrated branch PR wins' })
  })

  it('uses a fallback PR number only after branch lookup misses', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([])).mockResolvedValueOnce(
      reply(
        viewPR(42, {
          title: 'Fallback PR lookup',
          headRefName: 'contributor/original',
          headRefOid: 'fallback-head-oid'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test', null, null, 42)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      branchPullsArgs('acme/widgets', 'acme:feature/test'),
      IN_REPO
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(2, prViewArgs(42, 'acme/widgets'), IN_REPO)
    expect(pr).toMatchObject({ number: 42, title: 'Fallback PR lookup' })
  })

  it('reports upstream error when fallback branch discovery fails transiently then retry misses', async () => {
    primeQuirkyCandidate()
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 429: API rate limit exceeded'))
      .mockResolvedValueOnce(reply([]))

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')

    expect(outcome).toMatchObject({
      kind: 'upstream-error',
      errorType: 'rate_limited'
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      prListArgs('stablyai/quirky', 'feature/test'),
      IN_REPO
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      branchPullsArgs('stablyai/quirky', 'stablyai:feature/test'),
      IN_REPO
    )
  })

  it('propagates a Retry-After cooldown into the rate-limited retry schedule', async () => {
    primeQuirkyCandidate()
    // gh puts the diagnostic on `.stderr`; a secondary limit carries Retry-After.
    ghExecFileAsyncMock
      .mockRejectedValueOnce(
        Object.assign(new Error('gh exited with 1.'), {
          stderr: 'HTTP 403: You have exceeded a secondary rate limit\nRetry-After: 120'
        })
      )
      .mockResolvedValueOnce(reply([]))

    const before = Date.now()
    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')
    expect(outcome.kind).toBe('upstream-error')
    if (outcome.kind !== 'upstream-error') {
      throw new Error('expected upstream-error')
    }
    expect(outcome.errorType).toBe('rate_limited')
    // ~120s cooldown surfaced as both the manual gate and the auto-retry time.
    expect(outcome.retryDisabledUntil).toBeDefined()
    expect(outcome.nextAutoRetryAt).toBe(outcome.retryDisabledUntil)
    expect(outcome.retryDisabledUntil ?? 0).toBeGreaterThanOrEqual(before + 119_000)
    expect(outcome.retryDisabledUntil ?? 0).toBeLessThanOrEqual(Date.now() + 121_000)
  })

  it('reports no PR when fallback branch discovery cleanly misses', async () => {
    primeQuirkyCandidate()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([]))

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')

    expect(outcome.kind).toBe('no-pr')
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it('returns found when fallback branch discovery retry finds the PR', async () => {
    primeQuirkyCandidate()
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 429: API rate limit exceeded'))
      .mockResolvedValueOnce(
        reply([
          restPull(42, {
            html_url: 'https://github.com/stablyai/quirky/pull/42',
            mergeable: true,
            head: { ref: 'feature/test', sha: 'retry-head-oid' }
          })
        ])
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(42, {
            title: 'Hydrated retry branch PR',
            url: 'https://github.com/stablyai/quirky/pull/42',
            headRefOid: 'retry-head-oid'
          })
        )
      )

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')

    expect(outcome).toMatchObject({
      kind: 'found',
      pr: {
        number: 42,
        title: 'Hydrated retry branch PR',
        prRepo: { owner: 'stablyai', repo: 'quirky' }
      }
    })
  })

  it('lets fallback PR number recovery win after fallback branch queries throw', async () => {
    primeQuirkyCandidate()
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 429: API rate limit exceeded'))
      .mockRejectedValueOnce(new Error('HTTP 502: Bad Gateway'))
      .mockResolvedValueOnce(
        reply(
          viewPR(42, {
            title: 'Fallback number recovered PR',
            url: 'https://github.com/stablyai/quirky/pull/42',
            headRefOid: 'fallback-head-oid'
          })
        )
      )

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test', null, null, 42)

    expect(outcome).toMatchObject({
      kind: 'found',
      pr: {
        number: 42,
        title: 'Fallback number recovered PR'
      }
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      prViewArgs(42, 'stablyai/quirky'),
      IN_REPO
    )
  })

  it.each([
    {
      name: 'reports upstream error when fallback branch discovery has a network failure',
      failures: [
        'could not resolve host: api.github.com',
        'could not resolve host: api.github.com'
      ],
      errorType: 'network'
    },
    {
      name: 'reports a GitHub server error when fallback branch discovery receives 5xx responses',
      failures: ['HTTP 503: Service Unavailable', 'HTTP 502: Bad Gateway'],
      errorType: 'server_error'
    }
  ])('$name', async ({ failures, errorType }) => {
    primeQuirkyCandidate()
    for (const failure of failures) {
      ghExecFileAsyncMock.mockRejectedValueOnce(new Error(failure))
    }

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')

    expect(outcome).toMatchObject({ kind: 'upstream-error', errorType })
  })

  it('keeps a pending fallback branch error when a later candidate cleanly misses', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [QUIRKY, { owner: 'fork', repo: 'quirky' }],
      headRepo: null
    })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 429: API rate limit exceeded'))
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(reply([]))

    const outcome = await getPRForBranchOutcome('/repo-root', 'feature/test')

    expect(outcome).toMatchObject({
      kind: 'upstream-error',
      errorType: 'rate_limited'
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      prListArgs('fork/quirky', 'feature/test'),
      IN_REPO
    )
  })

  it('treats a merged branch lookup as a miss before using a fallback PR number', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    primeMergedBranchPR(5511, 'stablyai/quirky', 'feature/test')
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        viewPR(42, {
          title: 'Open fallback PR',
          headRefName: 'contributor/original',
          headRefOid: 'fallback-head-oid'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test', null, null, 42)

    expect(pr).toMatchObject({ number: 42, title: 'Open fallback PR' })
  })

  it('returns a merged PR when branch lookup and fallback point at the same PR', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    primeMergedBranchPR(5511, 'acme/widgets', 'feature/test', 'Merged current PR')
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        viewPR(5511, {
          title: 'Merged current PR',
          state: 'MERGED',
          headRefOid: 'merged-head-oid'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test', null, null, 5511)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      prViewArgs(5511, 'acme/widgets'),
      IN_REPO
    )
    expect(pr).toMatchObject({ number: 5511, state: 'merged', title: 'Merged current PR' })
  })

  it('does not carry a merged upstream branch head repo into a fallback PR number', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [QUIRKY],
      headRepo: ORIGIN_FORK
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce({ owner: 'fork-owner', repo: 'quirky' })
    gitExecFileAsyncMock.mockResolvedValueOnce({
      stdout: 'local-created-from-pr\0fork/contributor/original\n',
      stderr: ''
    })
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([]))
    primeMergedBranchPR(5511, 'stablyai/quirky', 'contributor/original')
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        viewPR(42, {
          title: 'Open fallback PR',
          url: 'https://github.com/stablyai/quirky/pull/42',
          headRefName: 'fresh/fallback',
          headRefOid: 'fallback-head-oid'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'local-created-from-pr', null, null, 42)

    expect(pr).toMatchObject({
      number: 42,
      title: 'Open fallback PR',
      headRepo: { owner: 'origin-owner', repo: 'quirky' }
    })
  })

  it('ignores merged PRs discovered only from a fallback PR number', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([])).mockResolvedValueOnce(
      reply(
        viewPR(5511, {
          state: 'MERGED',
          url: 'https://github.com/stablyai/quirky/pull/5511',
          headRefName: 'add-guide-for-mobile-emulator-use'
        })
      )
    )

    const pr = await getPRForBranch(
      '/repo-root',
      'add-guide-for-mobile-emulator-use',
      null,
      null,
      5511
    )

    expect(pr).toBeNull()
  })

  it('returns a merged fallback PR when visible fallback lifecycle is accepted', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([])).mockResolvedValueOnce(
      reply(
        viewPR(5511, {
          title: 'Merged visible fallback PR',
          state: 'MERGED',
          headRefName: 'deleted-head'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'deleted-head', null, null, 5511, {
      acceptMergedFallbackPR: true
    })

    expect(pr).toMatchObject({
      number: 5511,
      state: 'merged',
      title: 'Merged visible fallback PR'
    })
  })
})
