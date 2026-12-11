import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  identifyGitHubReviewSource,
  readGitHubAuthoredReviewPage
} from '../github/client/list/authored-review-observations'
import {
  identifyGitLabReviewSource,
  readGitLabAuthoredReviewPage
} from '../gitlab/authored-review-observations'
import type { BotReviewIdentity } from '../../shared/bots/bot-review'

type TestExec = (args: string[], options: unknown) => Promise<{ stdout: string; stderr: string }>
const exec = vi.hoisted(() => ({ gh: vi.fn<TestExec>(), glab: vi.fn<TestExec>() }))
vi.mock('../github/gh-utils', () => ({
  ghExecFileAsync: exec.gh,
  acquire: async () => {},
  release: () => {}
}))
vi.mock('../gitlab/gl-utils', () => ({
  glabExecFileAsync: exec.glab,
  acquire: async () => {},
  release: () => {}
}))

const head = 'a'.repeat(40)
const stop = new AbortController().signal
const gitlab = { host: 'gitlab.example.test:8443', path: 'engineering/subgroup/project' }
const github = { host: 'github.example.test', owner: 'engineering', repo: 'project' }
const ghUser = { id: 'user-id', login: 'quark' }
const ghRepo = { id: 'project-id', nameWithOwner: 'engineering/project' }
const githubIdentity: BotReviewIdentity = {
  provider: 'github',
  host: github.host,
  projectId: ghRepo.id,
  accountId: ghUser.id
}
const gitlabIdentity: BotReviewIdentity = {
  provider: 'gitlab',
  host: gitlab.host,
  projectId: '80',
  accountId: '7'
}
const ghReview = {
  number: 2,
  state: 'OPEN',
  isDraft: false,
  headRefOid: head,
  author: { id: ghUser.id },
  baseRepository: ghRepo,
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'FAILURE' } } }] }
}
const mr = {
  iid: 2,
  target_project_id: 80,
  author: { id: 7 },
  state: 'opened',
  sha: head,
  work_in_progress: true
}
const asResponse = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '' })
const githubProof = { data: { viewer: ghUser, repository: ghRepo } }

beforeEach(() => {
  exec.gh.mockReset()
  exec.glab.mockReset()
})

describe('authored GitHub reviews', () => {
  it('requires the exact repository and author, and rolls up checks only for the current head', async () => {
    exec.gh.mockResolvedValueOnce(asResponse(githubProof)).mockResolvedValueOnce(
      asResponse({
        data: {
          viewer: ghUser,
          repository: ghRepo,
          search: {
            nodes: [
              ghReview,
              { ...ghReview, number: 3, author: { id: 'different-user-id', login: ghUser.login } },
              { ...ghReview, number: 4, baseRepository: { ...ghRepo, id: 'different-repo-id' } },
              { ...ghReview, number: 5, headRefOid: 'b'.repeat(40) }
            ],
            pageInfo: { hasNextPage: true, endCursor: 'cursor' }
          }
        }
      })
    )
    const result = await readGitHubAuthoredReviewPage(
      github,
      { ghAccount: { host: github.host, user: ghUser.login } },
      githubIdentity,
      null,
      stop
    )
    expect(result).toMatchObject({
      host: github.host,
      projectId: ghRepo.id,
      accountId: ghUser.id,
      next: 'cursor'
    })
    expect(result?.reviews.map(({ number, checks }) => [number, checks])).toEqual([
      [2, 'red'],
      [5, null]
    ])
    expect(exec.gh).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        'search=repo:engineering/project is:pr author:quark sort:updated-desc'
      ]),
      expect.objectContaining({
        host: github.host,
        ghAccount: { host: github.host, user: ghUser.login }
      })
    )
  })

  it('identifies the stable viewer and project without loading reviews', async () => {
    exec.gh.mockResolvedValueOnce(asResponse(githubProof))
    await expect(identifyGitHubReviewSource(github, {}, stop)).resolves.toEqual(githubIdentity)
    const requests = exec.gh.mock.calls.map(([args]) => args)
    expect(requests).toHaveLength(1)
    expect(requests.flat().join(' ')).not.toMatch(/search\(|after=/)
  })

  it.each([
    ['default account', {}, { ...ghUser, id: 'another-id', login: 'other' }, ghRepo],
    [
      'registered account',
      { ghAccount: { host: github.host, user: ghUser.login } },
      { ...ghUser, id: 'another-id' },
      ghRepo
    ],
    ['same repository slug remapped', {}, ghUser, { ...ghRepo, id: 'replacement-repo' }]
  ] as const)(
    'does not send a stale search cursor for a changed %s',
    async (_, options, viewer, repository) => {
      exec.gh.mockResolvedValueOnce(asResponse({ data: { viewer, repository } }))
      await expect(
        readGitHubAuthoredReviewPage(github, options, githubIdentity, 'old-cursor', stop)
      ).resolves.toBeNull()
      expect(exec.gh.mock.calls.flatMap(([args]) => args).join(' ')).not.toMatch(/search\(|after=/)
    }
  )

  it('discards otherwise valid results after an account switch or a partial GraphQL error', async () => {
    const data = {
      repository: ghRepo,
      search: { nodes: [ghReview], pageInfo: { hasNextPage: false, endCursor: null } }
    }
    exec.gh.mockResolvedValueOnce(asResponse(githubProof)).mockResolvedValueOnce(
      asResponse({
        data: { ...data, viewer: { ...ghUser, id: 'changed-user' } }
      })
    )
    await expect(
      readGitHubAuthoredReviewPage(github, {}, githubIdentity, null, stop)
    ).rejects.toThrow(/changed/)
    exec.gh.mockResolvedValueOnce(asResponse(githubProof)).mockResolvedValueOnce(
      asResponse({
        data: { ...data, viewer: ghUser },
        errors: [{ message: 'forbidden' }]
      })
    )
    await expect(
      readGitHubAuthoredReviewPage(github, {}, githubIdentity, null, stop)
    ).rejects.toThrow()
  })
})

