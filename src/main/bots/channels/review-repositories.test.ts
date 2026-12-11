import { beforeEach, expect, it, vi } from 'vitest'
import type { BotReviewIdentity } from '../../../shared/bots/bot-review'
import type { Repo } from '../../../shared/repo-types'
import { identifyBotReviewSource, readAuthoredReviews } from './review-repositories'

const probe = vi.hoisted(() => ({
  remote: vi.fn(),
  knownHosts: vi.fn(),
  gitlab: vi.fn(),
  github: vi.fn(),
  identifyGitHub: vi.fn(),
  githubIdentity: vi.fn()
}))
vi.mock(import('../../git/remote-url-probe'), async (original) => ({
  ...(await original()),
  readRemoteUrl: probe.remote
}))
vi.mock(import('../../gitlab/gl-utils'), async (original) => ({
  ...(await original()),
  getGlabKnownHosts: probe.knownHosts
}))
vi.mock('../../gitlab/authored-review-observations', () => ({
  readGitLabAuthoredReviewPage: probe.gitlab
}))
vi.mock('../../github/client/list/authored-review-observations', () => ({
  identifyGitHubReviewSource: probe.identifyGitHub,
  readGitHubAuthoredReviewPage: probe.github
}))
vi.mock('../../github/github-api-repository', () => ({
  getGitHubApiRepositoryForRemote: probe.githubIdentity
}))

const host = 'gitlab.example.test:8443'
const remoteUrl = `https://${host}/groups/nested/project.git`
const repo: Repo = {
  id: 'repo',
  path: '/checkout',
  displayName: 'Project',
  badgeColor: '',
  addedAt: 0,
  gitRemoteIdentity: {
    remoteName: 'origin',
    remoteUrl,
    canonicalKey: `${host}/groups/nested/project`
  }
}
const gitlabIdentity: BotReviewIdentity = {
  provider: 'gitlab',
  host,
  projectId: '12',
  accountId: '7'
}

beforeEach(() => {
  probe.remote.mockReset().mockResolvedValue(remoteUrl)
  probe.knownHosts.mockReset()
  probe.gitlab.mockReset()
  probe.githubIdentity.mockReset().mockResolvedValue(null)
  probe.github.mockReset()
  probe.identifyGitHub.mockReset()
})

it('requires a known GitLab authority with the exact port before issuing a background review read', async () => {
  const signal = new AbortController().signal
  probe.knownHosts.mockResolvedValueOnce(['gitlab.example.test'])
  await expect(readAuthoredReviews(repo, gitlabIdentity, null, signal)).resolves.toBeNull()
  expect(probe.gitlab).not.toHaveBeenCalled()

  probe.knownHosts.mockResolvedValueOnce([host])
  probe.gitlab.mockResolvedValueOnce({
    provider: 'gitlab',
    host,
    project: 'groups/nested/project',
    projectId: '12',
    accountId: '7',
    reviews: [],
    next: null
  })
  await expect(readAuthoredReviews(repo, gitlabIdentity, '2', signal)).resolves.toMatchObject({
    provider: 'gitlab',
    host,
    projectId: '12',
    accountId: '7'
  })
  expect(probe.gitlab).toHaveBeenCalledExactlyOnceWith(
    { host, path: 'groups/nested/project' },
    expect.objectContaining({ cwd: '/checkout', admissionTier: 'background' }),
    gitlabIdentity,
    '2',
    signal
  )
})

it('does not resolve either provider when the local remote no longer matches the admitted repo', async () => {
  probe.remote.mockResolvedValueOnce(`https://${host}/groups/nested/other.git`)
  await expect(
    readAuthoredReviews(repo, gitlabIdentity, null, new AbortController().signal)
  ).resolves.toBeNull()
  expect(probe.knownHosts).not.toHaveBeenCalled()
  expect(probe.githubIdentity).not.toHaveBeenCalled()
})

it.each([false, true])(
  'uses the exact SSH GitHub route and registered account options when present (%s)',
  async (registered) => {
    const github = { host: 'github.com', owner: 'owner', repo: 'project' }
    const expected: BotReviewIdentity = {
      provider: 'github',
      host: github.host,
      projectId: 'project-id',
      accountId: 'actor-id'
    }
    const remoteUrl = 'git@github.com:owner/project.git'
    const binding = { host: github.host, user: 'owner' }
    const selected: Repo = {
      ...repo,
      gitRemoteIdentity: {
        remoteName: 'origin',
        remoteUrl,
        canonicalKey: 'github.com/owner/project'
      },
      ...(registered ? { ghAccount: binding } : {})
    }
    probe.remote.mockResolvedValue(remoteUrl)
    probe.githubIdentity.mockResolvedValue(github)
    probe.identifyGitHub.mockResolvedValue(expected)
    probe.github.mockResolvedValue({
      ...expected,
      project: 'owner/project',
      reviews: [],
      next: null
    })
    const { signal } = new AbortController()
    await expect(identifyBotReviewSource(selected, signal)).resolves.toEqual(expected)
    await expect(
      readAuthoredReviews(selected, expected, 'only-ours', signal)
    ).resolves.toMatchObject(expected)
    expect(probe.github).toHaveBeenCalledWith(
      github,
      {
        cwd: repo.path,
        admissionTier: 'background',
        ...(registered ? { ghAccount: binding } : {})
      },
      expected,
      'only-ours',
      signal
    )
  }
)
