import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MobileCreatePrEligibilityState } from './mobile-create-pr-action'
import { reviewEligibility } from './mobile-hosted-review.test-fixture'
import {
  buildMobileHostedReviewEligibilityLoadKey,
  renderedMobileHostedReviewEligibilityState,
  shouldFetchMobileHostedReviewEligibility,
  useMobileHostedReviewEligibility
} from './use-mobile-hosted-review-eligibility'

const branchState = {
  hostId: 'host-1',
  worktreeId: 'wt-1',
  branch: 'feature',
  hasUpstream: true,
  ahead: 0,
  behind: 0,
  hasUncommittedChanges: false
}

const loadKey = (overrides: Partial<typeof branchState> = {}) =>
  buildMobileHostedReviewEligibilityLoadKey({ ...branchState, ...overrides })

describe('mobile hosted review eligibility loader core', () => {
  it('does not fetch while disconnected or detached', () => {
    const client = rpcTestClient([])
    expect(
      shouldFetchMobileHostedReviewEligibility({
        client,
        connState: 'disconnected',
        branch: 'feature'
      })
    ).toBe(false)
    expect(
      shouldFetchMobileHostedReviewEligibility({ client, connState: 'connected', branch: null })
    ).toBe(false)
  })

  it.each([
    [
      'builds distinct keys for different branches',
      { branch: 'feature-a' },
      { branch: 'feature-b' }
    ],
    ['scopes load identity to the paired host', { hostId: 'local' }, { hostId: 'ssh-builder' }]
  ])('%s', (_name, one, other) => {
    const first = loadKey(one)
    const second = loadKey(other)

    expect(first.identity).not.toBe(second.identity)
    expect(first.fetch).not.toBe(second.fetch)
  })
})

// A fetch-imminent frame must not paint as `idle`, or the Create PR row pops in a frame later.
describe('rendered eligibility state', () => {
  const key = loadKey()
  const rendered = (state: MobileCreatePrEligibilityState, shouldFetch = true) =>
    renderedMobileHostedReviewEligibilityState({ snapshot: { key, state }, key, shouldFetch })

  it('renders fetch-imminent idle as an in-flight load', () => {
    expect(rendered({ kind: 'idle' })).toEqual({ kind: 'loading', eligibility: null })
  })

  it('passes resolved and refetch states through untouched', () => {
    const eligibility = { ...reviewEligibility(), reviewLookupOutcome: 'not_found' } as const
    const states: MobileCreatePrEligibilityState[] = [
      { kind: 'ready', eligibility },
      { kind: 'loading', eligibility },
      { kind: 'error' }
    ]
    for (const state of states) {
      expect(rendered(state)).toBe(state)
    }
  })

  it('renders idle when a fetch is not possible, hiding stale snapshots in the same render', () => {
    const eligibility = { ...reviewEligibility(), reviewLookupOutcome: 'not_found' } as const
    expect(rendered({ kind: 'ready', eligibility }, false)).toEqual({ kind: 'idle' })
  })
})

describe('eligibility request ordering', () => {
  const newest = reviewEligibility({ canCreate: false, blockedReason: 'existing_review' })

  function deferredClient() {
    const requests: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
    const client = rpcTestClient((method) => {
      if (method !== 'hostedReview.getCreationEligibility') {
        return rpcFail('no workspace base')
      }
      const request = deferredPromise<RpcResponse>()
      requests.push(request)
      return request.promise
    })
    const mount = () =>
      mountHookAsync<boolean, MobileCreatePrEligibilityState>(
        (hasUncommittedChanges) =>
          useMobileHostedReviewEligibility({
            ...branchState,
            client,
            connState: 'connected',
            hasUncommittedChanges
          }),
        false
      )
    const resolve = (index: number, result: unknown) =>
      act(async () => requests[index]!.resolve(rpcOk(result)))
    return { requests, mount, resolve }
  }

  it('does not let an older response overwrite the newest state', async () => {
    const { requests, mount, resolve } = deferredClient()
    const hook = await mount()
    await hook.rerenderAsync(true)
    expect(requests).toHaveLength(2)

    await resolve(1, newest)
    await resolve(0, reviewEligibility())

    expect(hook.current).toMatchObject({ kind: 'ready', eligibility: newest })
  })

  it('disables a ready snapshot in the render that changes its fetch key', async () => {
    const { mount, resolve } = deferredClient()
    const ready = reviewEligibility()
    const hook = await mount()
    await resolve(0, ready)
    expect(hook.current).toMatchObject({ kind: 'ready', eligibility: ready })

    await hook.rerenderAsync(true)
    expect(hook.current).toMatchObject({ kind: 'loading', eligibility: ready })
  })

  it('invalidates a request when its hook instance unmounts', async () => {
    const { requests, mount, resolve } = deferredClient()
    const first = await mount()
    first.unmount()
    const second = await mount()
    expect(requests).toHaveLength(2)

    await resolve(1, newest)
    await resolve(0, reviewEligibility())

    expect(second.current).toMatchObject({ kind: 'ready', eligibility: newest })
  })
})
