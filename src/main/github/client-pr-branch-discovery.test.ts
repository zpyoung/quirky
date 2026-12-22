import { beforeEach, describe, expect, it } from 'vitest'
import {
  githubMocks,
  reply,
  viewPR,
  restPull,
  prViewArgs,
  branchPullsArgs,
  ACME,
  QUIRKY,
  IN_REPO
} from './github-client-fixture'
import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { resetPRForBranchMocks } from './client-test-harness'
import { canShowGitHubPRAutoMergeControl } from '../../shared/github/pull-request-auto-merge-availability'
import { getPRForBranchOutcome } from './client/lookup/pr-for-branch-outcome'

const {
  execFileAsyncMock,
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  resolvePRRepositoryCandidatesMock,
  getOwnerRepoForRemoteMock,
  gitExecFileAsyncMock,
  noteRateLimitSpendMock
} = githubMocks

const PR_31259_URL = 'https://github.com/stablyai/quirky/pull/31259'
const SAFETY_COPY_HEAD = {
  ref: 'fix/editor-safety-copy',
  sha: 'e4353ead012043474fc723e50aea198a76d32979'
}
const PULL_REQUEST_RULED = reply({
  data: {
    repository: {
      autoMergeAllowed: true,
      mergeQueue: null,
      ref: { rules: { nodes: [{ type: 'PULL_REQUEST' }] } }
    }
  }
})

