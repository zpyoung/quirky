// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PRComment } from '../../../../../shared/github/comment-types'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../../../shared/github/check-types'
import {
  createGitHubChecksTabState,
  resolveGitHubChecksTabState,
  toggleGitHubChecksTabExpandedKey,
  updateGitHubChecksTabDetails
} from '../../github-checks-tab-state'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-item-types'

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), recordFeatureInteraction: vi.fn() }))
vi.mock('@/store', () => {
  const state = { repos: [], recordFeatureInteraction: mocks.recordFeatureInteraction }
  return {
    useAppStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
      getState: () => state
    })
  }
})
vi.mock('@/lib/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemDetailsForSource: mocks.lookup
}))

import { invalidateWorkItemDetailsCacheByMatch, workItemDetailsCache } from './details-cache'
import { useGitHubWorkItemDetails } from './use-work-item-details'
import { presentGitHubPRMergeState } from '../../github-pr-merge-state'

const workItem: GitHubWorkItem = {
  id: 'pr:7',
  repoId: 'repo-1',
  type: 'pr',
  number: 7,
  title: 'Merge surfaces',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/7',
  labels: [],
  updatedAt: '',
  author: 'octo'
}
const loaded = (body: string, patch: Partial<GitHubWorkItem> = {}): GitHubWorkItemDetails => ({
  item: { ...workItem, ...patch },
  body,
  comments: []
})
const comment: PRComment = {
  id: 1,
  author: 'octo',
  authorAvatarUrl: '',
  body: 'Looks good',
  createdAt: '2026-12-21T00:00:00Z',
  url: ''
}

let requests: PromiseWithResolvers<GitHubWorkItemDetails | null>[]
beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  workItemDetailsCache.clear()
  requests = []
  mocks.lookup.mockReset().mockImplementation(() => {
    const request = Promise.withResolvers<GitHubWorkItemDetails | null>()
    requests.push(request)
    return request.promise
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function open(item: GitHubWorkItem = workItem) {
  return renderHook(() =>
    useGitHubWorkItemDetails({
      workItem: item,
      repoPath: '/repo',
      effectiveRepoId: 'repo-1',
      sourceContext: undefined
    })
  ).result
}

it.each(['omitted', 'explicitly undefined'])(
  'clears a Tasks dependency when loaded details leave it %s',
  async (dependencyField) => {
    const row: GitHubWorkItem = {
      ...workItem,
      id: 'pr:42',
      number: 42,
      baseRefName: 'feature/a',
      mergeDependency: { number: 41, headRefName: 'feature/a' },
      checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 }
    }
    const { mergeDependency: _dependency, repoId: _repoId, ...detailItem } = row
    const view = open(row)
    expect(view.current.displayWorkItem?.mergeDependency).toEqual(row.mergeDependency)
    expect(presentGitHubPRMergeState(row).directMergeAvailable).toBe(false)

    await act(async () =>
      requests[0].resolve({
        item: {
          ...detailItem,
          ...(dependencyField === 'explicitly undefined' ? { mergeDependency: undefined } : {})
        },
        body: '',
        comments: []
      })
    )

    expect(view.current.displayWorkItem).toMatchObject({ repoId: row.repoId, number: 42 })
    expect(view.current.displayWorkItem?.mergeDependency).toBeUndefined()
    expect(presentGitHubPRMergeState(view.current.displayWorkItem ?? row)).toMatchObject({
      directMergeAvailable: true,
      label: 'Checks passed'
    })
  }
)

it('clears a Tasks dependency even when the Tasks row is newer than loaded details', async () => {
  const row: GitHubWorkItem = {
    ...workItem,
    id: 'pr:42',
    number: 42,
    baseRefName: 'feature/a',
    updatedAt: '2026-12-23T01:08:00Z',
    mergeDependency: { number: 41, headRefName: 'feature/a' },
    checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 }
  }
  const { mergeDependency: _dependency, repoId: _repoId, ...detailItem } = row
  const view = open(row)
  await act(async () =>
    requests[0].resolve({
      item: { ...detailItem, updatedAt: '2026-12-23T01:00:00Z' },
      body: '',
      comments: []
    })
  )

  expect(view.current.displayWorkItem).toMatchObject({ updatedAt: row.updatedAt, number: 42 })
  expect(view.current.displayWorkItem?.mergeDependency).toBeUndefined()
  expect(presentGitHubPRMergeState(view.current.displayWorkItem ?? row).directMergeAvailable).toBe(
    true
  )
})

