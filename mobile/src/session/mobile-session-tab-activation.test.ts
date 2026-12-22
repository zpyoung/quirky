import { describe, expect, it, vi } from 'vitest'
import { rpcOk } from '../test-support/rpc-test-client'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import type { RpcClient } from '../transport/rpc-client'
import { activateMobileSessionTab, focusMobileTerminal } from './mobile-session-tab-activation'

function cutoverThenOk() {
  return vi
    .fn<RpcClient['sendRequest']>()
    .mockRejectedValueOnce(new LogicalClientCutoverError())
    .mockResolvedValueOnce(rpcOk({}))
}

describe('mobile session tab activation', () => {
  it('retries terminal focus once on the authenticated replacement after cutover', async () => {
    const sendRequest = cutoverThenOk()

    await expect(focusMobileTerminal({ sendRequest }, 'terminal-1')).resolves.toMatchObject({
      ok: true
    })
    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).toHaveBeenNthCalledWith(1, 'terminal.focus', {
      terminal: 'terminal-1',
      navigation: 'host'
    })
    expect(sendRequest).toHaveBeenNthCalledWith(2, 'terminal.focus', {
      terminal: 'terminal-1',
      navigation: 'host'
    })
  })

  it('retries session-tab activation with the same target after cutover', async () => {
    const sendRequest = cutoverThenOk()
    const params = {
      worktree: 'id:worktree-1',
      tabId: 'tab-1',
      leafId: 'leaf-1',
      notifyClients: false as const,
      navigation: 'caller' as const,
      intent: 'user' as const
    }

    await expect(activateMobileSessionTab({ sendRequest }, params)).resolves.toMatchObject({
      ok: true
    })
    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).toHaveBeenNthCalledWith(1, 'session.tabs.activate', params)
    expect(sendRequest).toHaveBeenNthCalledWith(2, 'session.tabs.activate', params)
  })

  it('does not retry unrelated transport failures', async () => {
    const sendRequest = vi.fn<RpcClient['sendRequest']>().mockRejectedValue(new Error('offline'))

    await expect(focusMobileTerminal({ sendRequest }, 'terminal-1')).rejects.toThrow('offline')
    expect(sendRequest).toHaveBeenCalledOnce()
  })

  it('retries at most once when consecutive cutovers interrupt activation', async () => {
    const sendRequest = vi
      .fn<RpcClient['sendRequest']>()
      .mockRejectedValue(new LogicalClientCutoverError())

    await expect(
      activateMobileSessionTab(
        { sendRequest },
        {
          worktree: 'id:worktree-1',
          tabId: 'tab-1',
          notifyClients: false,
          navigation: 'caller'
        }
      )
    ).rejects.toBeInstanceOf(LogicalClientCutoverError)
    expect(sendRequest).toHaveBeenCalledTimes(2)
  })
})
