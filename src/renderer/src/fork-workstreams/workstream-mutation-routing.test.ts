import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkstreamsBridge } from '../../../shared/fork-workstreams/workstreams-bridge-contract'
import {
  dispatchWorkstreamMutation,
  WorkstreamBridgeUnavailableError
} from './workstream-mutation-routing'

const runtimeRpc = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: runtimeRpc.callRuntimeRpc }))

function bridgeWith(overrides: Partial<WorkstreamsBridge>): WorkstreamsBridge {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test bridge only needs the methods the routed mutation calls.
  return overrides as WorkstreamsBridge
}

describe('dispatchWorkstreamMutation', () => {
  beforeEach(() => {
    runtimeRpc.callRuntimeRpc.mockReset()
  })

  it('sends a remote-owned mutation to the owning environment, not the bridge', async () => {
    const setLiaisonEnabled = vi.fn()
    runtimeRpc.callRuntimeRpc.mockResolvedValue({ workstream: { id: 'ws_remote' } })

    await dispatchWorkstreamMutation('env-1', bridgeWith({ setLiaisonEnabled }), 'ruleAdd', {
      id: 'ws_remote',
      text: 'api before web'
    })

    expect(runtimeRpc.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'workstream.ruleAdd',
      { id: 'ws_remote', text: 'api before web' }
    )
    expect(setLiaisonEnabled).not.toHaveBeenCalled()
  })

  it('sends a locally owned mutation through the bridge', async () => {
    const decisionAnswer = vi.fn().mockResolvedValue({ decision: { id: 'dec_1' } })
    const params = { id: 'ws_local', decisionId: 'dec_1', optionId: 'allow' }

    await dispatchWorkstreamMutation(null, bridgeWith({ decisionAnswer }), 'decisionAnswer', params)

    expect(decisionAnswer).toHaveBeenCalledWith(params)
    expect(runtimeRpc.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('sends a remote-owned todo edit to the owning environment, not the bridge', async () => {
    const todoUpdate = vi.fn()
    runtimeRpc.callRuntimeRpc.mockResolvedValue({ workstream: { id: 'ws_remote' } })

    await dispatchWorkstreamMutation('env-1', bridgeWith({ todoUpdate }), 'todoUpdate', {
      id: 'ws_remote',
      todoId: 't1',
      state: 'done'
    })

    expect(runtimeRpc.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'workstream.todoUpdate',
      { id: 'ws_remote', todoId: 't1', state: 'done' }
    )
    expect(todoUpdate).not.toHaveBeenCalled()
  })

  it('sends a locally owned todo add through the bridge', async () => {
    const todoAdd = vi.fn().mockResolvedValue({ workstream: { id: 'ws_local' } })

    await dispatchWorkstreamMutation(null, bridgeWith({ todoAdd }), 'todoAdd', {
      id: 'ws_local',
      text: 'Link the PRs'
    })

    expect(todoAdd).toHaveBeenCalledWith({ id: 'ws_local', text: 'Link the PRs' })
    expect(runtimeRpc.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('sends a remote-owned summary mark-seen to the owning environment, not the bridge', async () => {
    const summaryMarkSeen = vi.fn()
    runtimeRpc.callRuntimeRpc.mockResolvedValue({ workstream: { id: 'ws_remote' } })

    await dispatchWorkstreamMutation('env-1', bridgeWith({ summaryMarkSeen }), 'summaryMarkSeen', {
      id: 'ws_remote',
      version: 3
    })

    expect(runtimeRpc.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'workstream.summaryMarkSeen',
      { id: 'ws_remote', version: 3 }
    )
    expect(summaryMarkSeen).not.toHaveBeenCalled()
  })

  it('sends a locally owned summary mark-seen through the bridge', async () => {
    const summaryMarkSeen = vi.fn().mockResolvedValue({ workstream: { id: 'ws_local' } })

    await dispatchWorkstreamMutation(null, bridgeWith({ summaryMarkSeen }), 'summaryMarkSeen', {
      id: 'ws_local',
      version: 3
    })

    expect(summaryMarkSeen).toHaveBeenCalledWith({ id: 'ws_local', version: 3 })
    expect(runtimeRpc.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('rejects a locally owned mutation when the window has no bridge', async () => {
    await expect(
      dispatchWorkstreamMutation(null, null, 'setLiaisonEnabled', { id: 'ws_local', enabled: true })
    ).rejects.toBeInstanceOf(WorkstreamBridgeUnavailableError)
  })
})
