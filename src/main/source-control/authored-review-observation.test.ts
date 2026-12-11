import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readGitHubAuthoredReviewPage } from '../github/client/list/authored-review-observations'
import { readGitLabAuthoredReviewPage } from '../gitlab/authored-review-observations'

const exec = vi.hoisted(() => ({ gh: vi.fn(), glab: vi.fn() }))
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

beforeEach(() => {
  exec.gh.mockReset()
  exec.glab.mockReset()
})

describe('authored GitHub reviews', () => {
  it('requires the exact repository and author, and rolls up checks only for the current head', async () => {
    exec.gh.mockResolvedValueOnce(asResponse(ghUser)).mockResolvedValueOnce(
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
      null,
      stop
    )
    expect(result).toMatchObject({
      host: github.host,
      projectId: ghRepo.id,
      accountId: ghUser.id,
      next: 'cursor'
    })
    expect(result.reviews.map(({ number, checks }) => [number, checks])).toEqual([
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

  it('discards otherwise valid results after an account switch or a partial GraphQL error', async () => {
    const data = {
      repository: ghRepo,
      search: { nodes: [ghReview], pageInfo: { hasNextPage: false, endCursor: null } }
    }
    exec.gh.mockResolvedValueOnce(asResponse(ghUser)).mockResolvedValueOnce(
      asResponse({
        data: { ...data, viewer: { ...ghUser, id: 'changed-user' } }
      })
    )
    await expect(readGitHubAuthoredReviewPage(github, {}, null, stop)).rejects.toThrow(/changed/)
    exec.gh.mockResolvedValueOnce(asResponse(ghUser)).mockResolvedValueOnce(
      asResponse({
        data: { ...data, viewer: ghUser },
        errors: [{ message: 'forbidden' }]
      })
    )
    await expect(readGitHubAuthoredReviewPage(github, {}, null, stop)).rejects.toThrow()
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
    const result = await readGitLabAuthoredReviewPage(gitlab, {}, null, stop)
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

  it('rejects a changed viewer at the end of a page', async () => {
    for (const value of [
      { id: 7 },
      { id: 80, path_with_namespace: gitlab.path },
      [{ ...mr, state: 'merged' }],
      { id: 8 }
    ]) {
      exec.glab.mockResolvedValueOnce(asResponse(value))
    }
    await expect(readGitLabAuthoredReviewPage(gitlab, {}, null, stop)).rejects.toThrow(
      /account changed/
    )
  })
})
