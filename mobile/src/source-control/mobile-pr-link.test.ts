import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import {
  buildWorktreeSetHostedReviewLinkParams,
  buildWorktreeSetLinkParams,
  fetchWorktreeLinkedPR,
  linkMobilePr
} from './mobile-pr-link'

describe('buildWorktreeSetLinkParams', () => {
  it('sets linkedPR to a number when linking', () => {
    expect(buildWorktreeSetLinkParams('repo42::/p', 12)).toEqual({
      worktree: 'id:repo42::/p',
      linkedPR: 12
    })
  })

  it('sets linkedPR to null when unlinking', () => {
    expect(buildWorktreeSetLinkParams('repo42::/p', null)).toEqual({
      worktree: 'id:repo42::/p',
      linkedPR: null
    })
  })
})

describe('buildWorktreeSetHostedReviewLinkParams', () => {
  it.each([
    ['github', 'linkedPR'],
    ['gitlab', 'linkedGitLabMR']
  ] as const)('maps %s reviews to the matching worktree field', (provider, key) => {
    expect(buildWorktreeSetHostedReviewLinkParams('repo42::/p', provider, 12)).toEqual({
      worktree: 'id:repo42::/p',
      [key]: 12
    })
  })

  it('includes a submitted base ref so mobile diff review refreshes against the review base', () => {
    expect(
      buildWorktreeSetHostedReviewLinkParams('repo42::/p', 'github', 12, {
        baseRef: ' origin/release '
      })
    ).toEqual({
      worktree: 'id:repo42::/p',
      baseRef: 'origin/release',
      linkedPR: 12
    })
  })

  it('does not invent a metadata field for unsupported providers', () => {
    expect(buildWorktreeSetHostedReviewLinkParams('repo42::/p', 'unsupported', 12)).toEqual({
      worktree: 'id:repo42::/p'
    })
  })
})

const rejecting = (message: string) =>
  rpcTestClient(() => {
    throw new Error(message)
  })

describe('fetchWorktreeLinkedPR', () => {
  const read = (reply: RpcResponse) => fetchWorktreeLinkedPR(rpcTestClient([reply]), 'w')

  it('returns the linkedPR number when present', async () => {
    expect(await read(rpcOk({ worktree: { linkedPR: 12 } }))).toBe(12)
  })

  it('returns null when unset, null, or non-numeric', async () => {
    expect(await read(rpcOk({ worktree: {} }))).toBeNull()
    expect(await read(rpcOk({ worktree: { linkedPR: null } }))).toBeNull()
    expect(await read(rpcOk({ worktree: { linkedPR: 'x' } }))).toBeNull()
  })

  it('returns null when the request fails', async () => {
    expect(await read(rpcFail('x'))).toBeNull()
  })

  it('returns null when the request rejects (no escaping rejection)', async () => {
    expect(await fetchWorktreeLinkedPR(rejecting('transport closed'), 'w')).toBeNull()
  })
})

describe('linkMobilePr transport rejection', () => {
  it('normalizes a thrown sendRequest into { ok:false, error }', async () => {
    expect(await linkMobilePr(rejecting('socket hung up'), 'w', 5)).toEqual({
      ok: false,
      error: 'socket hung up'
    })
  })
})
