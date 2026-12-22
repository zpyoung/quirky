import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import type { MobileDiffReviewQueueItem } from './mobile-diff-review-queue'
import type { ReviewDiffState, ReviewScreenState } from './mobile-diff-review-screen-model'
import { useMobileDiffReviewDiffLoading } from './use-mobile-diff-review-diff-loading'

const loadDiff = vi.hoisted(() => vi.fn())
vi.mock('./mobile-diff-review-loaders', () => ({ loadMobileDiffReviewDiff: loadDiff }))

const client = rpcTestClient([])
// Stable identity, like the controller's useState setter: it is an effect dependency.
const setActiveHunkIndex = () => {}
const currentItem = { key: 'item-1', filePath: 'src/app.ts' } as MobileDiffReviewQueueItem
const readyScreen: ReviewScreenState = {
  kind: 'ready',
  status: {
    entries: [],
    conflictOperation: undefined,
    branch: 'topic',
    head: undefined,
    upstreamStatus: undefined
  },
  branchCompare: null,
  comments: [],
  reviewState: { version: 1, files: {} }
}

function readyDiff(firstLine: string): ReviewDiffState {
  return {
    kind: 'ready',
    itemKey: 'item-1',
    lines: [{ kind: 'context', text: firstLine }],
    hunks: [],
    truncated: false
  } as unknown as ReviewDiffState
}

function mountDiffLoading() {
  return mountHookAsync<ConnectionState, ReviewDiffState>(
    (connState) =>
      useMobileDiffReviewDiffLoading({
        client,
        connState,
        worktreeId: 'wt-1',
        currentItem,
        screenState: readyScreen,
        setActiveHunkIndex
      }),
    'connected'
  )
}

describe('useMobileDiffReviewDiffLoading', () => {
  beforeEach(() => {
    loadDiff.mockReset()
  })

  it('keeps the loaded diff when the reconnect refetch rejects', async () => {
    loadDiff
      .mockResolvedValueOnce(readyDiff('before the drop'))
      .mockRejectedValueOnce(new Error('diff fetch failed'))
    const hook = await mountDiffLoading()
    expect(hook.current).toMatchObject({ kind: 'ready' })

    await hook.rerenderAsync('reconnecting')
    await hook.rerenderAsync('connected')
    // A failed refetch must not erase the diff (or hunk context) on screen.
    expect(hook.current).toMatchObject({ kind: 'ready', lines: [{ text: 'before the drop' }] })
    expect(loadDiff).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded diff through a disconnect and its reconnect refetch', async () => {
    const refetch = deferredPromise<ReviewDiffState>()
    loadDiff
      .mockResolvedValueOnce(readyDiff('before the drop'))
      .mockReturnValueOnce(refetch.promise)
    const hook = await mountDiffLoading()
    expect(hook.current).toMatchObject({ kind: 'ready' })

    await hook.rerenderAsync('reconnecting')
    expect(hook.current).toMatchObject({ kind: 'ready', lines: [{ text: 'before the drop' }] })

    await hook.rerenderAsync('connected')
    expect(hook.current).toMatchObject({ kind: 'ready', lines: [{ text: 'before the drop' }] })

    await act(async () => refetch.resolve(readyDiff('after the drop')))
    expect(hook.current).toMatchObject({ kind: 'ready', lines: [{ text: 'after the drop' }] })
    expect(loadDiff).toHaveBeenCalledTimes(2)
  })

  it('waits for the desktop when the drop lands before any diff is loaded', async () => {
    loadDiff.mockReturnValueOnce(new Promise(() => {}))
    const hook = await mountDiffLoading()
    expect(hook.current).toMatchObject({ kind: 'loading', itemKey: 'item-1' })

    await hook.rerenderAsync('disconnected')
    expect(hook.current).toMatchObject({ kind: 'error', message: 'Waiting for desktop...' })
  })
})
