import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { PrActionsEngine, type PrActionMutations } from './pr-actions-engine'
import {
  fetchMergePR,
  fetchRemovePRReviewers,
  fetchRequestPRReviewers,
  fetchRerunPRChecks,
  fetchUpdatePRState
} from './github-pr-mutations'

const WORKTREE_ID = 'repo-42::/path/to/wt'
const ENTERPRISE_PR_REPO = { owner: 'fork', repo: 'proj', host: 'github.acme.test' }

const okStatus = () => rpcOk({ ok: true })

function statusClient(response = okStatus()) {
  return rpcTestClient(() => response)
}

type Outcome = { ok: true } | { ok: false; error: string }

function failing(error: string) {
  return vi.fn(async () => ({ ok: false as const, error }))
}

function makeEngine(
  overrides: Partial<PrActionMutations> = {},
  prRepo: typeof ENTERPRISE_PR_REPO | null = null
) {
  const ok = async () => ({ ok: true as const })
  const mutations: PrActionMutations = {
    mergePR: vi.fn(ok),
    setPRAutoMerge: vi.fn(ok),
    updatePRState: vi.fn(ok),
    requestReviewers: vi.fn(ok),
    removeReviewers: vi.fn(ok),
    rerunChecks: vi.fn(ok),
    ...overrides
  }
  const refetch = vi.fn(async () => {})
  const engine = new PrActionsEngine({
    mutations,
    prNumber: 7,
    headSha: 'abc123',
    prRepo,
    refetch,
    onChange: vi.fn()
  })
  return { engine, mutations, refetch }
}

describe('mutation wrappers — prRepo + param shapes', () => {
  it('mergePR carries method + prRepo (fork) and uses the id: repo selector', async () => {
    const client = statusClient()
    await fetchMergePR(client, WORKTREE_ID, {
      prNumber: 7,
      method: 'squash',
      prRepo: ENTERPRISE_PR_REPO
    })
    expect(client.sendRequest).toHaveBeenCalledWith(
      'github.mergePR',
      expect.objectContaining({
        repo: 'id:repo-42',
        prNumber: 7,
        method: 'squash',
        prRepo: ENTERPRISE_PR_REPO
      })
    )
  })

  it('updatePRState carries the host-qualified PR repo and state update', async () => {
    const client = statusClient()
    await fetchUpdatePRState(client, WORKTREE_ID, {
      prNumber: 7,
      state: 'closed',
      prRepo: ENTERPRISE_PR_REPO
    })
    expect(client.sendRequest.mock.calls[0][1]).toEqual({
      repo: 'id:repo-42',
      prNumber: 7,
      updates: { state: 'closed' },
      prRepo: ENTERPRISE_PR_REPO
    })
  })

  it('updatePRState reopen passes state:open', async () => {
    const client = statusClient()
    await fetchUpdatePRState(client, WORKTREE_ID, { prNumber: 7, state: 'open' })
    expect(client.sendRequest.mock.calls[0][1]).toMatchObject({ updates: { state: 'open' } })
  })

  it('request/remove reviewers carry the host-qualified PR repo', async () => {
    const client = statusClient()
    const target = { prNumber: 7, prRepo: ENTERPRISE_PR_REPO }
    await fetchRequestPRReviewers(client, WORKTREE_ID, { ...target, reviewers: ['alice'] })
    await fetchRemovePRReviewers(client, WORKTREE_ID, { ...target, reviewers: ['bob'] })
    expect(client.sendRequest.mock.calls.map(([, params]) => params)).toMatchObject([
      { reviewers: ['alice'], prRepo: ENTERPRISE_PR_REPO },
      { reviewers: ['bob'], prRepo: ENTERPRISE_PR_REPO }
    ])
  })

  it('rerunPRChecks carries failedOnly, headSha, and the host-qualified PR repo', async () => {
    const client = statusClient()
    const args = { prNumber: 7, headSha: 'abc', failedOnly: true, prRepo: ENTERPRISE_PR_REPO }
    await fetchRerunPRChecks(client, WORKTREE_ID, args)
    expect(client.sendRequest.mock.calls[0][1]).toMatchObject(args)
  })

  it('a host { ok:false, error } result surfaces as a failure outcome', async () => {
    const client = statusClient(rpcOk({ ok: false, error: 'merge blocked' }))
    const outcome = await fetchMergePR(client, WORKTREE_ID, { prNumber: 7 })
    expect(outcome).toEqual({ ok: false, error: 'merge blocked' })
  })
})

describe('PrActionsEngine — merge', () => {
  it('merge fires with the chosen method and refetches on success', async () => {
    const { engine, mutations, refetch } = makeEngine()
    await engine.merge('rebase')
    expect(mutations.mergePR).toHaveBeenCalledWith({ prNumber: 7, method: 'rebase', prRepo: null })
    expect(refetch).toHaveBeenCalledOnce()
    expect(engine.error).toBeNull()
    expect(engine.busy).toBeNull()
  })

  it('transient merge failure sets a non-blocking error and no refetch', async () => {
    const { engine, refetch } = makeEngine({ mergePR: failing('network timeout') })
    await engine.merge('squash')
    expect(engine.error).toBe('network timeout')
    expect(engine.blocked).toBeNull()
    expect(refetch).not.toHaveBeenCalled()
  })
})

