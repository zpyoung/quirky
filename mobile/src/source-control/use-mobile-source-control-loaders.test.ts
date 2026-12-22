import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { View } from 'react-native'
import { createFakeRpcClient } from '../mobile-web-shell/bridge-host-test-fakes'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { useMobileSourceControlLoaders } from './use-mobile-source-control-loaders'

vi.mock('expo-router', async () => {
  const React = await import('react')
  return { useFocusEffect: (effect: () => void) => React.useEffect(effect, [effect]) }
})

// Overlapping compares are written as explicit settlement orders, so each case states its schedule.

const WORKTREE = 'repo42::/p'
const IDENTITY = `host-1:${WORKTREE}`

type PendingCall = { method: string; params: unknown; settle: (reply: RpcResponse) => void }

const STATUS_REPLY = rpcOk({
  branch: 'feature',
  head: 'head-oid',
  entries: [{ path: 'src/app.ts', status: 'modified', area: 'unstaged', added: 4, removed: 1 }],
  upstreamStatus: { hasUpstream: true, ahead: 1, behind: 0, upstreamName: 'origin/feature' }
})

const REPO_LIST_REPLY = rpcOk({ repos: [] })

function worktreeReply(baseRef: string): RpcResponse {
  return rpcOk({ worktree: { baseRef } })
}

function compareReply(baseRef: string): RpcResponse {
  return rpcOk({
    summary: {
      baseRef,
      baseOid: 'base-oid',
      compareRef: 'feature',
      headOid: 'head-oid',
      mergeBase: 'merge-base',
      changedFiles: 1,
      status: 'ready'
    },
    entries: [{ path: 'src/app.ts', status: 'modified', added: 2, removed: 1 }]
  })
}

function fakeClient(calls: PendingCall[]): RpcClient {
  return rpcTestClient(
    (method, params) =>
      new Promise<RpcResponse>((resolve) => calls.push({ method, params, settle: resolve }))
  )
}

/** Settles the oldest unanswered call for `method`, which is what orders one attempt against another. */
async function settleOldest(
  calls: PendingCall[],
  method: string,
  reply: RpcResponse
): Promise<void> {
  const index = calls.findIndex((call) => call.method === method)
  if (index === -1) {
    throw new Error(`The schedule expected a pending ${method}`)
  }
  const [call] = calls.splice(index, 1)
  await act(async () => call.settle(reply))
}

/** Settles the compare an attempt sent, named by the base ref that attempt resolved. */
async function settleCompare(calls: PendingCall[], baseRef: string): Promise<void> {
  const index = calls.findIndex(
    (call) =>
      call.method === 'git.branchCompare' &&
      typeof call.params === 'object' &&
      call.params !== null &&
      'baseRef' in call.params &&
      call.params.baseRef === baseRef
  )
  if (index === -1) {
    throw new Error(`The schedule expected a pending compare against ${baseRef}`)
  }
  const [call] = calls.splice(index, 1)
  await act(async () => call.settle(compareReply(baseRef)))
}

/** Resolves one whole base-ref lookup: the worktree summary and the repo list go out together. */
async function settleBaseRefLookup(calls: PendingCall[], baseRef: string): Promise<void> {
  await settleOldest(calls, 'worktree.show', worktreeReply(baseRef))
  await settleOldest(calls, 'repo.list', REPO_LIST_REPLY)
}

function pendingCount(calls: PendingCall[], method: string): number {
  return calls.filter((call) => call.method === method).length
}

/** Stable across renders: the mount effect keys on the callbacks it was handed, so a fresh closure
 *  per render would re-send the status load and hide the schedule these cases are written in. */
const IGNORE_ACTION_ERROR = (): void => {}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `setRootRef` compares the node against null and returns; it reads no member of it.
const ROOT_NODE = {} as View

