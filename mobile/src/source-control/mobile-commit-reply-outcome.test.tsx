import { act, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { RpcClientRequestTracker } from '../transport/rpc-client-request-tracker'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcRequestFrame } from '../transport/rpc-envelope-fields'
import { idleRunnerParams } from './mobile-source-control-runners.test-fixture'

vi.mock('expo-router', async () =>
  (await import('./mobile-source-control-runners.test-fixture')).inertExpoRouter()
)

import { useRouteHandoff } from '../navigation/route-handoff'
import { useMobileGitRequests } from './use-mobile-git-requests'
import { useMobileSourceControlRunners } from './use-mobile-source-control-runners'

const MESSAGE = 'fix: slow hooks'

/** A connected host that answers only when told to, behind the phone's real request deadlines. */
function silentHost() {
  const frames: RpcRequestFrame[] = []
  const requests = new RpcClientRequestTracker({
    nextId: () => `frame-${frames.length + 1}`,
    getState: () => 'connected',
    waitForConnected: () => Promise.resolve(),
    sendFrame: (frame) => {
      frames.push(frame)
      return true
    }
  })
  const client: RpcClient = {
    ...rpcTestClient([]),
    sendRequest: (method, params, options) => requests.sendRequest(method, params, options)
  }
  return {
    client,
    sent: () => frames.map((frame) => frame.method),
    reply: (method: string, result: unknown) => {
      const frame = frames.find((sent) => sent.method === method)
      if (!frame) {
        throw new Error(`${method} was not sent`)
      }
      return act(async () => {
        requests.resolve({ ...rpcOk(result), id: frame.id })
      })
    },
    drop: () =>
      act(async () => {
        requests.rejectAll('Connection closed', { deliveryUnknown: true })
      })
  }
}

function mountCommitBox(client: RpcClient) {
  const params = idleRunnerParams()
  const box = mountHook(() => {
    const [commitMessage, setCommitMessage] = useState(MESSAGE)
    const git = useMobileGitRequests({ client, connState: 'connected', worktreeId: 'wt-1' })
    const runners = useMobileSourceControlRunners({
      ...params,
      ...git,
      client,
      commitMessage,
      setCommitMessage,
      router: useRouteHandoff(),
      mountedRef: useRef(true),
      busyActionRef: useRef<string | null>(null)
    })
    return { commitMessage, runners }
  }, undefined)
  return { box, params }
}

type Runners = ReturnType<typeof useMobileSourceControlRunners>
const COMMITS: [string, (runners: Runners) => Promise<unknown>][] = [
  ['Commit', (runners) => runners.commit()],
  [
    'Commit & Push',
    (runners) => runners.runActionSheetCommitSequence('commit-push', [{ method: 'git.push' }])
  ]
]

async function start(box: { current: { runners: Runners } }, run: (typeof COMMITS)[number][1]) {
  let done: Promise<unknown> = Promise.resolve()
  await act(async () => {
    done = run(box.current.runners)
  })
  return () => act(async () => void (await done))
}

describe('a commit from the phone', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits out slow commit hooks and then pushes', async () => {
    const host = silentHost()
    const { box, params } = mountCommitBox(host.client)
    const finish = await start(box, COMMITS[1][1])
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
    await host.reply('git.commit', { success: true })
    await host.reply('git.push', null)
    await finish()

    expect(host.sent()).toEqual(['git.commit', 'git.push'])
    expect(params.recordCommitFailure.mock.calls).toEqual([[null]])
    expect(box.current.commitMessage).toBe('')
  })

  it.each(COMMITS)('%s re-reads status when the reply is lost', async (_name, run) => {
    const host = silentHost()
    const { box, params } = mountCommitBox(host.client)
    const finish = await start(box, run)
    await host.drop()
    await finish()

    expect(params.recordCommitFailure.mock.calls).toEqual([[null]])
    expect(params.loadStatus.mock.calls).toEqual([
      [{ preserveReadyOnFailure: true, clearActionErrorOnSuccess: false, force: true }]
    ])
    expect(params.setActionError.mock.lastCall?.[0]).toMatch(/may still be running/)
    expect(box.current.commitMessage).toBe(MESSAGE)
    expect(host.sent()).toEqual(['git.commit'])
  })

  it.each(COMMITS)('%s still reports a commit the host refused', async (_name, run) => {
    const host = silentHost()
    const { box, params } = mountCommitBox(host.client)
    const finish = await start(box, run)
    await host.reply('git.commit', { success: false, error: 'lint-staged failed' })
    await finish()

    expect(params.recordCommitFailure).toHaveBeenLastCalledWith({
      error: 'lint-staged failed',
      commitMessage: MESSAGE,
      stagedEntries: []
    })
    expect(host.sent()).toEqual(['git.commit'])
  })
})
