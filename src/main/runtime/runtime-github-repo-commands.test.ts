import './rpc/unused-default-rpc-methods.test-fixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { desktopRendererConnectionId } from '../../shared/desktop-renderer-connection'
import type { Repo } from '../../shared/repo-types'
import { resolveGhProjectAccount } from '../git/command-runner/gh-project-account-scope'
import { getLocalProjectGhExecOptions } from '../project-runtime-git-options'
import type { QuirkyRuntimeService } from './quirky-runtime'
import { RuntimeGitHubIssueCommentCommands } from './runtime-github-issue-comment-commands'
import { RuntimeGitHubProjectCommands } from './runtime-github-project-commands'
import { RuntimeGitHubRepositoryQueryCommands } from './runtime-github-repository-query-commands'
import { RuntimeGitHubReviewMutationCommands } from './runtime-github-review-mutation-commands'
import { RuntimeHostedReviewCommands } from './runtime-hosted-review-commands'
import { RpcDispatcher } from './rpc/dispatcher'
import { GITHUB_PROJECT_METHODS } from './rpc/methods/github-project-methods'
import { GITHUB_PULL_REQUEST_UPDATE_METHODS } from './rpc/methods/github-pull-request-update-methods'

const client = vi.hoisted(() => ({
  addIssueComment: vi.fn(),
  addPRReviewComment: vi.fn(),
  getPRForBranchOutcome: vi.fn(),
  listLabels: vi.fn(),
  mergePR: vi.fn(),
  updateIssue: vi.fn()
}))
vi.mock('../github/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...client
}))

const gh = vi.hoisted(() => vi.fn())
vi.mock('../git/runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ghExecFileAsync: gh
}))

const repo: Repo = {
  id: 'repo-1',
  path: '/workspace/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0,
  connectionId: 'builder',
  issueSourcePreference: 'origin'
}
const deps = { resolveRepo: async () => repo, getLocalGitArgs: (): [] => [] }
const ownerRepo = { owner: 'upstream', repo: 'widgets' }

