import { beforeEach, expect, it, vi } from 'vitest'
import { confirmAndAbortPausedOperation } from './paused-operation-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: call }))

const target = { kind: 'environment', environmentId: 'host' } as const
const operation = { kind: 'rebase', runId: 'confirmed' } as const

function rpcFailure(code: string) {
  return new RuntimeRpcCallError({
    id: 'request',
    ok: false,
    error: { code, message: code },
    _meta: { runtimeId: 'host' }
  })
}

beforeEach(() => {
  call.mockReset()
})

it('offers legacy Abort only after method-not-found and rechecks the confirmed run', async () => {
  call
    .mockResolvedValueOnce(operation)
    .mockRejectedValueOnce(rpcFailure('method_not_found'))
    .mockResolvedValueOnce(operation)
    .mockResolvedValueOnce(undefined)
  const confirmed = vi.fn().mockResolvedValue(true)

  await confirmAndAbortPausedOperation(target, 'tree', 'rebase', confirmed)

  expect(confirmed.mock.calls).toEqual([[false], [true]])
  expect(call).toHaveBeenLastCalledWith(
    target,
    'git.abortRebase',
    { worktree: 'id:tree' },
    { timeoutMs: 30_000 }
  )
})

it('does not dispatch legacy Abort when the current run is a replacement', async () => {
  call
    .mockResolvedValueOnce(operation)
    .mockRejectedValueOnce(rpcFailure('method_not_found'))
    .mockResolvedValueOnce({ ...operation, runId: 'replacement' })

  await expect(
    confirmAndAbortPausedOperation(target, 'tree', 'rebase', async () => true)
  ).rejects.toThrow('operation changed')
  expect(call.mock.calls.map(([, method]) => method)).not.toContain('git.abortRebase')
})

it('does not downgrade an Abort refused by the host', async () => {
  call.mockResolvedValueOnce(operation).mockRejectedValueOnce(rpcFailure('forbidden'))

  await expect(
    confirmAndAbortPausedOperation(target, 'tree', 'rebase', async () => true)
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(call.mock.calls.map(([, method]) => method)).not.toContain('git.abortRebase')
})

it('requires confirmation on a host without the run-ID reader', async () => {
  call.mockRejectedValueOnce(rpcFailure('method_not_found')).mockResolvedValueOnce('merge')
  const confirmed = vi.fn().mockResolvedValue(false)

  await confirmAndAbortPausedOperation(target, 'tree', 'merge', confirmed)

  expect(confirmed).toHaveBeenCalledWith(true)
  expect(call.mock.calls.map(([, method]) => method)).not.toContain('git.abortMerge')
})
