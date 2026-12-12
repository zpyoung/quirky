import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../../../../shared/folder-workspace-types'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { ALL_RPC_METHODS } from '../index'
import { SCOPED_WORKER_PEER_METHODS, bindScopedWorkerPeer } from './scoped-worker-peer-methods'

const MEMBER: WorkspaceKey = 'worktree:repo::/peer/api'

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = eraseRpcMethods(SCOPED_WORKER_PEER_METHODS).find(
    (candidate) => candidate.name === name
  )
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return await method.handler(method.params.parse(params), ctx)
}

function boundRuntime() {
  const runtime = new QuirkyRuntimeService()
  const headOf = vi.fn(async () => 'head_1')
  const resolveLocalWorkspace = vi.fn(() => ({
    kind: 'git' as const,
    path: '/peer/api',
    repoId: 'repo',
    branch: null
  }))
  bindScopedWorkerPeer(runtime, {
    userDataDir: '/peer-data',
    resolveLocalWorkspace,
    functions: { headOf }
  })
  return { runtime, headOf, resolveLocalWorkspace }
}

const HEAD_PARAMS = { workspaceKey: MEMBER, op: 'head', args: {} }

describe('pipeline.scopedWorkerOp', () => {
  it('is registered with workspace permission', () => {
    const registered = ALL_RPC_METHODS.find((method) => method.name === 'pipeline.scopedWorkerOp')
    expect(registered?.permission).toBe('workspace')
  })

  it('rejects every caller that is not a paired non-mobile runtime with no session claim', async () => {
    const { runtime, headOf, resolveLocalWorkspace } = boundRuntime()
    const mobile: RpcContext = {
      runtime,
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      clientKind: 'mobile'
    }
    const ios: RpcContext = { runtime, caller: { kind: 'paired-device', deviceId: 'ios-1' } }
    Reflect.set(ios, 'clientKind', 'ios')
    const forbidden: RpcContext[] = [
      { runtime },
      { runtime, caller: { kind: 'local-cli' } },
      { runtime, caller: { kind: 'desktop' } },
      mobile,
      ios,
      {
        runtime,
        caller: { kind: 'paired-device', deviceId: 'peer-1' },
        clientKind: 'runtime',
        orchestrationCompatibilityEvidence: { agentSessionId: 'claude_orch_1' }
      }
    ]

    for (const ctx of forbidden) {
      await expect(call('pipeline.scopedWorkerOp', HEAD_PARAMS, ctx)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
    }
    expect(resolveLocalWorkspace).not.toHaveBeenCalled()
    expect(headOf).not.toHaveBeenCalled()
  })

  it('runs the op for a paired runtime peer', async () => {
    const { runtime, headOf } = boundRuntime()
    const peer: RpcContext = {
      runtime,
      caller: { kind: 'paired-device', deviceId: 'peer-runtime-1' },
      clientKind: 'runtime'
    }

    await expect(call('pipeline.scopedWorkerOp', HEAD_PARAMS, peer)).resolves.toEqual({
      head: 'head_1'
    })
    expect(headOf).toHaveBeenCalledWith('/peer/api')
  })

  it('reports an unavailable runtime when the peer ops were never bound', async () => {
    const peer: RpcContext = {
      runtime: new QuirkyRuntimeService(),
      caller: { kind: 'paired-device', deviceId: 'peer-runtime-1' },
      clientKind: 'runtime'
    }

    await expect(call('pipeline.scopedWorkerOp', HEAD_PARAMS, peer)).rejects.toMatchObject({
      reason: 'runtime_unavailable'
    })
  })
})