it('uses refreshed Pando #38 dependencies rather than the opening Tasks row', async () => {
  const row: GitHubWorkItem = {
    ...workItem,
    id: 'pr:38',
    number: 38,
    title: 'docs(list): give listing by size its own README section',
    branchName: 'docs/list-by-size',
    baseRefName: 'wrk4-19-show-how-much-disk-space',
    mergeDependency: { number: 37, headRefName: 'wrk4-19-show-how-much-disk-space' },
    checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 }
  }
  const view = open(row)
  await act(async () => requests[0].resolve({ item: row, body: '', comments: [] }))
  expect(presentGitHubPRMergeState(view.current.displayWorkItem ?? row)).toMatchObject({
    label: 'Waiting for #37',
    directMergeAvailable: false
  })

  act(() => view.current.refreshDetails())
  const { mergeDependency: _dependency, repoId: _repoId, ...detailItem } = row
  await act(async () => requests[1].resolve({ item: detailItem, body: '', comments: [] }))

  expect(view.current.displayWorkItem?.mergeDependency).toBeUndefined()
  expect(presentGitHubPRMergeState(view.current.displayWorkItem ?? row).directMergeAvailable).toBe(
    true
  )
})

it('refetches when a mutation event without a repoId invalidates the open item', async () => {
  const view = open()
  await act(async () => requests[0].resolve(loaded('before')))
  act(() => invalidateWorkItemDetailsCacheByMatch({ repoPath: '/repo', type: 'pr', number: 7 }))
  expect(requests).toHaveLength(2)
  await act(async () => requests[1].resolve(loaded('after', { state: 'closed' })))
  expect(view.current.details?.body).toBe('after')
  expect(view.current.localState).toBe('closed')
})

it('drops a response that was requested before an invalidation', async () => {
  const view = open()
  act(() => view.current.invalidateCurrentDetailsCache())
  await act(async () => requests[1].resolve(loaded('current')))
  await act(async () => requests[0].resolve(loaded('stale')))
  expect(view.current.details?.body).toBe('current')
})

it('lets an explicit refresh replace a pending load and ignores the older response', async () => {
  const view = open()
  act(() => view.current.refreshDetails())
  expect(mocks.lookup.mock.calls.map(([args]) => args.userRefresh)).toEqual([false, true])
  expect(view.current.refreshing).toBe(true)
  await act(async () => requests[1].resolve(loaded('refreshed')))
  await act(async () => requests[0].resolve(loaded('original')))
  expect(view.current.details?.body).toBe('refreshed')
  expect(view.current.refreshing).toBe(false)
})

it('keeps a comment posted before the details load', async () => {
  const view = open()
  act(() => view.current.appendOptimisticComment(comment))
  expect(view.current.details?.comments).toEqual([comment])
  await act(async () => requests[0].resolve(loaded('body')))
  expect(view.current.details?.comments).toEqual([comment])
  expect(mocks.recordFeatureInteraction).toHaveBeenCalledWith('github-tasks')
})

const observedPRs = [
  {
    repo: 'workday-pando',
    number: 13,
    title: 'WRK4-2 Sort pando list by last use',
    names: [
      'Validate / Node 22.x',
      'Validate / Node 24.x',
      'Validate / Node 26.x',
      'macOS unit tests / Node 22',
      'Workflow lint',
      'Build and package smoke',
      'Docker E2E',
      'CI summary'
    ],
    pending: 'Docker E2E'
  },
  {
    repo: 'workday-pando',
    number: 15,
    title: 'WRK4-4: Find worktrees by part of a name or branch',
    names: [
      'Validate / Node 22.x',
      'Validate / Node 24.x',
      'Validate / Node 26.x',
      'macOS unit tests / Node 22',
      'Workflow lint',
      'Build and package smoke',
      'Docker E2E',
      'CI summary'
    ],
    pending: 'Docker E2E'
  },
  {
    repo: 'workday-runewright',
    number: 10,
    title: 'WRK-5: Delete saved layouts and confirm loads over unsaved maps',
    names: ['Browser tests', 'Lint, types and web build', 'Unit tests'],
    pending: 'Browser tests'
  }
]

