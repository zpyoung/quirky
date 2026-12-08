// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review-cache-identity'
import { prChecksCacheSuffix } from '@/store/github/cache-identity'
import type { AppState } from '@/store/types'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import type { PRCheckRunDetails } from '../../../../shared/github/check-types'
import { getGitHubRepoCacheKey } from '../../../../shared/github/github-cache-key'
import type { HostedReviewInfo } from '../../../../shared/hosted-review'
import { needsYouItemView } from '../../../../shared/needs-you/needs-you-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { firstErrorLineOf, useNeedsYouFailingChecks } from './needs-you-failing-checks'

const initialState = useAppStore.getState()
const settings: AppState['settings'] = null

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#fff',
  addedAt: 1,
  kind: 'git'
}

const worktree: Worktree = {
  id: 'repo-1::/feature',
  path: '/worktrees/feature',
  head: 'abc',
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false,
  repoId: repo.id,
  displayName: 'feature',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

const review: HostedReviewInfo = {
  provider: 'github',
  number: 812,
  title: 'Fix picker crash',
  state: 'open',
  url: 'https://github.com/acme/app/pull/812',
  status: 'failure',
  updatedAt: '2026-01-01T00:00:00.000Z',
  mergeable: 'MERGEABLE',
  headSha: 'abc123'
}

const entry: NeedsYouEntry = {
  key: 'local:itm_ci',
  host: { hostKey: 'local', environmentId: null, label: 'This computer' },
  legacyAsk: null,
  item: needsYouItemView({
    id: 'itm_ci',
    kind: 'ci-failing',
    source: { kind: 'pull-request', id: '812', repoId: repo.id, worktreeId: worktree.id },
    originalText: 'Checks failing on #812: Fix picker crash',
    floor: null,
    blocked: false,
    informational: true,
    holdKey: 'ci:812',
    directNotice: null,
    title: 'Checks failing on #812',
    context: 'Fix picker crash\nhttps://github.com/acme/app/pull/812',
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: 1,
    updatedAt: 1,
    origin: {
      projectLabel: 'Repo',
      workspaceLabel: 'feature',
      workspaceKind: 'git',
      worktreeId: worktree.id,
      paneKey: null,
      workstreamId: null,
      workstreamLabel: null,
      loopLabel: null,
      agentLabel: null
    }
  })
}

function seedStore(options: {
  checks: boolean
  fetchDetails?: () => Promise<PRCheckRunDetails | null>
}) {
  const hostedKey = getHostedReviewCacheKey(repo.path, 'feature', settings, repo.id)
  const checksKey = getGitHubRepoCacheKey(
    repo.path,
    repo.id,
    prChecksCacheSuffix(812, null, 'abc123'),
    settings
  )
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    hostedReviewCache: { [hostedKey]: { data: review, fetchedAt: 1, linkedReviewHintKey: '' } },
    checksCache: options.checks
      ? {
          [checksKey]: {
            data: [
              { name: 'unit-tests', status: 'completed', conclusion: 'failure', url: null },
              { name: 'lint', status: 'completed', conclusion: 'success', url: null }
            ],
            fetchedAt: 1,
            headSha: 'abc123'
          }
        }
      : {},
    fetchPRCheckDetails: options.fetchDetails ?? (() => Promise.resolve(null))
  })
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

