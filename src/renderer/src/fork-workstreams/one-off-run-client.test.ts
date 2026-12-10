import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callOneOffRun } from './one-off-run-client'

const { callRuntimeRpc, oneOffStart, oneOffList } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  oneOffStart: vi.fn(),
  oneOffList: vi.fn()
}))

vi.mock('../runtime/runtime-rpc-client', () => ({ callRuntimeRpc }))
vi.mock('./workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => ({ oneOffStart, oneOffList })
}))

const startParams = {
  workspaceKey: 'worktree:wt-a',
  hostId: 'runtime:env-1',
  pipelineId: 'pipe'
} as const

describe('callOneOffRun host id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    callRuntimeRpc.mockResolvedValue({})
    oneOffStart.mockResolvedValue({})
    oneOffList.mockResolvedValue({ runs: [] })
  })

  it('rewrites the desktop runtime host to local for an environment target', async () => {
    await callOneOffRun({ environmentId: 'env-1' }, 'workstream.oneOffStart', startParams)

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'workstream.oneOffStart',
      { ...startParams, hostId: 'local' }
    )
  })

  it('leaves params without a host id untouched', async () => {
    const params = { workstreamId: 'ws_1' }
    await callOneOffRun({ environmentId: 'env-1' }, 'workstream.oneOffStop', params)

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'workstream.oneOffStop',
      params
    )
  })

  it('passes params unchanged to the local bridge', async () => {
    await callOneOffRun({ environmentId: null }, 'workstream.oneOffList', { hostId: 'local' })

    expect(oneOffList).toHaveBeenCalledWith({ hostId: 'local' })
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })
})