describe('getPRForBranch', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  it.each([
    { restEnabled: false, graphqlEnabled: true },
    { restEnabled: true, graphqlEnabled: false }
  ])(
    'uses exact GraphQL auto-merge state ($graphqlEnabled) over REST discovery ($restEnabled)',
    async ({ restEnabled, graphqlEnabled }) => {
      getOwnerRepoMock.mockResolvedValue(ACME)
      ghExecFileAsyncMock
        .mockResolvedValueOnce(
          reply([
            restPull(42, {
              mergeable: true,
              mergeable_state: 'blocked',
              auto_merge: restEnabled ? { merge_method: 'squash' } : null
            })
          ])
        )
        .mockResolvedValueOnce(
          reply(
            viewPR(42, {
              mergeStateStatus: 'BLOCKED',
              autoMergeRequest: graphqlEnabled ? { enabledAt: '2026-10-21T16:32:00Z' } : null
            })
          )
        )
        .mockResolvedValue(PULL_REQUEST_RULED)

      const pr = await getPRForBranch('/repo-root', 'feature/test')

      expect(pr).toMatchObject({ number: 42, autoMergeEnabled: graphqlEnabled })
    }
  )

  it.each([
    ['unstable', true, false],
    ['unstable', null, false],
    ['blocked', true, true],
    ['behind', true, true],
    ['dirty', false, false],
    ['unknown', null, false]
  ] as const)(
    'preserves REST %s eligibility when exact GraphQL lookup fails (mergeable=%s)',
    async (mergeable_state, mergeable, autoMergeAvailable) => {
      getOwnerRepoMock.mockResolvedValue(QUIRKY)
      ghExecFileAsyncMock
        .mockRejectedValueOnce(new Error('network unavailable'))
        .mockResolvedValueOnce(
          reply(
            restPull(31259, {
              html_url: PR_31259_URL,
              mergeable,
              mergeable_state,
              auto_merge: null,
              head: SAFETY_COPY_HEAD
            })
          )
        )
        .mockResolvedValue(PULL_REQUEST_RULED)

      const pr = await getPRForBranch('/repo-root', 'fix/editor-safety-copy', 31259)
      expect(pr).toMatchObject({
        mergeStateStatus: mergeable_state.toUpperCase(),
        autoMergeEnabled: false
      })
      if (!pr) {
        throw new Error('Expected a discovered PR')
      }
      expect(canShowGitHubPRAutoMergeControl(pr)).toBe(autoMergeAvailable)
    }
  )

  it('does not infer auto-merge eligibility from a branch list result when exact lookup fails', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply([
          restPull(31259, {
            html_url: PR_31259_URL,
            auto_merge: null,
            head: SAFETY_COPY_HEAD
          })
        ])
      )
      .mockRejectedValueOnce(new Error('network unavailable'))

    const pr = await getPRForBranch('/repo-root', 'fix/editor-safety-copy')
    expect(pr).toMatchObject({ number: 31259, mergeable: 'UNKNOWN', autoMergeEnabled: false })
    expect(pr?.mergeStateStatus).toBeUndefined()
    if (!pr) {
      throw new Error('Expected a discovered PR')
    }
    expect(canShowGitHubPRAutoMergeControl(pr)).toBe(false)
  })

  it('queries GitHub by head branch when the remote is on github.com', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([restPull(42, { mergeable: true })]))

    const pr = await getPRForBranch('/repo-root', 'refs/heads/feature/test')

    expect(getOwnerRepoMock).toHaveBeenCalledWith('/repo-root', undefined)
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      branchPullsArgs('acme/widgets', 'acme:feature/test'),
      IN_REPO
    )
    expect(pr?.number).toBe(42)
    expect(pr?.state).toBe('open')
    expect(pr?.mergeable).toBe('MERGEABLE')
    expect(pr?.prRepo).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(pr?.headRepo).toEqual({ owner: 'acme', repo: 'widgets' })
  })

  it('resolves fork PRs from the upstream PR repo with the origin head owner', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [QUIRKY, { owner: 'fork', repo: 'quirky' }],
      headRepo: { owner: 'fork', repo: 'quirky' }
    })
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply([
        restPull(1738, {
          html_url: 'https://github.com/stablyai/quirky/pull/1738',
          mergeable_state: 'clean'
        })
      ])
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test')

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      branchPullsArgs('stablyai/quirky', 'fork:feature/test'),
      IN_REPO
    )
    expect(pr).toMatchObject({
      number: 1738,
      prRepo: { owner: 'stablyai', repo: 'quirky' },
      headRepo: { owner: 'fork', repo: 'quirky' }
    })
  })

  it('uses REST branch lookup directly when origin head repo is known', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply([
        restPull(43, {
          title: 'REST branch lookup',
          mergeable: true,
          head: { ref: 'feature/test', sha: 'rest-head-oid' },
          base: { ref: 'main', sha: 'rest-base-oid' }
        })
      ])
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test')

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      branchPullsArgs('acme/widgets', 'acme:feature/test'),
      IN_REPO
    )
    expect(pr).toMatchObject({
      number: 43,
      title: 'REST branch lookup',
      state: 'open',
      url: 'https://github.com/acme/widgets/pull/43',
      checksStatus: 'neutral',
      mergeable: 'MERGEABLE',
      headSha: 'rest-head-oid'
    })
  })

  // GitHub serves a renamed repository under its old name, but reports the new name in the PR.
  function primeRenamedOriginBranchLookup(headRepoName: string): void {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'old-widgets' })
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply([
        restPull(44, {
          mergeable: true,
          head: {
            ref: 'feature/test',
            sha: 'renamed-head-oid',
            repo: { name: headRepoName, owner: { login: 'acme' } }
          },
          base: { ref: 'main', sha: 'renamed-base-oid' }
        })
      ])
    )
  }

  it('keeps a same-repository PR when origin still uses the pre-rename URL', async () => {
    primeRenamedOriginBranchLookup('widgets')

    const pr = await getPRForBranch('/repo-root', 'feature/test')

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      branchPullsArgs('acme/old-widgets', 'acme:feature/test'),
      IN_REPO
    )
    expect(pr).toMatchObject({ number: 44, url: 'https://github.com/acme/widgets/pull/44' })
  })

  it('still rejects a cross-repository head when origin uses the pre-rename URL', async () => {
    primeRenamedOriginBranchLookup('other-widgets')

    expect(await getPRForBranch('/repo-root', 'feature/test')).toBeNull()
  })

  it('prefers the open PR over a newer closed PR on the same branch', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply([
        restPull(5001, { state: 'closed', updated_at: '2026-03-29T00:00:00Z' }),
        restPull(5000, { updated_at: '2026-03-30T00:00:00Z' })
      ])
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test')

    expect(pr).toMatchObject({ number: 5000, state: 'open' })
  })

  it('falls back to the newest PR when none on the branch is open', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply([
        restPull(5001, { state: 'closed', updated_at: '2026-03-29T00:00:00Z' }),
        restPull(5000, { state: 'closed' })
      ])
    )

    const pr = await getPRForBranch('/repo-root', 'feature/test')

    expect(pr?.number).toBe(5001)
  })

  it('returns null for empty branch (e.g. during rebase with detached HEAD)', async () => {
    const pr = await getPRForBranch('/repo-root', '')
    expect(pr).toBeNull()
    // Should not call gh at all
    expect(execFileAsyncMock).not.toHaveBeenCalled()
  })

  it('returns null for refs/heads/ only branch (detached after strip)', async () => {
    const pr = await getPRForBranch('/repo-root', 'refs/heads/')
    expect(pr).toBeNull()
    expect(execFileAsyncMock).not.toHaveBeenCalled()
  })

  it('uses fallback PR number for empty branch when detached', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(viewPR(42, { title: 'Detached fallback lookup' }))
    )

    const pr = await getPRForBranch('/repo-root', '', null, null, 42)

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(prViewArgs(42, 'acme/widgets'), IN_REPO)
    expect(pr).toMatchObject({ number: 42, title: 'Detached fallback lookup' })
  })

  it('returns null when pr list returns an empty array', async () => {
    execFileAsyncMock
      .mockResolvedValueOnce({ stdout: 'git@github.com:acme/widgets.git\n' })
      .mockResolvedValueOnce({ stdout: '[]' })

    const pr = await getPRForBranch('/repo-root', 'no-pr-branch')

    expect(pr).toBeNull()
  })
})