describe('PrActionsEngine — auto-merge optimistic revert', () => {
  it('reverts the optimistic toggle on transient failure', async () => {
    const { engine, mutations } = makeEngine(
      { setPRAutoMerge: failing('connection lost') },
      ENTERPRISE_PR_REPO
    )
    await engine.setAutoMerge(true, 'squash')
    expect(mutations.setPRAutoMerge).toHaveBeenCalledWith({
      prNumber: 7,
      enabled: true,
      method: 'squash',
      prRepo: ENTERPRISE_PR_REPO
    })
    expect(engine.resolveAutoMerge(false)).toBe(false)
    expect(engine.error).toBe('connection lost')
  })

  it('keeps the optimistic value through success until refetch', async () => {
    const { engine, refetch } = makeEngine()
    await engine.setAutoMerge(true)
    // After success the optimism clears to authoritative (refetch supplies truth).
    expect(engine.resolveAutoMerge(true)).toBe(true)
    expect(refetch).toHaveBeenCalledOnce()
  })
})

describe('PrActionsEngine — updateState close/reopen', () => {
  it('close fires state:closed and reopen fires state:open', async () => {
    const { engine, mutations } = makeEngine({}, ENTERPRISE_PR_REPO)
    await engine.updateState('closed')
    await engine.updateState('open')
    const target = { prNumber: 7, prRepo: ENTERPRISE_PR_REPO }
    expect(mutations.updatePRState).toHaveBeenNthCalledWith(1, { ...target, state: 'closed' })
    expect(mutations.updatePRState).toHaveBeenNthCalledWith(2, { ...target, state: 'open' })
  })
})

describe('PrActionsEngine — reviewers', () => {
  it('requestReviewer adds via requestReviewers with a host-qualified PR repo', async () => {
    const { engine, mutations } = makeEngine({}, ENTERPRISE_PR_REPO)
    await engine.requestReviewer('alice')
    expect(mutations.requestReviewers).toHaveBeenCalledWith({
      prNumber: 7,
      reviewers: ['alice'],
      prRepo: ENTERPRISE_PR_REPO
    })
  })

  it('removeReviewer optimistic revert on transient failure', async () => {
    const { engine } = makeEngine({ removeReviewers: failing('temporary error') })
    await engine.removeReviewer('bob')
    expect(engine.resolveReviewerRequested('bob', true)).toBe(true)
    expect(engine.error).toBe('temporary error')
  })
})

describe('PrActionsEngine — rerun checks', () => {
  it('fires failedOnly:true with headSha and refetches on success', async () => {
    const { engine, mutations, refetch } = makeEngine({}, ENTERPRISE_PR_REPO)
    await engine.rerunFailingChecks()
    expect(mutations.rerunChecks).toHaveBeenCalledWith({
      prNumber: 7,
      headSha: 'abc123',
      failedOnly: true,
      prRepo: ENTERPRISE_PR_REPO
    })
    expect(refetch).toHaveBeenCalledOnce()
  })
})

describe('PrActionsEngine — permanent failure (403)', () => {
  it('routes a permission denial to blocked, clears optimism, no auto-retry/refetch', async () => {
    const { engine, mutations, refetch } = makeEngine({
      setPRAutoMerge: failing('HTTP 403: forbidden')
    })
    await engine.setAutoMerge(true)
    expect(engine.blocked).toBe('HTTP 403: forbidden')
    expect(engine.error).toBeNull()
    expect(engine.resolveAutoMerge(false)).toBe(false)
    expect(refetch).not.toHaveBeenCalled()
    expect(mutations.setPRAutoMerge).toHaveBeenCalledOnce()
  })
})

describe('PrActionsEngine — last-intent-wins under out-of-order responses', () => {
  it('A resolving after B does not overwrite B (B is latest)', async () => {
    const dA = deferredPromise<Outcome>()
    const dB = deferredPromise<Outcome>()
    const replies = [dA.promise, dB.promise]
    const { engine } = makeEngine({ setPRAutoMerge: vi.fn(async () => replies.shift()!) })
    const pA = engine.setAutoMerge(true)
    const pB = engine.setAutoMerge(false)
    expect(engine.resolveAutoMerge(false)).toBe(false)

    // A resolves late and must not flip back to its intent.
    dA.resolve({ ok: true })
    await pA
    expect(engine.resolveAutoMerge(false)).toBe(false)

    dB.resolve({ ok: true })
    await pB
    expect(engine.resolveAutoMerge(false)).toBe(false)
  })
})

describe('PrActionsEngine — busy targeting', () => {
  it('busy targets only the firing row and clears afterward', async () => {
    const reply = deferredPromise<{ ok: true }>()
    const { engine } = makeEngine({ requestReviewers: vi.fn(() => reply.promise) })
    const p = engine.requestReviewer('alice')
    expect(engine.isBusy({ kind: 'reviewer', login: 'alice' })).toBe(true)
    expect(engine.isBusy({ kind: 'reviewer', login: 'bob' })).toBe(false)
    expect(engine.isBusy({ kind: 'merge' })).toBe(false)
    reply.resolve({ ok: true })
    await p
    expect(engine.busy).toBeNull()
  })
})