describe('authored GitLab reviews', () => {
  it('finds authored MRs without a branch or worktree and rejects mismatched authors and target projects', async () => {
    exec.glab.mockImplementation(async (args: string[]) => {
      const endpoint = args[3]
      expect(args.slice(0, 3)).toEqual(['api', '--hostname', gitlab.host])
      if (endpoint === 'user') {
        return asResponse({ id: 7, username: 'owner' })
      }
      if (endpoint === 'projects/engineering%2Fsubgroup%2Fproject') {
        return asResponse({ id: 80, path_with_namespace: gitlab.path })
      }
      if (endpoint?.startsWith('projects/80/merge_requests?')) {
        expect(endpoint).toContain('scope=created_by_me&author_id=7&page=1&per_page=6')
        return asResponse([
          mr,
          { ...mr, iid: 3, author: { id: 8 } },
          { ...mr, iid: 4, target_project_id: 81 },
          { ...mr, iid: 5 }
        ])
      }
      if (endpoint === 'projects/80/merge_requests/2') {
        return asResponse({ ...mr, pipeline: { sha: head, status: 'failed' } })
      }
      if (endpoint === 'projects/80/merge_requests/5') {
        return asResponse({ ...mr, iid: 5, author: { id: 8 } })
      }
      throw new Error(`Unexpected GitLab read: ${endpoint}`)
    })
    const result = await readGitLabAuthoredReviewPage(gitlab, {}, gitlabIdentity, null, stop)
    expect(result).toMatchObject({
      provider: 'gitlab',
      accountId: '7',
      projectId: '80',
      reviews: [
        {
          number: 2,
          state: 'draft',
          head,
          checks: 'red'
        }
      ]
    })
  })

  it('enrolls from the authenticated user and exact host project, without reading merge requests', async () => {
    exec.glab
      .mockResolvedValueOnce(asResponse({ id: 7 }))
      .mockResolvedValueOnce(asResponse({ id: 80, path_with_namespace: gitlab.path }))
    await expect(identifyGitLabReviewSource(gitlab, {}, stop)).resolves.toEqual(gitlabIdentity)
    expect(exec.glab.mock.calls.map(([args]) => args[3])).toEqual([
      'user',
      'projects/engineering%2Fsubgroup%2Fproject'
    ])
  })

  it.each([
    ['viewer', 8, 80],
    ['project at the same path', 7, 81]
  ])('never sends an old page to a different %s', async (_, account, project) => {
    exec.glab
      .mockResolvedValueOnce(asResponse({ id: account }))
      .mockResolvedValueOnce(asResponse({ id: project, path_with_namespace: gitlab.path }))
    await expect(
      readGitLabAuthoredReviewPage(gitlab, {}, gitlabIdentity, '2', stop)
    ).resolves.toBeNull()
    expect(exec.glab.mock.calls.map(([args]) => args[3]).join(' ')).not.toContain('merge_requests')
  })

  it('rejects a changed viewer at the end of a page', async () => {
    for (const value of [
      { id: 7 },
      { id: 80, path_with_namespace: gitlab.path },
      [{ ...mr, state: 'merged' }],
      { id: 8 }
    ]) {
      exec.glab.mockResolvedValueOnce(asResponse(value))
    }
    await expect(
      readGitLabAuthoredReviewPage(gitlab, {}, gitlabIdentity, null, stop)
    ).rejects.toThrow(/account changed/)
  })
})