it.each(observedPRs)(
  'updates $repo #$number without switching away from Conversation',
  async (observed) => {
    vi.useFakeTimers()
    const item: GitHubWorkItem = {
      ...workItem,
      id: `${observed.repo}:${observed.number}`,
      number: observed.number,
      title: observed.title,
      url: `https://github.com/zpyoung/${observed.repo}/pull/${observed.number}`,
      updatedAt: '2026-12-23T01:00:00Z'
    }
    const passing: PRCheckDetail[] = observed.names.map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success',
      url: null
    }))
    const pending = passing
      .filter((check) => observed.number === 10 || check.name !== 'CI summary')
      .map((check): PRCheckDetail =>
        check.name === observed.pending
          ? { ...check, status: 'in_progress', conclusion: null }
          : check
      )
    const view = renderHook(() =>
      useGitHubWorkItemDetails({
        workItem: item,
        repoPath: '/repo',
        effectiveRepoId: 'repo-1'
      })
    )
    await act(async () => requests[0].resolve({ item, body: '', comments: [], checks: pending }))
    expect(
      view.result.current.details?.checks?.find((check) => check.name === observed.pending)?.status
    ).toBe('in_progress')
    act(() => vi.advanceTimersByTime(30_000))
    expect(requests).toHaveLength(2)
    expect(mocks.lookup.mock.calls[1][0].userRefresh).toBe(true)
    expect(view.result.current.refreshing).toBe(false)
    act(() => vi.advanceTimersByTime(30_000))
    expect(requests).toHaveLength(2)
    const state = observed.number === 13 ? 'open' : 'merged'
    await act(async () =>
      requests[1].resolve({
        item: { ...item, state, updatedAt: '2026-12-23T01:08:00Z' },
        body: '',
        comments: [],
        checks: passing
      })
    )
    expect(view.result.current.details?.checks).toEqual(passing)
    expect(view.result.current.localState).toBe(state)
    view.unmount()
    act(() => vi.advanceTimersByTime(30_000))
    expect(requests).toHaveLength(2)
  }
)

it.each(observedPRs.filter((item) => item.number !== 13))(
  'does not let cached Open details override the newer Merged row for $repo #$number',
  async (observed) => {
    const item: GitHubWorkItem = {
      ...workItem,
      id: `${observed.repo}:${observed.number}`,
      number: observed.number,
      title: observed.title,
      url: `https://github.com/zpyoung/${observed.repo}/pull/${observed.number}`,
      updatedAt: '2026-12-23T01:00:00Z'
    }
    const openItem = (workItem: GitHubWorkItem) =>
      renderHook(() =>
        useGitHubWorkItemDetails({
          workItem,
          repoPath: '/repo',
          effectiveRepoId: 'repo-1'
        })
      )
    const first = openItem(item)
    await act(async () => requests[0].resolve({ item, body: 'Saved conversation', comments: [] }))
    first.unmount()
    const mergedItem: GitHubWorkItem = {
      ...item,
      state: 'merged',
      updatedAt: '2026-12-23T01:08:00Z'
    }
    const reopened = openItem(mergedItem)
    expect(reopened.result.current.localState).toBe('merged')
    expect(reopened.result.current.displayWorkItem?.state).toBe('merged')
    expect(reopened.result.current.details?.body).toBe('Saved conversation')
    expect(requests).toHaveLength(2)
    expect(mocks.lookup.mock.calls[1][0].userRefresh).toBe(true)
    await act(async () =>
      requests[1].resolve({ item: mergedItem, body: 'Saved conversation', comments: [] })
    )
    reopened.unmount()
    const staleRow = openItem(item)
    expect(staleRow.result.current.localState).toBe('merged')
    expect(staleRow.result.current.displayWorkItem?.state).toBe('merged')
  }
)

it('bypasses stale Pando #13 checks on reopen even when updatedAt is unchanged', async () => {
  vi.useFakeTimers()
  const observed = observedPRs[0]
  const item: GitHubWorkItem = {
    ...workItem,
    number: 13,
    title: observed.title,
    updatedAt: '2026-12-23T01:00:00Z'
  }
  const passing: PRCheckDetail[] = observed.names.map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
    url: null
  }))
  const pending = passing
    .filter((check) => check.name !== 'CI summary')
    .map((check): PRCheckDetail =>
      check.name === 'Docker E2E' ? { ...check, status: 'in_progress', conclusion: null } : check
    )
  const openItem = () =>
    renderHook(() =>
      useGitHubWorkItemDetails({ workItem: item, repoPath: '/repo', effectiveRepoId: 'repo-1' })
    )
  const first = openItem()
  await act(async () => requests[0].resolve({ item, body: '', comments: [], checks: pending }))
  first.unmount()
  act(() => vi.advanceTimersByTime(30_001))
  const reopened = openItem()
  expect(reopened.result.current.refreshing).toBe(true)
  expect(mocks.lookup.mock.calls[1][0].userRefresh).toBe(true)
  expect(reopened.result.current.details?.checks).toHaveLength(7)
  await act(async () => requests[1].resolve({ item, body: '', comments: [], checks: passing }))
  expect(reopened.result.current.refreshing).toBe(false)
  expect(reopened.result.current.details?.checks).toEqual(passing)
})

