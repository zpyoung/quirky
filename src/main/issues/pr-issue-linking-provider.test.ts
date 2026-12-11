import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueTarget } from '../../shared/rpc-contract/issues-params'
import type * as GitHubApiRepositoryModule from '../github/github-api-repository'
import type * as GitHubEnterpriseRepositoryModule from '../github/github-enterprise-repository'
import { resetMergedPRCommitMembershipCacheForTest } from '../github/merged-pr-commit-membership'
import { IssueStore } from './issue-store'
import {
  fixtureCatalog,
  fixtureRepo,
  fixtureWorktree,
  HUMAN,
  QUIRKY_TARGET
} from './issues-fixtures'
import { IssuesService } from './issues-service'
import { PullRequestIssueLinker } from './pr-issue-linking'
import {
  issuePullRequestCandidate,
  lookupIssuePullRequest,
  startIssuePullRequestPolling
} from './pr-issue-polling'

const { clientMocks, moduleMocks, verifyHost } = await vi.hoisted(async () => {
  const moduleMocks = await import('../github/client-test-mocks')
  return { clientMocks: moduleMocks.createGitHubClientMocks(), moduleMocks, verifyHost: vi.fn() }
})
vi.mock('../github/gh-utils', () => moduleMocks.ghUtilsModuleMock(clientMocks))
vi.mock('../git/runner', () => moduleMocks.gitRunnerModuleMock(clientMocks))
vi.mock('../github/rate-limit', () => moduleMocks.rateLimitModuleMock(clientMocks))
vi.mock('../github/github-api-repository', async (importOriginal) =>
  moduleMocks.githubApiRepositoryModuleMock(
    clientMocks,
    await importOriginal<typeof GitHubApiRepositoryModule>()
  )
)
vi.mock('../github/github-enterprise-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GitHubEnterpriseRepositoryModule>()),
  isGitHubHostAuthenticated: verifyHost
}))

const OWNER = 'example-owner'
const REPO = 'fixture'
const HOST = 'reviews.example'
const CONNECTION = 'fixture-ssh'
const NUMBER = 812
const URL = `https://${HOST}/${OWNER}/${REPO}/pull/${NUMBER}`
const HEAD = 'a'.repeat(40)
const OLD_HEAD = 'b'.repeat(40)
const WORKTREE = QUIRKY_TARGET.workspace
const repo = { ...fixtureRepo('repo-quirky', 'quirky', 'g-platform'), connectionId: CONNECTION }
const folder = { workspace: 'folder:f-notes' }
const otherProject = { workspace: 'repo-mobile::/work/mobile' }

function candidate(head = HEAD) {
  const worktree = {
    ...fixtureWorktree(WORKTREE, repo.id, 'p-quirky'),
    branch: 'refs/heads/local-alias',
    head,
    isArchived: true,
    linkedPR: NUMBER,
    linkedWorkItem: { provider: 'github', type: 'pr', number: NUMBER, title: 'Linked PR', url: URL }
  } satisfies Parameters<typeof issuePullRequestCandidate>[1]
  const result = issuePullRequestCandidate(repo, worktree, undefined)
  if (!result) {
    throw new Error('archived Git worktree must stay eligible')
  }
  return result
}