describe('useNeedsYouFailingChecks', () => {
  it('lists only the failing checks of the cached PR, with the first error line once loaded', async () => {
    const details: PRCheckRunDetails = {
      name: 'unit-tests',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: null,
      summary: null,
      text: null,
      annotations: [
        {
          path: 'src/picker.ts',
          startLine: 4,
          endLine: 4,
          annotationLevel: 'failure',
          title: null,
          message: 'TypeError: cannot read properties of undefined\nat picker.ts:4',
          rawDetails: null
        }
      ],
      jobs: []
    }
    seedStore({ checks: true, fetchDetails: () => Promise.resolve(details) })

    const { result } = renderHook(() => useNeedsYouFailingChecks(entry, true))

    await waitFor(() =>
      expect(result.current.map(({ name, errorLine }) => ({ name, errorLine }))).toEqual([
        { name: 'unit-tests', errorLine: 'TypeError: cannot read properties of undefined' }
      ])
    )
  })

  it('keeps the check name when its details cannot be loaded', async () => {
    const fetchDetails = vi.fn(() => Promise.reject(new Error('offline')))
    seedStore({ checks: true, fetchDetails })

    const { result } = renderHook(() => useNeedsYouFailingChecks(entry, true))

    await waitFor(() => expect(fetchDetails).toHaveBeenCalled())
    expect(result.current.map(({ name, errorLine }) => ({ name, errorLine }))).toEqual([
      { name: 'unit-tests', errorLine: null }
    ])
  })

  it('requests the PR checks when the caches hold none, then lists the failing ones', async () => {
    const hostedKey = getHostedReviewCacheKey(repo.path, 'feature', settings, repo.id)
    const checksKey = getGitHubRepoCacheKey(
      repo.path,
      repo.id,
      prChecksCacheSuffix(812, null, 'abc123'),
      settings
    )
    seedStore({ checks: false })
    const fetchHostedReviewForBranch = vi.fn(() => Promise.resolve(review))
    const fetchPRChecks = vi.fn(() => {
      useAppStore.setState({
        checksCache: {
          [checksKey]: {
            data: [{ name: 'unit-tests', status: 'completed', conclusion: 'failure', url: null }],
            fetchedAt: 1,
            headSha: 'abc123'
          }
        }
      })
      return Promise.resolve([])
    })
    useAppStore.setState({
      hostedReviewCache: { [hostedKey]: { data: review, fetchedAt: 1, linkedReviewHintKey: '' } },
      fetchHostedReviewForBranch,
      fetchPRChecks
    })

    const { result } = renderHook(() => useNeedsYouFailingChecks(entry, true))

    await waitFor(() => expect(result.current.map(({ name }) => name)).toEqual(['unit-tests']))
    expect(fetchPRChecks).toHaveBeenCalledTimes(1)
    expect(fetchPRChecks).toHaveBeenCalledWith('/repo', 812, 'feature', 'abc123', null, {
      repoId: repo.id,
      force: false
    })
  })

  it('stays empty when requesting the PR checks returns nothing', async () => {
    seedStore({ checks: false })
    const fetchHostedReviewForBranch = vi.fn(() => Promise.resolve(null))
    const fetchPRChecks = vi.fn(() => Promise.resolve([]))
    useAppStore.setState({ fetchHostedReviewForBranch, fetchPRChecks })

    const { result } = renderHook(() => useNeedsYouFailingChecks(entry, true))

    await waitFor(() => expect(fetchHostedReviewForBranch).toHaveBeenCalledTimes(1))
    expect(result.current).toEqual([])
    expect(fetchPRChecks).not.toHaveBeenCalled()
  })

  it('reads nothing while the row is collapsed', () => {
    const fetchDetails = vi.fn(() => Promise.resolve(null))
    seedStore({ checks: false, fetchDetails })
    const fetchHostedReviewForBranch = vi.fn(() => Promise.resolve(null))
    useAppStore.setState({ fetchHostedReviewForBranch })

    const { result } = renderHook(() => useNeedsYouFailingChecks(entry, false))

    expect(result.current).toEqual([])
    expect(fetchDetails).not.toHaveBeenCalled()
    expect(fetchHostedReviewForBranch).not.toHaveBeenCalled()
  })
})

describe('firstErrorLineOf', () => {
  it('falls back to the first error line of a job log when there are no annotations', () => {
    const details: PRCheckRunDetails = {
      name: 'build',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: null,
      summary: null,
      text: null,
      annotations: [],
      jobs: [
        {
          id: 1,
          name: 'build',
          status: 'completed',
          conclusion: 'failure',
          startedAt: null,
          completedAt: null,
          url: null,
          logTail: 'installing\nerror TS2322: Type string is not assignable\nexit 1',
          steps: []
        }
      ]
    }

    expect(firstErrorLineOf(details)).toBe('error TS2322: Type string is not assignable')
    expect(firstErrorLineOf(null)).toBeNull()
  })
})
