import { beforeEach, describe, expect, it } from 'vitest'
import {
  githubMocks,
  reply,
  viewPR,
  restPull,
  ACME,
  QUIRKY,
  IN_REPO
} from './github-client-fixture'

import { getRepoSlug, getRepoUpstream } from './client/fetch/repo-slug-upstream'
import { getWorkItem } from './client/fetch/get-work-item'
import { getPullRequestPushTarget } from './client/lookup/pull-request-push-target'
import { resetPRForBranchMocks } from './client-test-harness'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  getOwnerRepoForRemoteMock,
  resolvePRRepositoryCandidatesMock,
  getRemoteUrlForRepoMock,
  gitExecFileAsyncMock
} = githubMocks

/** The REST PR read the push target is derived from: its head branch and head repository. */
function prHead(fullName: string, ref: string, host = 'github.com', extra = {}) {
  const [owner, name] = fullName.split('/')
  const repo = {
    full_name: fullName,
    name,
    clone_url: `https://${host}/${fullName}.git`,
    ssh_url: `git@${host}:${fullName}.git`,
    owner: { login: owner }
  }
  return reply({ ...extra, head: { ref, repo } })
}

const FORK = { owner: 'fork', repo: 'quirky' }

describe('getPRForBranch', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  it('resolves fork PR push target using the origin URL protocol', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(QUIRKY)
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(QUIRKY)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      prHead('prateek/quirky', 'prateek/fix-sidebar-agents-toggle')
    )
    getRemoteUrlForRepoMock.mockResolvedValueOnce('git@github.com:stablyai/quirky.git')

    const target = await getPullRequestPushTarget('/repo-root', 1738)

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', 'repos/stablyai/quirky/pulls/1738'],
      IN_REPO
    )
    expect(target).toEqual({
      pushTarget: {
        remoteName: 'pr-prateek-quirky',
        branchName: 'prateek/fix-sidebar-agents-toggle',
        remoteUrl: 'git@github.com:prateek/quirky.git'
      }
    })
  })

  it('pins explicit origin push-target lookup when upstream has the same PR number', async () => {
    getOwnerRepoMock.mockResolvedValue(FORK)
    resolvePRRepositoryCandidatesMock.mockResolvedValue({
      candidates: [{ owner: 'upstream', repo: 'quirky' }, FORK],
      headRepo: FORK
    })
    ghExecFileAsyncMock.mockResolvedValueOnce(prHead('contributor/quirky', 'contributor/fix'))
    getRemoteUrlForRepoMock.mockResolvedValueOnce('git@github.com:fork/quirky.git')

    await getPullRequestPushTarget('/repo-root', 1738, null, {}, 'origin')

    expect(resolvePRRepositoryCandidatesMock).not.toHaveBeenCalled()
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(['api', 'repos/fork/quirky/pulls/1738'], {
      cwd: '/repo-root',
      host: 'github.com'
    })
    expect(ghExecFileAsyncMock).not.toHaveBeenCalledWith(
      ['api', 'repos/upstream/quirky/pulls/1738'],
      expect.anything()
    )
  })

  it('surfaces maintainer_can_modify=false alongside a fork PR push target', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(QUIRKY)
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(QUIRKY)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      prHead('prateek/quirky', 'prateek/fix-sidebar-agents-toggle', 'github.com', {
        maintainer_can_modify: false
      })
    )
    getRemoteUrlForRepoMock.mockResolvedValueOnce('git@github.com:stablyai/quirky.git')

    await expect(getPullRequestPushTarget('/repo-root', 1738)).resolves.toEqual({
      pushTarget: {
        remoteName: 'pr-prateek-quirky',
        branchName: 'prateek/fix-sidebar-agents-toggle',
        remoteUrl: 'git@github.com:prateek/quirky.git'
      },
      maintainerCanModify: false
    })
  })

  it('uses origin for same-repository PR push targets', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(QUIRKY)
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(QUIRKY)
    ghExecFileAsyncMock.mockResolvedValueOnce(prHead('stablyai/quirky', 'fix-sidebar'))

    await expect(getPullRequestPushTarget('/repo-root', 1738)).resolves.toEqual({
      pushTarget: {
        remoteName: 'origin',
        branchName: 'fix-sidebar'
      }
    })
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('keeps getRepoSlug origin-based on a fork checkout (#7331)', async () => {
    // The slug is the checkout's own identity (renderer display, icon
    // autodetect); it must not flip to the upstream parent.
    getOwnerRepoForRemoteMock.mockImplementation(async (_repoPath: string, remoteName: string) =>
      remoteName === 'origin' ? { owner: 'fsdwen', repo: 'quirky' } : QUIRKY
    )
    // Why: getRepoSlug imports getOriginGitHubApiRepository; the suite bridge
    // prefers getOwnerRepoForRemote for origin, so set both seams.
    getOwnerRepoMock.mockResolvedValue({ owner: 'fsdwen', repo: 'quirky' })

    await expect(getRepoSlug('/repo-root')).resolves.toEqual({
      owner: 'fsdwen',
      repo: 'quirky',
      host: 'github.com'
    })
  })

  it('resolves a distinct upstream remote as the repo upstream', async () => {
    // getRepoUpstream probes origin then upstream via getOwnerRepoForRemote (#7331).
    getOwnerRepoMock.mockResolvedValue({ owner: 'tmchow', repo: 'quirky' })
    getOwnerRepoForRemoteMock.mockImplementation(async (_repoPath: string, remoteName: string) =>
      remoteName === 'origin' ? { owner: 'tmchow', repo: 'quirky' } : QUIRKY
    )

    // Why: the suite bridge returns getOwnerRepoForRemote fixtures as-is (no host pin).
    await expect(getRepoUpstream('/repo-root')).resolves.toEqual({
      owner: 'stablyai',
      repo: 'quirky'
    })

    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('does not treat a same-repository upstream remote as a fork', async () => {
    getOwnerRepoMock.mockResolvedValue({ owner: 'StablyAI', repo: 'Quirky' })
    getOwnerRepoForRemoteMock.mockImplementation(async (_repoPath: string, remoteName: string) =>
      remoteName === 'origin' ? { owner: 'StablyAI', repo: 'Quirky' } : QUIRKY
    )
    ghExecFileAsyncMock.mockResolvedValueOnce(reply({ isFork: false, parent: null }))

    await expect(getRepoUpstream('/repo-root')).resolves.toBeNull()

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      // Why: positional slugs are explicit about github.com too, so GH_HOST
      // cannot redirect them.
      ['repo', 'view', 'github.com/StablyAI/Quirky', '--json', 'isFork,parent'],
      { cwd: '/repo-root', host: 'github.com', timeout: 10_000, signal: expect.any(AbortSignal) }
    )
  })

  it('does not mark an upstream-only GitHub remote as a fork', async () => {
    // Missing origin short-circuits before the upstream probe.
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(null)

    await expect(getRepoUpstream('/repo-root')).resolves.toBeNull()

    expect(getOwnerRepoForRemoteMock).toHaveBeenCalledTimes(1)
    expect(getOwnerRepoForRemoteMock).toHaveBeenCalledWith('/repo-root', 'origin', undefined, {})
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('falls back to the GitHub parent when no upstream remote is configured', async () => {
    getOwnerRepoForRemoteMock
      .mockResolvedValueOnce({ owner: 'tmchow', repo: 'quirky' })
      .mockResolvedValueOnce(null)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply({ isFork: true, parent: { name: 'quirky', owner: { login: 'stablyai' } } })
    )

    await expect(getRepoUpstream('/repo-root')).resolves.toEqual({
      owner: 'stablyai',
      repo: 'quirky',
      // Why: fork parents live on the same server as the fork's origin.
      host: 'github.com'
    })
  })

  it('routes GHES push-target probes through the Enterprise host', async () => {
    const ghes = { owner: 'team', repo: 'quirky', host: 'github.acme-corp.com' }
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [ghes],
      headRepo: ghes
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(ghes)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      prHead('team/quirky', 'feature', 'github.acme-corp.com')
    )

    await expect(getPullRequestPushTarget('/repo-root', 7)).resolves.toEqual({
      pushTarget: { remoteName: 'origin', branchName: 'feature' }
    })
    // Why: the candidate probe must pin options.host so the runner targets the
    // Enterprise server instead of gh's default host.
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', 'repos/team/quirky/pulls/7'],
      expect.objectContaining({ host: 'github.acme-corp.com' })
    )
  })

  it('does not confuse same-slug PR repositories across GitHub hosts', async () => {
    const enterprise = { owner: 'team', repo: 'quirky', host: 'github.acme-corp.com' }
    const dotCom = { owner: 'team', repo: 'quirky', host: 'github.com' }
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [enterprise, dotCom],
      headRepo: dotCom
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(dotCom)
    getRemoteUrlForRepoMock.mockResolvedValueOnce('git@github.com:team/quirky.git')
    ghExecFileAsyncMock.mockResolvedValueOnce(
      prHead('team/quirky', 'feature', 'github.acme-corp.com')
    )

    await expect(getPullRequestPushTarget('/repo-root', 7)).resolves.toEqual({
      pushTarget: {
        remoteName: 'pr-team-quirky',
        branchName: 'feature',
        remoteUrl: 'git@github.acme-corp.com:team/quirky.git'
      }
    })
  })

  it('probes additional PR repo candidates when the first lookup is not found', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [FORK, QUIRKY],
      headRepo: FORK
    })
    getOwnerRepoForRemoteMock.mockResolvedValueOnce(FORK)
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 404: Not Found'))
      .mockResolvedValueOnce(prHead('fork/quirky', 'feature/test'))

    await expect(getPullRequestPushTarget('/repo-root', 1849)).resolves.toEqual({
      pushTarget: {
        remoteName: 'origin',
        branchName: 'feature/test'
      }
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      ['api', 'repos/fork/quirky/pulls/1849'],
      IN_REPO
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      ['api', 'repos/stablyai/quirky/pulls/1849'],
      IN_REPO
    )
  })

  it('probes the next PR work-item candidate after a permission denial', async () => {
    const upstream = { owner: 'upstream', repo: 'quirky', host: 'github.com' }
    const origin = { owner: 'fork', repo: 'quirky', host: 'github.com' }
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [upstream, origin],
      headRepo: origin
    })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('GraphQL: Resource not accessible by integration'))
      .mockRejectedValueOnce(new Error('GraphQL: Resource not accessible by integration'))
      .mockResolvedValueOnce(
        reply(
          viewPR(42, {
            title: 'Origin PR',
            url: 'https://github.com/fork/quirky/pull/42',
            labels: [],
            author: { login: 'octo' }
          })
        )
      )
      .mockRejectedValueOnce(new Error('metadata unavailable'))

    await expect(getWorkItem('/repo-root', 42, 'pr')).resolves.toMatchObject({
      number: 42,
      title: 'Origin PR',
      prRepo: origin
    })

    expect(ghExecFileAsyncMock.mock.calls[0][0]).toEqual(
      expect.arrayContaining(['pr', 'view', '--repo', 'upstream/quirky'])
    )
    expect(ghExecFileAsyncMock.mock.calls[1][0]).toEqual(['api', 'repos/upstream/quirky/pulls/42'])
    expect(ghExecFileAsyncMock.mock.calls[2][0]).toEqual(
      expect.arrayContaining(['pr', 'view', '--repo', 'fork/quirky'])
    )
  })

  it('normalizes reviewer avatars from REST pull request payloads', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        restPull(42, {
          labels: [],
          user: { login: 'author' },
          requested_reviewers: [
            { login: 'AmethystLiang', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' }
          ]
        })
      )
    )

    await expect(getWorkItem('/repo-root', 42, 'pr')).resolves.toMatchObject({
      reviewRequests: [
        {
          login: 'AmethystLiang',
          avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4'
        }
      ]
    })
  })
})
