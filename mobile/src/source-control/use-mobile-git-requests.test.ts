import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REBASE_FROM_BASE_OPERATION_TIMEOUT_MS } from '../../../src/shared/git-rebase-source'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { directWire, directWireTracker } from '../transport/direct-rpc-wire-test-harness'
import { useMobileGitRequests } from './use-mobile-git-requests'

afterEach(() => {
  vi.useRealTimers()
})

describe('useMobileGitRequests', () => {
  function mountSlowHost() {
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
    const replyAfter = async (ms: number, result: unknown) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
      tracker.resolve({ ...rpcOk(result), id: 'rpc-1' })
    }
    return { hook, replyAfter }
  }

  it('waits for a commit whose hooks run for five minutes', async () => {
    const { hook, replyAfter } = mountSlowHost()
    const outcome = hook.current.sendCommitRequest('feat: test').catch((error: unknown) => error)
    await replyAfter(5 * 60_000, { success: true })

    expect(await outcome).toEqual({ success: true })
  })

  it('waits for a rebase that takes the host its whole limit', async () => {
    const { hook, replyAfter } = mountSlowHost()
    const outcome = hook.current
      .sendGitRequest('git.rebaseFromBase', { baseRef: 'origin/main' })
      .catch((error: unknown) => error)
    await replyAfter(REBASE_FROM_BASE_OPERATION_TIMEOUT_MS, 'rebased')

    expect(await outcome).toBe('rebased')
  })
})