describe('useMobileSourceControlLoaders branch compare', () => {
  type Route = { identityKey: string; worktreeId: string }
  const route: Route = { identityKey: IDENTITY, worktreeId: WORKTREE }

  async function mount() {
    const calls: PendingCall[] = []
    const client = fakeClient(calls)
    const hook = await mountHookAsync(
      ({ identityKey, worktreeId }: Route) =>
        useMobileSourceControlLoaders({
          client,
          connState: 'connected',
          statusIdentityKey: identityKey,
          worktreeId,
          setActionError: IGNORE_ACTION_ERROR
        }),
      route
    )
    // A forced load starts a second attempt; an unforced one would join the in-flight status.
    const forceReload = () =>
      act(async () => {
        void hook.current.loadStatus({ force: true })
      })
    return { calls, hook, forceReload }
  }

  const readyAgainstMain = {
    kind: 'ready',
    result: expect.objectContaining({
      summary: expect.objectContaining({ baseRef: 'origin/main' })
    })
  }

  it('lets the newest compare publish and refuses the one it superseded', async () => {
    const { calls, hook, forceReload } = await mount()

    await settleOldest(calls, 'git.status', STATUS_REPLY)
    await settleBaseRefLookup(calls, 'origin/dev')
    expect(pendingCount(calls, 'git.branchCompare')).toBe(1)

    // The second attempt starts while the first compare is still out.
    await forceReload()
    await settleOldest(calls, 'git.status', STATUS_REPLY)
    await settleBaseRefLookup(calls, 'origin/main')
    // Two physical compares, not one: an attempt never shares its predecessor's reply.
    expect(pendingCount(calls, 'git.branchCompare')).toBe(2)

    await settleCompare(calls, 'origin/main')
    expect(hook.current.branchCompareState).toEqual(readyAgainstMain)

    // The superseded reply settles last and has nowhere to land.
    await settleCompare(calls, 'origin/dev')
    expect(hook.current.branchCompareState).toEqual(readyAgainstMain)
  })

  it('sends no compare for an attempt superseded while it resolved its base ref', async () => {
    const { calls, hook, forceReload } = await mount()

    await settleOldest(calls, 'git.status', STATUS_REPLY)
    expect(pendingCount(calls, 'worktree.show')).toBe(1)

    await forceReload()
    await settleOldest(calls, 'git.status', STATUS_REPLY)

    // The superseded attempt resumes with its base ref in hand and must stop there.
    await settleBaseRefLookup(calls, 'origin/dev')
    expect(pendingCount(calls, 'git.branchCompare')).toBe(0)

    await settleBaseRefLookup(calls, 'origin/main')
    expect(pendingCount(calls, 'git.branchCompare')).toBe(1)

    await settleCompare(calls, 'origin/main')
    expect(hook.current.branchCompareState).toEqual(readyAgainstMain)
  })

  it('sends no compare for an attempt the route detached under', async () => {
    const { calls, hook } = await mount()
    await act(async () => hook.current.setRootRef(ROOT_NODE))

    await settleOldest(calls, 'git.status', STATUS_REPLY)
    expect(pendingCount(calls, 'worktree.show')).toBe(1)

    // Only the detach's reset() retires the attempt; dropping the mount latch is not enough.
    await act(async () => hook.current.setRootRef(null))

    await settleBaseRefLookup(calls, 'origin/dev')
    expect(pendingCount(calls, 'git.branchCompare')).toBe(0)
  })

  it('refuses a compare whose route identity moved while it was out', async () => {
    const { calls, hook } = await mount()

    await settleOldest(calls, 'git.status', STATUS_REPLY)
    await settleBaseRefLookup(calls, 'origin/dev')
    expect(pendingCount(calls, 'git.branchCompare')).toBe(1)

    // The route is reused for another worktree whose status is still out.
    await hook.rerenderAsync({
      identityKey: 'host-1:repo42::/other',
      worktreeId: 'repo42::/other'
    })
    expect(hook.current.branchCompareState).toEqual({ kind: 'idle' })

    await settleCompare(calls, 'origin/dev')
    expect(hook.current.branchCompareState).toEqual({ kind: 'idle' })
  })
})

describe('useMobileSourceControlLoaders status on reconnect', () => {
  // The page hides the status Retry while unreachable, so the read must come back on its own.
  it('reads status again when the shell reconnects, which is what the missing page Retry relies on', async () => {
    const hook = await mountHookAsync(
      (props: { client: RpcClient | null; connState: ConnectionState }) =>
        useMobileSourceControlLoaders({
          ...props,
          statusIdentityKey: IDENTITY,
          worktreeId: WORKTREE,
          setActionError: IGNORE_ACTION_ERROR
        }),
      { client: null, connState: 'reconnecting' }
    )
    const client = createFakeRpcClient()
    await hook.rerenderAsync({ client, connState: 'connected' })
    expect(client.requests.map((request) => request.method)).toContain('git.status')
  })
})
