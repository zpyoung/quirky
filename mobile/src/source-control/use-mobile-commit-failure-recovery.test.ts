import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import type { MobileCommitFailureRecovery } from './mobile-commit-failure-recovery'

vi.mock('../components/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => ({
    hostCapabilities: [
      'agent.launch.v2',
      'agent.launch.replay.v1',
      'agent.launch.replay-required.v1'
    ],
    statusPending: false,
    statusReadable: true
  })
}))

import { useMobileCommitFailureRecovery } from './use-mobile-commit-failure-recovery'

const LAUNCHED_WITH_WARNING = rpcOk({
  outcome: { kind: 'terminal', handle: 'term-1' },
  worktreeId: 'wt-1',
  receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: 'd' },
  prompt: { delivery: 'submit', outcome: 'handed-to-terminal' },
  warning: 'the requested arguments were ignored.'
})

function hostClient(launchReply: () => Promise<RpcResponse>) {
  return rpcTestClient((method) => {
    if (method === 'repo.list') {
      return rpcOk({ repos: [{ id: 'wt-1' }] })
    }
    if (method === 'settings.get') {
      return rpcOk({ settings: { defaultTuiAgent: 'codex' } })
    }
    if (method === 'preflight.detectAgents') {
      return rpcOk(['codex'])
    }
    return launchReply()
  })
}

const FAILURE: MobileCommitFailureRecovery = {
  error: 'pre-commit hook failed',
  commitMessage: 'wip',
  stagedEntries: []
}

describe('useMobileCommitFailureRecovery', () => {
  const mount = (client: RpcClient) =>
    mountHook(
      (failure: MobileCommitFailureRecovery | null) =>
        useMobileCommitFailureRecovery({
          client,
          connState: 'connected',
          worktreeId: 'wt-1',
          workspaceLabel: 'feature-login',
          failure
        }),
      FAILURE
    )

  it('reports the host warning on a launch that went ahead as a warning, not an error', async () => {
    const recovery = mount(hostClient(async () => LAUNCHED_WITH_WARNING))
    let succeeded: boolean | undefined
    await act(async () => {
      succeeded = await recovery.current.launch()
    })
    expect(succeeded).toBe(true)
    expect(recovery.current.launchError).toBeNull()
    expect(recovery.current.launchWarning).toBe('the requested arguments were ignored.')
    expect(recovery.current.launchSuccess).toBe('Agent started in feature-login')
    // A new failure is a new launch; the old one's note does not carry over.
    recovery.rerender({ ...FAILURE, error: 'another hook failed' })
    expect(recovery.current.launchWarning).toBeNull()
    expect(recovery.current.launchSuccess).toBeNull()
  })

  it('starts one agent for two taps before the first one re-renders', async () => {
    const answered = deferredPromise<void>()
    const client = hostClient(async () => {
      await answered.promise
      return LAUNCHED_WITH_WARNING
    })
    const { launch } = mount(client).current
    let taps: boolean[] = []
    await act(async () => {
      const both = Promise.all([launch(), launch()])
      answered.resolve()
      taps = (await both).map(Boolean)
    })
    expect(taps).toEqual([true, false])
    expect(
      client.sendRequest.mock.calls.filter(([method]) => method === 'agent.launchReplay')
    ).toHaveLength(1)
  })
})