function provider() {
  const response = {
    owner: OWNER,
    host: HOST,
    state: 'OPEN',
    head: HEAD,
    confirmed: true,
    membership: true,
    title: 'Linked change',
    body: ''
  }
  const requests: string[] = []
  const gitReads: [string, string | null | undefined][] = []
  clientMocks.resolvePRRepositoryCandidatesMock.mockImplementation(
    async (path: string, connection: string | null | undefined) => {
      gitReads.push([path, connection])
      const remote = { owner: response.owner, repo: REPO, host: response.host }
      return { candidates: [remote], headRepo: remote }
    }
  )
  verifyHost.mockImplementation(
    async (host, path, connection) =>
      response.confirmed && host === HOST && path === repo.path && connection === CONNECTION
  )
  clientMocks.ghExecFileAsyncMock.mockImplementation(
    async (argv: string[], options: { host?: string; cwd?: string }) => {
      const host = options.host
      if (host !== response.host || options.cwd !== undefined) {
        throw new Error(`Unexpected provider execution scope: ${host} ${options.cwd}`)
      }
      if (
        argv[0] === 'pr' &&
        argv[1] === 'view' &&
        argv[2] === String(NUMBER) &&
        argv[3] === '--repo' &&
        argv[4] === `${response.owner}/${REPO}`
      ) {
        requests.push('view')
        return {
          stdout: JSON.stringify({
            number: NUMBER,
            title: response.title,
            state: response.state,
            url: `https://${host}/${response.owner}/${REPO}/pull/${NUMBER}`,
            statusCheckRollup: [
              { __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: null }
            ],
            updatedAt: '2026-12-01T00:00:00Z',
            isDraft: false,
            mergeable: 'MERGEABLE',
            baseRefName: 'main',
            headRefName: 'fixture/provider-ref',
            baseRefOid: 'c'.repeat(40),
            headRefOid: response.head
          })
        }
      }
      if (
        argv[0] === 'api' &&
        argv[1] === `repos/${response.owner}/${REPO}/pulls/${NUMBER}` &&
        argv[2] === '--jq'
      ) {
        requests.push('body')
        return { stdout: JSON.stringify({ body: response.body }) }
      }
      if (
        argv[0] === 'api' &&
        argv[1] === `repos/${response.owner}/${REPO}/commits/${HEAD}/pulls?per_page=100&page=1`
      ) {
        requests.push('membership')
        return { stdout: JSON.stringify(response.membership ? [] : {}) }
      }
      throw new Error(`Unexpected provider command: ${argv.join(' ')}`)
    }
  )
  return { response, requests, gitReads }
}

const databases: IssueStore[] = []
function issueService(ownership: 'owner' | 'other' | 'ambiguous' = 'owner') {
  const db = new IssueStore({ profileDirectory: ':memory:' })
  databases.push(db)
  return new IssuesService({
    db,
    catalog: () => {
      const catalog = fixtureCatalog()
      catalog.worktrees = catalog.worktrees.map((worktree) =>
        worktree.id === WORKTREE
          ? { ...worktree, hostId: ownership === 'other' ? 'ssh:elsewhere' : 'ssh:fixture-ssh' }
          : worktree
      )
      const owner = catalog.worktrees.find((worktree) => worktree.id === WORKTREE)
      if (ownership === 'ambiguous' && owner) {
        catalog.worktrees.push({ ...owner, hostId: 'ssh:elsewhere' })
      }
      return catalog
    }
  })
}

async function file(service: IssuesService, title: string, target: IssueTarget = QUIRKY_TARGET) {
  const result = await service.create({ target, kind: 'task', title }, HUMAN)
  if (result.kind !== 'created') {
    throw new Error('Expected a new issue')
  }
  return result.issue
}

beforeEach(() => {
  vi.clearAllMocks()
  resetMergedPRCommitMembershipCacheForTest()
})

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