describe('getPRForBranch with a tracked upstream remote', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  it.each([
    {
      name: 'uses the tracked upstream remote owner for fork branch lookup',
      branch: 'local-created-from-pr',
      tracked: 'fork/contributor/original',
      remote: 'fork',
      forkOwner: 'fork-owner',
      number: 78,
      headRefName: 'contributor/original',
      headSha: 'upstream-head-oid',
      listTitle: 'Fork upstream branch PR',
      title: 'Hydrated fork upstream branch PR'
    },
    {
      name: 'uses the tracked upstream remote owner when the fork branch name matches locally',
      branch: 'brennanb2025/worktree-remove-fix',
      tracked: 'brennan/brennanb2025/worktree-remove-fix',
      remote: 'brennan',
      forkOwner: 'brennanb2025',
      number: 6433,
      headRefName: 'brennanb2025/worktree-remove-fix',
      headSha: 'same-name-fork-head-oid',
      listTitle: 'Recover Windows worktree deletes from long paths',
      title: 'Recover Windows worktree deletes from long paths'
    }
  ])('$name', async (fork) => {
    const originFork = { owner: 'origin-owner', repo: 'quirky' }
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [QUIRKY, originFork],
      headRepo: originFork
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce({ owner: fork.forkOwner, repo: 'quirky' })
    const url = `https://github.com/stablyai/quirky/pull/${fork.number}`
    const head = { ref: fork.headRefName, sha: fork.headSha }
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(reply([]))
      .mockResolvedValueOnce(
        reply([
          restPull(fork.number, { title: fork.listTitle, html_url: url, mergeable: true, head })
        ])
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(fork.number, {
            title: fork.title,
            url,
            headRefName: fork.headRefName,
            headRefOid: fork.headSha
          })
        )
      )
    gitExecFileAsyncMock.mockResolvedValueOnce({
      stdout: `${fork.branch}\0${fork.tracked}\n`,
      stderr: ''
    })

    const pr = await getPRForBranch('/repo-root', fork.branch)

    expect(getOwnerRepoForRemoteMock).toHaveBeenCalledWith('/repo-root', fork.remote, undefined)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      branchPullsArgs('stablyai/quirky', `${fork.forkOwner}:${fork.headRefName}`),
      IN_REPO
    )
    expect(pr).toMatchObject({
      number: fork.number,
      title: fork.title,
      prRepo: { owner: 'stablyai', repo: 'quirky' },
      headRepo: { owner: fork.forkOwner, repo: 'quirky' }
    })
  })

  it('does not retry same-name tracked upstream lookup for the same head repo', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [ACME],
      headRepo: ACME
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([]))
    gitExecFileAsyncMock.mockResolvedValueOnce({
      stdout: 'feature/no-pr\0origin/feature/no-pr\n',
      stderr: ''
    })

    await expect(getPRForBranch('/repo-root', 'feature/no-pr')).resolves.toBeNull()

    expect(getOwnerRepoForRemoteMock).toHaveBeenCalledWith('/repo-root', 'origin', undefined)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      branchPullsArgs('acme/widgets', 'acme:feature/no-pr'),
      IN_REPO
    )
  })
})

describe('PR lookup conditional REST reads', () => {
  beforeEach(() => resetPRForBranchMocks(githubMocks))

  it('refreshes a missing branch immediately at zero primary cost when GitHub confirms it is unchanged', async () => {
    getOwnerRepoMock.mockResolvedValue(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce({ stdout: 'HTTP/2.0 200 OK\nEtag: "v1"\r\n\r\n[]' })
      .mockRejectedValueOnce(
        Object.assign(new Error('gh: HTTP 304'), { stdout: 'HTTP/2.0 304 Not Modified\n\n' })
      )
    expect((await getPRForBranchOutcome('/repo', 'feature/missing')).kind).toBe('no-pr')
    expect((await getPRForBranchOutcome('/repo', 'feature/missing')).kind).toBe('no-pr')
    expect(ghExecFileAsyncMock.mock.calls.map(([args]) => args)).toEqual([
      branchPullsArgs('acme/widgets', 'acme:feature/missing'),
      [
        'api',
        'repos/acme/widgets/pulls?head=acme%3Afeature%2Fmissing&state=all&per_page=10',
        '--include',
        '-H',
        'If-None-Match: "v1"'
      ]
    ])
    expect(noteRateLimitSpendMock.mock.calls).toEqual([['core']])
  })
})
