import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { resolveMobileBranchCompareBaseRef } from './mobile-branch-base-ref'

const repoList = (worktreeBaseRef: string | null) =>
  rpcOk({ repos: [{ id: 'repo-1', worktreeBaseRef }] })

async function resolve(...replies: RpcResponse[]) {
  const client = rpcTestClient(replies)
  const baseRef = await resolveMobileBranchCompareBaseRef(client, 'repo-1::/tmp/wt')
  return { baseRef, methods: client.sendRequest.mock.calls.map(([method]) => method) }
}

describe('resolveMobileBranchCompareBaseRef', () => {
  it('prefers the per-worktree base ref over the repo default', async () => {
    await expect(
      resolve(rpcOk({ worktree: { baseRef: 'origin/release' } }), repoList('origin/main'))
    ).resolves.toEqual({ baseRef: 'origin/release', methods: ['worktree.show', 'repo.list'] })
  })

  it('falls back to repo worktreeBaseRef when the worktree has no pinned base', async () => {
    const { baseRef } = await resolve(
      rpcOk({ worktree: { baseRef: null } }),
      repoList('origin/main')
    )
    expect(baseRef).toBe('origin/main')
  })

  it('falls back to repo.baseRefDefault when metadata reads have no base', async () => {
    await expect(
      resolve(
        rpcFail('old host', 'runtime_error'),
        repoList(null),
        rpcOk({ defaultBaseRef: 'origin/main' })
      )
    ).resolves.toEqual({
      baseRef: 'origin/main',
      methods: ['worktree.show', 'repo.list', 'repo.baseRefDefault']
    })
  })
})
