import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../../src/main/text-generation/source-control-generation-limits'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { directWire, directWireTracker } from '../transport/direct-rpc-wire-test-harness'
import type { RpcResponse } from '../transport/types'
import { cancelMobileCommitMessage, requestMobileCommitMessage } from './mobile-commit-message-ai'

const request = (reply: RpcResponse) => requestMobileCommitMessage(rpcTestClient([reply]), 'wt-1')
const sentTo = (client: ReturnType<typeof rpcTestClient>) =>
  client.sendRequest.mock.calls.map((call) => call.slice(0, 2))

afterEach(() => {
  vi.useRealTimers()
})

describe('requestMobileCommitMessage', () => {
  it('returns the generated message on success', async () => {
    const client = rpcTestClient([rpcOk({ success: true, message: 'feat: do the thing' })])
    await expect(requestMobileCommitMessage(client, 'wt-1')).resolves.toEqual({
      success: true,
      message: 'feat: do the thing'
    })
    expect(sentTo(client)).toEqual([['git.generateCommitMessage', { worktree: 'id:wt-1' }]])
  })

  it.each([
    [
      'maps a host failure result to { success:false }',
      rpcOk({ success: false, error: 'no model configured' }),
      { success: false, error: 'no model configured' }
    ],
    [
      'preserves the canceled flag',
      rpcOk({ success: false, error: 'canceled', canceled: true }),
      { success: false, error: 'canceled', canceled: true }
    ],
    [
      'maps an RPC transport failure to { success:false }',
      rpcFail('disconnected'),
      { success: false, error: 'disconnected' }
    ]
  ])('%s', async (_name, reply, result) => {
    await expect(request(reply)).resolves.toEqual(result)
  })

  it('coerces a malformed failure payload to a non-empty error string', async () => {
    await expect(request(rpcOk({ success: false }))).resolves.toMatchObject({
      success: false,
      error: 'No commit message generated'
    })
  })

  it('keeps a message that takes the host its whole generation limit', async () => {
    vi.useFakeTimers()
    const socket = directWire()
    const tracker = directWireTracker(socket)
    const result = requestMobileCommitMessage(tracker, 'wt-1')
    // Why: on a regression the request rejects while the clock advances, before the assertion awaits it.
    result.catch(() => {})

    await vi.advanceTimersByTimeAsync(SOURCE_CONTROL_GENERATION_TIMEOUT_MS)
    tracker.resolve({
      ...rpcOk({ success: true, message: 'feat: slow agent' }),
      id: socket.frames()[0].id
    })

    await expect(result).resolves.toEqual({ success: true, message: 'feat: slow agent' })
  })

  it('treats an empty message as failure', async () => {
    const result = await request(rpcOk({ success: true, message: '' }))
    expect(result.success).toBe(false)
  })
})

describe('cancelMobileCommitMessage', () => {
  it('calls the cancel RPC', async () => {
    const client = rpcTestClient([rpcOk({})])
    await cancelMobileCommitMessage(client, 'wt-1')
    expect(sentTo(client)).toEqual([['git.cancelGenerateCommitMessage', { worktree: 'id:wt-1' }]])
  })
})
