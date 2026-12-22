import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())

vi.mock('../worktree/project-sections-operations', () => ({
  projectSectionsRead: { request },
  readServedProjectSections: (reply: { catalog?: unknown } | null) => ({
    kind: 'answered',
    value: reply?.catalog ?? null
  })
}))

import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import { useHostProjectSections } from './use-host-project-sections'

function clientDouble(): RpcClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only compares the client by identity and hands it to the mocked read.
  return {} as RpcClient
}

type Options = Parameters<typeof useHostProjectSections>[0]

const stateFor = (
  clientRef: { current: RpcClient | null },
  setServedProjectSections: (value: unknown) => void = () => {}
): Options['state'] => ({ clientRef, setServedProjectSections, setHostProjectGroups: () => {} })

describe('useHostProjectSections', () => {
  beforeEach(() => {
    request.mockReset()
  })

  it('fetches the catalog at once when the screen moves to another host client', async () => {
    request.mockResolvedValue({ ok: true })
    const first = clientDouble()
    const second = clientDouble()
    const clientRef: { current: RpcClient | null } = { current: first }
    const hook = mountHook(
      ({ client, hostId }: { client: RpcClient; hostId: string }) =>
        useHostProjectSections({
          client,
          connState: 'connected',
          hostId,
          state: stateFor(clientRef)
        }),
      { client: first, hostId: 'a' }
    )
    await act(async () => hook.current())
    await act(async () => hook.current())
    expect(request).toHaveBeenCalledTimes(1)

    clientRef.current = second
    hook.rerender({ client: second, hostId: 'b' })
    await act(async () => hook.current())
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith(second)
  })

  it('reads again after a read in flight when an invalidation arrives during it', async () => {
    const firstReply = deferredPromise<unknown>()
    request.mockReturnValueOnce(firstReply.promise)
    request.mockResolvedValueOnce({ ok: true, catalog: 'moved' })
    const client = clientDouble()
    const served: unknown[] = []
    const state = stateFor({ current: client }, (value) => served.push(value))
    const hook = mountHook(
      () => useHostProjectSections({ client, connState: 'connected', hostId: 'a', state }),
      undefined
    )
    const invalidate = () => hook.current({ force: true, queueIfInFlight: true })
    let first!: Promise<void>
    act(() => {
      first = invalidate()
    })
    // reposChanged while the first read is in flight: that read may predate the move
    await act(async () => invalidate())
    await act(async () => {
      firstReply.resolve({ ok: true, catalog: 'before' })
      await first
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(served).toEqual(['before', 'moved'])
  })

  it('reads nothing while the sidebar feed carries the catalog', async () => {
    const client = clientDouble()
    const hook = mountHook(
      () =>
        useHostProjectSections({
          client,
          connState: 'connected',
          hostId: 'a',
          state: stateFor({ current: client }),
          feedCarriesCatalog: () => true
        }),
      undefined
    )
    await act(async () => hook.current())
    expect(request).not.toHaveBeenCalled()
  })
})
