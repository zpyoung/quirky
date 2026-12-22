import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import type { ReviewScreenState } from './mobile-diff-review-screen-model'
import { useMobileDiffReviewController } from './use-mobile-diff-review-controller'

const loadSnapshot = vi.hoisted(() => vi.fn())
vi.mock('./mobile-diff-review-loaders', () => ({
  loadMobileDiffReviewSnapshot: loadSnapshot,
  loadMobileDiffReviewDiff: vi.fn().mockResolvedValue({ kind: 'idle' })
}))

const client = rpcTestClient([])

function readySnapshot(branch: string): ReviewScreenState {
  return {
    kind: 'ready',
    status: { entries: [], branch, head: 'abc123' },
    comments: [],
    reviewState: { reviewedKeys: [] },
    branchCompare: null
  } as unknown as ReviewScreenState
}

function mountController() {
  return mountHookAsync<ConnectionState, ReturnType<typeof useMobileDiffReviewController>>(
    (connState) =>
      useMobileDiffReviewController({
        client,
        connState,
        hostCapabilities: [],
        hostStatusPending: false,
        hostStatusReadable: true,
        hostId: 'host-1',
        worktreeId: 'wt-1',
        name: 'review',
        initialFilter: 'all',
        initialTarget: null,
        onOpenSession: () => {},
        onReconnect: () => {}
      }),
    'connected'
  )
}

describe('useMobileDiffReviewController', () => {
  beforeEach(() => {
    loadSnapshot.mockReset()
  })

  it('keeps the loaded review across a disconnect and its reconnect reload', async () => {
    const reload = deferredPromise<ReviewScreenState>()
    loadSnapshot
      .mockResolvedValueOnce(readySnapshot('feature/one'))
      .mockReturnValueOnce(reload.promise)
    const hook = await mountController()
    const screen = () => hook.current.screenState
    expect(screen()).toMatchObject({ kind: 'ready' })

    await hook.rerenderAsync('reconnecting')
    expect(screen()).toMatchObject({ kind: 'ready', status: { branch: 'feature/one' } })

    await hook.rerenderAsync('connected')
    expect(screen()).toMatchObject({ kind: 'ready', status: { branch: 'feature/one' } })

    await act(async () => reload.resolve(readySnapshot('feature/two')))
    expect(screen()).toMatchObject({ kind: 'ready', status: { branch: 'feature/two' } })
  })

  it('keeps the loaded review when the reconnect reload rejects', async () => {
    loadSnapshot
      .mockResolvedValueOnce(readySnapshot('feature/one'))
      .mockRejectedValueOnce(new Error('snapshot fetch failed'))
    const hook = await mountController()
    expect(hook.current.screenState).toMatchObject({ kind: 'ready' })

    await hook.rerenderAsync('reconnecting')
    await hook.rerenderAsync('connected')
    expect(loadSnapshot).toHaveBeenCalledTimes(2)
    // A failed refresh must not replace the review on screen with an error.
    expect(hook.current.screenState).toMatchObject({
      kind: 'ready',
      status: { branch: 'feature/one' }
    })
  })

  it('waits for the desktop when the drop lands before the review loads', async () => {
    loadSnapshot.mockReturnValueOnce(new Promise(() => {}))
    const hook = await mountController()
    expect(hook.current.screenState).toMatchObject({ kind: 'loading' })

    await hook.rerenderAsync('disconnected')
    expect(hook.current.screenState).toMatchObject({
      kind: 'error',
      message: 'Waiting for desktop...'
    })
  })
})