it.each(['identical', 'another check changed'] as const)(
  'keeps expanded Docker E2E details through a Pando #13 poll: %s',
  async (change) => {
    vi.useFakeTimers()
    const observed = observedPRs[0]
    const item: GitHubWorkItem = { ...workItem, number: 13, title: observed.title }
    const checks: PRCheckDetail[] = observed.names
      .filter((name) => name !== 'CI summary')
      .map((name) => ({
        name,
        status: name === 'Docker E2E' ? 'in_progress' : 'completed',
        conclusion: name === 'Docker E2E' ? null : 'success',
        url: null
      }))
    const view = renderHook(() =>
      useGitHubWorkItemDetails({ workItem: item, repoPath: '/repo', effectiveRepoId: 'repo-1' })
    )
    await act(async () => requests[0].resolve({ item, body: '', comments: [], checks }))
    const dockerDetails: PRCheckRunDetails = {
      name: 'Docker E2E',
      status: 'in_progress',
      conclusion: null,
      url: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: 'Docker E2E',
      summary: null,
      text: null,
      annotations: [],
      jobs: []
    }
    const expanded = updateGitHubChecksTabDetails(
      toggleGitHubChecksTabExpandedKey(
        createGitHubChecksTabState(view.result.current.details?.checks, 'pando-13'),
        'Docker E2E'
      ),
      'Docker E2E',
      { loading: false, details: dockerDetails, error: null }
    )
    act(() => vi.advanceTimersByTime(30_000))
    expect(mocks.lookup.mock.calls[1][0].userRefresh).toBe(true)
    expect(view.result.current.refreshing).toBe(false)
    const nextChecks = checks.map((check): PRCheckDetail =>
      change === 'another check changed' && check.name === 'Validate / Node 22.x'
        ? { ...check, conclusion: 'failure' }
        : { ...check }
    )
    await act(async () => requests[1].resolve({ item, body: '', comments: [], checks: nextChecks }))
    const refreshed = resolveGitHubChecksTabState(
      expanded,
      view.result.current.details?.checks,
      'pando-13'
    )
    expect(refreshed.expandedCheckKey).toBe('Docker E2E')
    expect(refreshed.detailsByCheckKey['Docker E2E']).toBe(expanded.detailsByCheckKey['Docker E2E'])
    expect(refreshed.detailsByCheckKey['Docker E2E'].details).toBe(dockerDetails)
  }
)

it('shows an explicit refresh during a silent poll without starting a duplicate read', async () => {
  vi.useFakeTimers()
  const view = open()
  await act(async () => requests[0].resolve(loaded('body')))
  act(() => vi.advanceTimersByTime(30_000))
  expect(view.current.refreshing).toBe(false)
  act(() => view.current.refreshDetails())
  expect(requests).toHaveLength(2)
  expect(view.current.refreshing).toBe(true)
  await act(async () => requests[1].resolve(loaded('current')))
  expect(view.current.refreshing).toBe(false)
})

it.each(['merged', 'closed'] as const)('does not poll a %s pull request', async (state) => {
  vi.useFakeTimers()
  const view = open()
  await act(async () => requests[0].resolve(loaded('body', { state })))
  act(() => vi.advanceTimersByTime(90_000))
  expect(requests).toHaveLength(1)
  expect(view.current.localState).toBe(state)
})

it('pauses hidden PR polling and refreshes when the document becomes visible', async () => {
  vi.useFakeTimers()
  const view = open()
  await act(async () => requests[0].resolve(loaded('body')))
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(90_000)
  })
  expect(requests).toHaveLength(1)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(requests).toHaveLength(2)
  await act(async () => requests[1].resolve(loaded('current')))
  expect(view.current.details?.body).toBe('current')
})

it('keeps the polling deadline when parents supply new row objects', async () => {
  vi.useFakeTimers()
  const view = renderHook(
    ({ item }) =>
      useGitHubWorkItemDetails({ workItem: item, repoPath: '/repo', effectiveRepoId: 'repo-1' }),
    { initialProps: { item: workItem } }
  )
  await act(async () => requests[0].resolve(loaded('body')))
  act(() => vi.advanceTimersByTime(20_000))
  view.rerender({ item: { ...workItem } })
  act(() => vi.advanceTimersByTime(10_000))
  expect(requests).toHaveLength(2)
  view.rerender({ item: { ...workItem } })
  expect(view.result.current.refreshing).toBe(false)
  expect(requests).toHaveLength(2)
  await act(async () => requests[1].resolve(loaded('current')))
  expect(view.result.current.details?.body).toBe('current')
})

it('keeps loaded details when a refresh fails, and reports an error only without them', async () => {
  const view = open()
  await act(async () => requests[0].reject(new Error('rate limited')))
  expect(view.current.error).toBe('rate limited')
  act(() => view.current.refreshDetails())
  await act(async () => requests[1].resolve(loaded('body')))
  act(() => view.current.refreshDetails())
  await act(async () => requests[2].reject(new Error('offline')))
  expect(view.current.error).toBeNull()
  expect(view.current.details?.body).toBe('body')
})
