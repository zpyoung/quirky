import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostedReviewSnapshot } from '../../shared/fork-hosted-review-sitter/types'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { mergeReview, readFailures, readReview, readReviewChecks } from './hosted-review-verbs'

const mocks = vi.hoisted(() => ({
  getHostedReviewForBranch: vi.fn(),
  loadGitHubState: vi.fn(),
  readGitHubSitterSnapshot: vi.fn(),
  runGitHubApi: vi.fn(),
  loadGitLabState: vi.fn(),
  readGitLabSitterSnapshot: vi.fn(),
  runGitLabApi: vi.fn(),
  getPRCheckDetails: vi.fn()
}))

vi.mock('../source-control/hosted-review', () => ({
  getHostedReviewForBranch: mocks.getHostedReviewForBranch
}))
vi.mock('../project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: () => ({})
}))
// the git execution is resolved from live host routing; the provider calls under test never use it
vi.mock('../fork-hosted-review-sitter/provider-git', () => ({
  resolveHostedReviewSitterGitExecution: vi.fn(async () => ({
    connectionId: null,
    localGitOptions: {}
  })),
  throwIfAborted: vi.fn()
}))
vi.mock('../fork-hosted-review-sitter/provider-github-read', () => ({
  ENQUEUE_PULL_REQUEST_MUTATION: 'mutation EnqueuePullRequest',
  loadGitHubState: mocks.loadGitHubState,
  readGitHubSitterSnapshot: mocks.readGitHubSitterSnapshot,
  runGitHubApi: mocks.runGitHubApi,
  stringValue: (value: unknown) => (typeof value === 'string' ? value : '')
}))
vi.mock('../fork-hosted-review-sitter/provider-gitlab-read', () => ({
  loadGitLabState: mocks.loadGitLabState,
  readGitLabSitterSnapshot: mocks.readGitLabSitterSnapshot,
  numberValue: (value: unknown) => (typeof value === 'number' ? value : null),
  runGitLabApi: mocks.runGitLabApi,
  stringValue: (value: unknown) => (typeof value === 'string' ? value : '')
}))
vi.mock('../github/client/check/get-pr-check-details', () => ({
  getPRCheckDetails: mocks.getPRCheckDetails
}))

const HEAD = 'head-1'

type WorkspaceShape = {
  folder?: boolean
  branch?: string
}

function fixtures(shape: WorkspaceShape = {}): { runtime: QuirkyRuntimeService; store: Store } {
  const repo = { id: 'repo-1', path: '/repo' }
  const runtimeDouble = {
    showTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: shape.folder ? 'folder-1' : 'repo-1::/repo/wt',
      path: '/repo/wt',
      connectionId: null,
      repo: shape.folder ? null : repo,
      folderWorkspace: shape.folder ? { id: 'folder-1' } : null
    })),
    showManagedWorktree: vi.fn(async () => ({
      id: 'repo-1::/repo/wt',
      repoId: 'repo-1',
      git: {
        path: '/repo/wt',
        head: HEAD,
        branch: shape.branch ?? 'refs/heads/feature',
        isBare: false,
        prunable: false
      }
    }))
  }
  const storeDouble = {
    getRepo: () => repo,
    getWorktreeMeta: () => ({ linkedPR: null, linkedGitLabMR: null })
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the verbs only call the two workspace lookups this double supplies.
    runtime: runtimeDouble as unknown as QuirkyRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the verbs only read getRepo and getWorktreeMeta from the store.
    store: storeDouble as unknown as Store
  }
}

function openReview(provider: 'github' | 'gitlab'): void {
  mocks.getHostedReviewForBranch.mockResolvedValue({
    provider,
    number: 42,
    url: 'https://example.test/review/42',
    state: 'open'
  })
}

