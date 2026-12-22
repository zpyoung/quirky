// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PRComment } from '../../../../../shared/github/comment-types'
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
  workItemDetailsCache.clear()
  requests = []
  mocks.lookup.mockReset().mockImplementation(() => {
    const request = Promise.withResolvers<GitHubWorkItemDetails | null>()
    requests.push(request)
    return request.promise
  })
})
afterEach(cleanup)

function open() {
  return renderHook(() =>
    useGitHubWorkItemDetails({
      workItem,
      repoPath: '/repo',
      effectiveRepoId: 'repo-1',
      sourceContext: undefined
    })
  ).result
}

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
