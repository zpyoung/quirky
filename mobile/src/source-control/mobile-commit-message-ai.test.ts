import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { cancelMobileCommitMessage, requestMobileCommitMessage } from './mobile-commit-message-ai'

const request = (reply: RpcResponse) => requestMobileCommitMessage(rpcTestClient([reply]), 'wt-1')
const sentTo = (client: ReturnType<typeof rpcTestClient>) =>
  client.sendRequest.mock.calls.map((call) => call.slice(0, 2))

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