function snapshot(
  provider: 'github' | 'gitlab',
  overrides: Partial<HostedReviewSnapshot> = {}
): HostedReviewSnapshot {
  return {
    provider,
    reviewNumber: 42,
    url: 'https://example.test/review/42',
    lifecycle: 'open',
    headSha: HEAD,
    baseSha: 'base-1',
    draft: false,
    checks: [
      {
        checkKey: 'ci',
        checkId: 'workflow:7:check:9',
        name: 'ci',
        required: true,
        headSha: HEAD,
        state: 'passed',
        observationId: 'ci:1',
        failureSignature: null
      }
    ],
    checksComplete: true,
    providerReadiness: { verdict: 'ready', blockers: [] },
    behindBase: false,
    conflicts: 'none',
    queue: { required: false, membership: 'not-enqueued' },
    defaultMergeMethod: 'squash',
    ...overrides
  }
}

function providerState(provider: 'github' | 'gitlab', review: HostedReviewSnapshot): unknown {
  return provider === 'github'
    ? {
        snapshot: review,
        ownerRepo: { owner: 'acme', repo: 'repo' },
        ghOptions: {},
        pullRequestId: 'pr-42',
        baseRefName: 'main',
        sourceIdentityComplete: true
      }
    : {
        snapshot: review,
        projectRef: { host: 'gitlab.com', path: 'acme/repo' },
        baseRefName: 'main',
        sourceIdentityComplete: true,
        project: {}
      }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('hosted review verbs without a review', () => {
  it('answers folder for a folder workspace from every verb without asking the forge', async () => {
    const { runtime, store } = fixtures({ folder: true })
    const absent = { review: null, reason: 'folder' }

    await expect(readReview(runtime, store, 'folder:folder-1')).resolves.toEqual(absent)
    await expect(readReviewChecks(runtime, store, 'folder:folder-1')).resolves.toEqual(absent)
    await expect(readFailures(runtime, store, 'folder:folder-1')).resolves.toEqual(absent)
    await expect(
      mergeReview(runtime, store, { worktree: 'folder:folder-1', confirm: true })
    ).resolves.toEqual(absent)
    expect(mocks.getHostedReviewForBranch).not.toHaveBeenCalled()
  })

  const EVERY_VERB: [string, (runtime: QuirkyRuntimeService, store: Store) => Promise<unknown>][] =
    [
      ['show', (runtime, store) => readReview(runtime, store, 'id:repo-1::/repo/wt')],
      ['checks', (runtime, store) => readReviewChecks(runtime, store, 'id:repo-1::/repo/wt')],
      ['failures', (runtime, store) => readFailures(runtime, store, 'id:repo-1::/repo/wt')],
      [
        'merge',
        (runtime, store) =>
          mergeReview(runtime, store, { worktree: 'id:repo-1::/repo/wt', confirm: true })
      ]
    ]

  it.each(EVERY_VERB)('answers no-branch for a detached HEAD from %s', async (_verb, call) => {
    const { runtime, store } = fixtures({ branch: '' })

    await expect(call(runtime, store)).resolves.toEqual({ review: null, reason: 'no-branch' })
    expect(mocks.getHostedReviewForBranch).not.toHaveBeenCalled()
  })

  it.each(EVERY_VERB)(
    'answers no-review from %s when the branch has no open review',
    async (_verb, call) => {
      const { runtime, store } = fixtures()
      mocks.getHostedReviewForBranch.mockResolvedValueOnce(null)
      await expect(call(runtime, store)).resolves.toEqual({ review: null, reason: 'no-review' })

      mocks.getHostedReviewForBranch.mockResolvedValueOnce({
        provider: 'github',
        number: 42,
        url: 'https://example.test/review/42',
        state: 'merged'
      })
      await expect(call(runtime, store)).resolves.toEqual({ review: null, reason: 'no-review' })
      expect(mocks.readGitHubSitterSnapshot).not.toHaveBeenCalled()
      expect(mocks.loadGitHubState).not.toHaveBeenCalled()
    }
  )
})

describe('hosted review merge', () => {
  it('previews without confirm and dispatches nothing', async () => {
    const { runtime, store } = fixtures()
    openReview('github')
    mocks.readGitHubSitterSnapshot.mockResolvedValue(snapshot('github'))

    const result = await mergeReview(runtime, store, { worktree: 'id:repo-1::/repo/wt' })

    expect(result).toMatchObject({
      status: 'needs_confirmation',
      preview: { action: 'merge', mergeMethod: 'squash', headSha: HEAD }
    })
    expect(mocks.readGitHubSitterSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { fresh: true }
    )
    expect(mocks.loadGitHubState).not.toHaveBeenCalled()
    expect(mocks.runGitHubApi).not.toHaveBeenCalled()
  })

  it('does not dispatch a pinned merge if the provider returns a newer head', async () => {
    const { runtime, store } = fixtures()
    openReview('github')
    const ready = snapshot('github')
    mocks.readGitHubSitterSnapshot.mockResolvedValue(ready)
    await expect(
      mergeReview(runtime, store, {
        worktree: 'id:repo-1::/repo/wt',
        confirm: true,
        expected: {
          url: ready.url,
          headSha: 'f'.repeat(40),
          action: 'merge',
          mergeMethod: 'squash'
        }
      })
    ).rejects.toThrow('changed after approval')
    expect(mocks.runGitHubApi).not.toHaveBeenCalled()
  })

  it.each(['github', 'gitlab'] as const)(
    'surfaces the %s provider refusal when its merge gates fail at merge time',
    async (provider) => {
      const { runtime, store } = fixtures()
      openReview(provider)
      const ready = snapshot(provider)
      // green when the action is built, blocked when the provider re-reads before merging
      const blocked = snapshot(provider, {
        providerReadiness: { verdict: 'blocked', blockers: ['approvals'] }
      })
      if (provider === 'github') {
        mocks.readGitHubSitterSnapshot.mockResolvedValue(ready)
        mocks.loadGitHubState.mockResolvedValue(providerState(provider, blocked))
      } else {
        mocks.readGitLabSitterSnapshot.mockResolvedValue(ready)
        mocks.loadGitLabState.mockResolvedValue(providerState(provider, blocked))
      }

      await expect(
        mergeReview(runtime, store, { worktree: 'id:repo-1::/repo/wt', confirm: true })
      ).rejects.toThrow(
        `${provider === 'github' ? 'GitHub' : 'GitLab'} merge gates are no longer satisfied.`
      )
      expect(mocks.runGitHubApi).not.toHaveBeenCalled()
      expect(mocks.runGitLabApi).not.toHaveBeenCalled()
    }
  )
})

describe('hosted review failures', () => {
  it('returns failing GitHub job logs cut to the requested line count', async () => {
    const { runtime, store } = fixtures()
    openReview('github')
    const failing = snapshot('github', {
      checks: [{ ...snapshot('github').checks[0], state: 'failed' }]
    })
    mocks.loadGitHubState.mockResolvedValue(providerState('github', failing))
    const log = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join('\n')
    mocks.getPRCheckDetails.mockResolvedValue({
      url: 'https://example.test/check/9',
      jobs: [
        {
          id: 11,
          name: 'unit',
          status: 'completed',
          conclusion: 'failure',
          url: 'https://example.test/job/11',
          logTail: log,
          logState: 'available'
        },
        {
          id: 12,
          name: 'lint',
          status: 'completed',
          conclusion: 'success',
          url: 'https://example.test/job/12',
          logTail: null,
          logState: 'not_requested'
        }
      ]
    })

    const result = await readFailures(runtime, store, 'id:repo-1::/repo/wt', 3)

    expect(mocks.getPRCheckDetails).toHaveBeenCalledWith(
      '/repo/wt',
      expect.objectContaining({ workflowRunId: 7, checkName: 'ci' }),
      null,
      {}
    )
    expect(result).toEqual({
      headSha: HEAD,
      jobs: [
        {
          name: 'unit',
          url: 'https://example.test/job/11',
          logTail: 'line 8\nline 9\nline 10',
          logState: 'available'
        }
      ]
    })
  })
})
