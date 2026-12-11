import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repo-types'
import { readAuthoredReviews } from './review-repositories'

const probe = vi.hoisted(() => ({
  remote: vi.fn(),
  knownHosts: vi.fn(),
  gitlab: vi.fn(),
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

beforeEach(() => {
  probe.remote.mockReset().mockResolvedValue(remoteUrl)
  probe.knownHosts.mockReset()
  probe.gitlab.mockReset()
  probe.githubIdentity.mockReset().mockResolvedValue(null)
})

it('requires a known GitLab authority with the exact port before issuing a background review read', async () => {
  const signal = new AbortController().signal
  probe.knownHosts.mockResolvedValueOnce(['gitlab.example.test'])
  await expect(readAuthoredReviews(repo, null, signal)).resolves.toBeNull()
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
  await expect(
    readAuthoredReviews(repo, { provider: 'gitlab', value: '2' }, signal)
  ).resolves.toMatchObject({ provider: 'gitlab', host, projectId: '12', accountId: '7' })
  expect(probe.gitlab).toHaveBeenCalledExactlyOnceWith(
    { host, path: 'groups/nested/project' },
    expect.objectContaining({ cwd: '/checkout', admissionTier: 'background' }),
    '2',
    signal
  )
})

it('does not resolve either provider when the local remote no longer matches the admitted repo', async () => {
  probe.remote.mockResolvedValueOnce(`https://${host}/groups/nested/other.git`)
  await expect(readAuthoredReviews(repo, null, new AbortController().signal)).resolves.toBeNull()
  expect(probe.knownHosts).not.toHaveBeenCalled()
  expect(probe.githubIdentity).not.toHaveBeenCalled()
})
