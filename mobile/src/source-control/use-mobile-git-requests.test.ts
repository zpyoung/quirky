import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { directWire, directWireTracker } from '../transport/direct-rpc-wire-test-harness'
import { useMobileGitRequests } from './use-mobile-git-requests'

afterEach(() => {
  vi.useRealTimers()
})

describe('useMobileGitRequests', () => {
  it('waits for a commit whose hooks run for five minutes', async () => {
    vi.useFakeTimers()
    const tracker = directWireTracker(directWire())
    const client = {
      ...rpcTestClient([]),
      sendRequest: tracker.sendRequest.bind(tracker)
    }
    const hook = mountHook(
      () => useMobileGitRequests({ client, connState: 'connected', worktreeId: 'wt-1' }),
      undefined
    )

    const outcome = hook.current.sendCommitRequest('feat: test').catch((error: unknown) => error)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    })
    tracker.resolve({ ...rpcOk({ success: true }), id: 'rpc-1' })

    expect(await outcome).toEqual({ success: true })
  })
})
