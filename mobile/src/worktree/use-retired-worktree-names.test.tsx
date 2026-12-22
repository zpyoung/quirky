import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../src/shared/worktree/retired-name-registry'
import {
  buildRetiredWorktreeNamesRefreshKey,
  useRetiredWorktreeNames
} from './use-retired-worktree-names'

type Props = { repoId: string | null; refreshKey: string }

/** The hook against a client whose reads stay pending until the test lands each one. */
function mountNames() {
  const pending: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
  const client = rpcTestClient(() => {
    const request = deferredPromise<RpcResponse>()
    pending.push(request)
    return request.promise
  })
  const initial: Props = { repoId: 'repo-1', refreshKey: 'a' }
  const hook = mountHook(
    ({ repoId, refreshKey }: Props) => useRetiredWorktreeNames(client, repoId, refreshKey),
    initial
  )
  return {
    hook,
    sendRequest: client.sendRequest,
    get names() {
      return hook.current.names
    },
    settle: (
      index: number,
      retiredNamesByRepo: Record<string, unknown>,
      retiredNameTiersByRepo: Record<string, unknown> = {}
    ) =>
      act(async () => {
        pending[index]!.resolve(rpcOk({ retiredNamesByRepo, retiredNameTiersByRepo }))
      }),
    fail: (index: number) =>
      act(async () => {
        pending[index]!.reject(new Error('host unreachable'))
      })
  }
}

describe('useRetiredWorktreeNames', () => {
  it('builds a stable refresh key without copied-array methods or input mutation', () => {
    const paths = ['/repo/zebra', '/repo/antelope']
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'toSorted')
    Reflect.deleteProperty(Array.prototype, 'toSorted')

    try {
      expect(buildRetiredWorktreeNamesRefreshKey(paths)).toBe('/repo/antelope\0/repo/zebra')
      expect(buildRetiredWorktreeNamesRefreshKey(undefined)).toBe('')
      expect(paths).toEqual(['/repo/zebra', '/repo/antelope'])
    } finally {
      if (descriptor) {
        Reflect.defineProperty(Array.prototype, 'toSorted', descriptor)
      }
    }
  })

  it('reads the selected repo out of the response envelope', async () => {
    const probe = mountNames()
    expect(probe.sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      'worktree.listRetiredNames',
      { repo: 'id:repo-1' }
    ])
    await probe.settle(0, { 'repo-1': ['nautilus'], 'repo-2': ['seahorse'] })
    expect(probe.names).toEqual(['nautilus'])
  })

  it('answers empty for a host that omits the field', async () => {
    const probe = mountNames()
    await probe.settle(0, {})
    expect(probe.hook.current).toEqual(EMPTY_RETIRED_NAME_REGISTRY)
  })

  it('carries the compaction watermark through, so spent tiers are not suggested back', async () => {
    const probe = mountNames()
    await probe.settle(0, { 'repo-1': ['nautilus-2'] }, { 'repo-1': 1 })
    expect(probe.hook.current).toEqual({ exhaustedTiers: 1, names: ['nautilus-2'] })
  })

  it('holds the watermark too when a refresh fails', async () => {
    const probe = mountNames()
    await probe.settle(0, { 'repo-1': [] }, { 'repo-1': 3 })

    probe.hook.rerender({ repoId: 'repo-1', refreshKey: 'b' })
    await probe.fail(1)

    expect(probe.hook.current.exhaustedTiers).toBe(3)
  })

  // Dropping them on error would un-retire every name for the rest of the sheet session.
  it('keeps previously loaded names when a refresh fails', async () => {
    const probe = mountNames()
    await probe.settle(0, { 'repo-1': ['nautilus'] })
    expect(probe.names).toEqual(['nautilus'])

    probe.hook.rerender({ repoId: 'repo-1', refreshKey: 'b' })
    await probe.fail(1)

    expect(probe.names).toEqual(['nautilus'])
  })

  // A workspace created while the sheet is open must reach the pool.
  it('refetches when the workspace list changes', async () => {
    const probe = mountNames()
    await probe.settle(0, { 'repo-1': ['nautilus'] })

    probe.hook.rerender({ repoId: 'repo-1', refreshKey: 'b' })
    expect(probe.sendRequest).toHaveBeenCalledTimes(2)
    // The previous answer stays visible while the refetch is in flight.
    expect(probe.names).toEqual(['nautilus'])

    await probe.settle(1, { 'repo-1': ['nautilus', 'seahorse'] })
    expect(probe.names).toEqual(['nautilus', 'seahorse'])
  })

  it('drops names when the repo changes rather than showing another repo pool', async () => {
    const probe = mountNames()
    await probe.settle(0, { 'repo-1': ['nautilus'] })

    probe.hook.rerender({ repoId: 'repo-2', refreshKey: 'a' })
    expect(probe.names).toEqual([])
  })

  it('reports nothing without a selected repo, and asks the host nothing', () => {
    const probe = mountNames()
    probe.hook.rerender({ repoId: null, refreshKey: 'a' })
    expect(probe.names).toEqual([])
    expect(probe.sendRequest).toHaveBeenCalledTimes(1)
  })
})