describe('GitHub runtime commands', () => {
  beforeEach(() => {
    for (const mock of Object.values(client)) {
      mock.mockReset()
    }
  })

  it('reads and writes the displayed repository when it differs from the checkout', async () => {
    const queries = new RuntimeGitHubRepositoryQueryCommands(deps)
    const issues = new RuntimeGitHubIssueCommentCommands(deps)

    await queries.listRepoLabels('id:repo-1', ownerRepo)
    await issues.updateRepoIssue('id:repo-1', 7, { state: 'closed' }, ownerRepo)

    expect(client.listLabels).toHaveBeenCalledWith(
      repo.path,
      'origin',
      'builder',
      undefined,
      ownerRepo
    )
    expect(client.updateIssue).toHaveBeenCalledWith(
      repo.path,
      7,
      { state: 'closed' },
      'builder',
      undefined,
      'origin',
      ownerRepo
    )
  })

  it.each([
    ['issue', 'origin'],
    ['pr', undefined]
  ] as const)('scopes the issue source to %s comments', async (type, preference) => {
    const issues = new RuntimeGitHubIssueCommentCommands(deps)

    await issues.addRepoIssueComment('id:repo-1', 7, '  hello  ', null, type)

    expect(client.addIssueComment).toHaveBeenCalledWith(
      repo.path,
      7,
      'hello',
      'builder',
      null,
      undefined,
      preference
    )
  })

  it('refuses a review comment that starts after the line it ends on', async () => {
    const issues = new RuntimeGitHubIssueCommentCommands(deps)

    await expect(
      issues.addRepoPRReviewComment('id:repo-1', {
        prNumber: 7,
        commitId: 'abc',
        path: 'src/app.ts',
        line: 2,
        startLine: 3,
        body: 'x'
      })
    ).resolves.toEqual({ ok: false, error: 'Invalid start line' })
    expect(client.addPRReviewComment).not.toHaveBeenCalled()
  })

  it('counts a pull request found by a branch lookup', async () => {
    const recordCreated = vi.fn()
    client.getPRForBranchOutcome.mockResolvedValue({
      kind: 'found',
      pr: { number: 9, url: 'https://github.com/acme/widgets/pull/9' },
      fetchedAt: 1
    })
    const reviews = new RuntimeHostedReviewCommands({
      resolveRepo: deps.resolveRepo,
      resolveTarget: async () => ({ repo, repoPath: repo.path }),
      getExecutionOptions: () => undefined,
      recordCreated
    })

    await reviews.getRepoPRForBranch('id:repo-1', 'feature')

    expect(recordCreated).toHaveBeenCalledWith(
      'repo-1',
      9,
      'https://github.com/acme/widgets/pull/9'
    )
  })

  it.each([
    ['the window that asked', desktopRendererConnectionId(4, 1), 4],
    ['a paired client', 'paired-connection', undefined]
  ])(
    'tells the window about a merge made by %s, naming its sender',
    async (_label, connectionId, originWebContentsId) => {
      client.mergePR.mockResolvedValue({ ok: true })
      const gitHubWorkItemMutated = vi.fn()
      const mutations = new RuntimeGitHubReviewMutationCommands({
        ...deps,
        getNotifier: () => ({ gitHubWorkItemMutated })
      })
      const runtime = {
        getRuntimeId: () => 'host',
        mergeRepoPR: mutations.mergeRepoPR.bind(mutations),
        announceGitHubWorkItemMutation: mutations.announceGitHubWorkItemMutation.bind(mutations)
      }
      const dispatcher = new RpcDispatcher({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the merge method invokes only these three members.
        runtime: runtime as unknown as QuirkyRuntimeService,
        methods: GITHUB_PULL_REQUEST_UPDATE_METHODS
      })

      await dispatcher.dispatch(
        {
          id: 'merge',
          authToken: 'token',
          method: 'github.mergePR',
          params: { repo: 'id:repo-1', prNumber: 9 }
        },
        { connectionId }
      )

      expect(gitHubWorkItemMutated).toHaveBeenCalledWith(
        { repoPath: repo.path, repoId: 'repo-1', type: 'pr', number: 9 },
        originWebContentsId
      )
    }
  )

  it.each(['updateIssueCommentBySlug', 'deleteIssueCommentBySlug'])(
    'runs %s as the GitHub account of the repo it names, and a Project row as the default login',
    async (operation) => {
      const ghAccount = { host: 'github.com', user: 'work' }
      const accounts: unknown[] = []
      gh.mockReset().mockImplementation(async (_args: string[], options: object) => {
        accounts.push(resolveGhProjectAccount<{ ghAccount?: typeof ghAccount }>(options).ghAccount)
        return { stdout: '{}', stderr: '' }
      })
      const resolveRepo = vi.fn(async () => ({ ...repo, ghAccount }))
      const projects = new RuntimeGitHubProjectCommands({
        resolveRepo,
        getLocalGitArgs: (row) => [getLocalProjectGhExecOptions(row)]
      })
      const runtime = {
        getRuntimeId: () => 'host',
        updateGitHubIssueCommentBySlug: projects.updateGitHubIssueCommentBySlug.bind(projects),
        deleteGitHubIssueCommentBySlug: projects.deleteGitHubIssueCommentBySlug.bind(projects)
      }
      const dispatcher = new RpcDispatcher({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the comment methods invoke only these three members.
        runtime: runtime as unknown as QuirkyRuntimeService,
        methods: GITHUB_PROJECT_METHODS
      })
      const send = (params: object) =>
        dispatcher.dispatch({
          id: operation,
          authToken: 'token',
          method: `github.project.${operation}`,
          params: { owner: 'acme', repo: 'widgets', commentId: 5, body: 'edited', ...params }
        })

      const accountRepo = { repo: 'path:/workspace/repo', repoHostId: 'ssh:builder' }
      await expect(send({ accountRepo })).resolves.toMatchObject({ result: { ok: true } })
      await expect(send({})).resolves.toMatchObject({ result: { ok: true } })

      expect(accounts).toEqual([ghAccount, undefined])
      expect(resolveRepo).toHaveBeenCalledExactlyOnceWith({
        selector: 'path:/workspace/repo',
        hostId: 'ssh:builder'
      })
    }
  )
})
