import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import { FLOATING_WORKSPACE_WORKTREE_ID } from './floating-workspace'
import { useMobileNativeChatReadability } from './use-mobile-native-chat-readability'

const repoList = (id: string, connectionId: string | null) =>
  rpcOk({ repos: [{ id, connectionId }] })

async function mount(connectionId: string | null, worktreeId = 'repo::/worktree') {
  const client = rpcTestClient(() => repoList('repo', connectionId))
  const hook = await mountHookAsync(
    (id: string) => useMobileNativeChatReadability(client, id),
    worktreeId
  )
  return { hook, sendRequest: client.sendRequest }
}

describe('useMobileNativeChatReadability', () => {
  it.each([null, 'runtime-ssh-environment'])(
    'admits local and runtime-owned transcript hosts (%s)',
    async (connectionId) => {
      expect((await mount(connectionId)).hook.current).toBe(true)
    }
  )

  it('fails closed for Model-A SSH transcript hosts', async () => {
    expect((await mount('model-a-ssh')).hook.current).toBe(false)
  })

  it('treats the host-local floating workspace as readable without listing repos', async () => {
    const { hook, sendRequest } = await mount(null, FLOATING_WORKSPACE_WORKTREE_ID)

    expect(hook.current).toBe(true)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('fails closed immediately while a reused route resolves its new worktree', async () => {
    const next = deferredPromise<RpcResponse>()
    const client = rpcTestClient([])
    client.sendRequest
      .mockResolvedValueOnce(repoList('local-repo', null))
      .mockReturnValueOnce(next.promise)
    const hook = await mountHookAsync<string, boolean>(
      (id: string) => useMobileNativeChatReadability(client, id),
      'local-repo::/one'
    )
    expect(hook.current).toBe(true)

    hook.rerender('ssh-repo::/two')
    expect(hook.current).toBe(false)
    await act(async () => {
      next.resolve(repoList('ssh-repo', 'model-a-ssh'))
      await Promise.resolve()
    })
    expect(hook.current).toBe(false)
  })
})