describe('host PR reconciliation through the provider read path', () => {
  it('reconciles only the linked PR on the owning host and writes one final update', async () => {
    const { response, requests, gitReads } = provider()
    const service = issueService()
    const twinService = issueService('other')
    const linker = new PullRequestIssueLinker(service)
    const issue = await file(service, 'Owning host issue')
    const byBody = await file(service, 'Referenced by the linked provider body')
    const twin = await file(twinService, 'Other host with matching issue and workspace ids')
    const neighboring = await file(service, 'Neighboring Git project', otherProject)
    const note = await file(service, 'Folder issue', folder)
    expect(twin.id).toBe(issue.id)
    response.title = `Fixes ${issue.id}, ${neighboring.id}, ${note.id}`
    response.body = `Closes ${byBody.id}`
    const target = QUIRKY_TARGET
    vi.useFakeTimers()
    const stop = startIssuePullRequestPolling({
      candidates: async () => [candidate()],
      lookup: lookupIssuePullRequest,
      observe: (observation) => linker.observe(observation)
    })
    try {
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await service.get({ id: issue.id, target })).issue).toMatchObject({
        status: 'backlog',
        linkedWork: [
          {
            kind: 'pr',
            provider: 'github',
            number: NUMBER,
            url: URL,
            state: 'open',
            checks: 'pending'
          }
        ]
      })
      response.state = 'CLOSED'
      await vi.advanceTimersByTimeAsync(120_000)
      expect((await service.get({ id: issue.id, target })).issue).toMatchObject({
        status: 'backlog',
        linkedWork: [{ state: 'closed' }]
      })
      expect((await service.get({ id: byBody.id, target })).issue.status).toBe('backlog')

      response.state = 'MERGED'
      response.head = OLD_HEAD
      await vi.advanceTimersByTimeAsync(120_000)
      expect(requests).toContain('membership')
      expect((await service.get({ id: issue.id, target })).issue).toMatchObject({
        status: 'backlog',
        linkedWork: [{ state: 'closed' }]
      })

      response.head = HEAD
      await vi.advanceTimersByTimeAsync(120_000)
      const merged = (await service.get({ id: issue.id, target })).issue
      expect(merged).toMatchObject({ status: 'done', linkedWork: [{ url: URL, state: 'merged' }] })
      expect((await service.get({ id: byBody.id, target })).issue).toMatchObject({
        status: 'done',
        linkedWork: [{ url: URL, state: 'merged', via: 'body' }]
      })
      await vi.advanceTimersByTimeAsync(120_000)
      expect((await service.get({ id: issue.id, target })).issue).toEqual(merged)
      expect((await twinService.get({ id: twin.id, target })).issue).toEqual(twin)
      expect((await service.get({ id: neighboring.id, target: otherProject })).issue).toEqual(
        neighboring
      )
      expect((await service.get({ id: note.id, target: folder })).issue).toEqual(note)
      expect(gitReads).toEqual(Array.from({ length: 10 }, () => [repo.path, CONNECTION]))
      expect(requests).toEqual([
        'view',
        'body',
        'view',
        'view',
        'membership',
        'view',
        'body',
        'view'
      ])
    } finally {
      stop()
      vi.useRealTimers()
    }
  })

  it.each([
    { owner: 'other-owner', host: HOST },
    { owner: OWNER, host: 'another-review-host.example' }
  ])(
    'does not accept a same-number merge from $owner on $host instead of the linked ref',
    async (alternate) => {
      const { response, requests } = provider()
      const service = issueService()
      const issue = await file(service, 'Not closed by another repository')
      Object.assign(response, alternate, {
        confirmed: false,
        state: 'MERGED',
        title: `Fixes ${issue.id}`
      })
      const observation = await lookupIssuePullRequest(candidate(), new AbortController().signal)
      if (observation) {
        await new PullRequestIssueLinker(service).observe(observation)
      }
      expect(verifyHost).toHaveBeenCalledWith(HOST, repo.path, CONNECTION, {})
      expect(requests).toEqual([])
      expect((await service.get({ id: issue.id, target: QUIRKY_TARGET })).issue).toEqual(issue)
    }
  )

  it('does not resolve a linked merge if the current head cannot be confirmed', async () => {
    const { response, requests } = provider()
    const service = issueService()
    const issue = await file(service, 'May be work on a reused ref')
    Object.assign(response, {
      state: 'MERGED',
      head: OLD_HEAD,
      membership: false,
      title: `Fixes ${issue.id}`
    })
    const result = await lookupIssuePullRequest(candidate(), new AbortController().signal)
    if (result) {
      await new PullRequestIssueLinker(service).observe(result)
    }
    expect(requests).toContain('membership')
    expect((await service.get({ id: issue.id, target: QUIRKY_TARGET })).issue).toEqual(issue)
  })

  it.each(['other', 'ambiguous'] as const)(
    'leaves an issue unchanged when the catalog has %s ownership of its worktree id',
    async (ownership) => {
      const { response, requests } = provider()
      const service = issueService(ownership)
      const issue = await file(service, 'Do not move across hosts')
      Object.assign(response, { state: 'MERGED', title: `Fixes ${issue.id}` })
      const observation = await lookupIssuePullRequest(candidate(), new AbortController().signal)
      if (!observation) {
        throw new Error('Fixture must supply a confirmed merge')
      }
      await new PullRequestIssueLinker(service).observe(observation)
      expect(requests).toEqual(['view'])
      expect((await service.get({ id: issue.id, target: QUIRKY_TARGET })).issue).toEqual(issue)
    }
  )

  it('does not reconcile a PR observation addressed to a folder', async () => {
    const { response, requests } = provider()
    const service = issueService()
    const note = await file(service, 'Folder note', folder)
    Object.assign(response, { state: 'MERGED', title: `Fixes ${note.id}` })
    const observation = await lookupIssuePullRequest(candidate(), new AbortController().signal)
    if (!observation) {
      throw new Error('Fixture must supply a confirmed merge')
    }
    await new PullRequestIssueLinker(service).observe({
      ...observation,
      worktreeId: folder.workspace,
      worktreeHost: undefined
    })
    expect(requests).toEqual(['view'])
    expect((await service.get({ id: note.id, target: folder })).issue).toEqual(note)
  })
})
