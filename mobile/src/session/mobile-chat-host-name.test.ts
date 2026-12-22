import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import { useMobileChatHostName } from './mobile-chat-host-name'

function serverAnswering(result: Record<string, unknown>) {
  const sendRequest = vi.fn(async () => ({
    id: 'rpc-1',
    ok: true,
    result,
    _meta: { runtimeId: 'server' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only status.get is sent through it.
  return { client: { sendRequest } as unknown as RpcClient, sendRequest }
}

async function hostName(server?: { client: RpcClient; state: 'connected' | 'reconnecting' }) {
  const seen: (string | null)[] = []
  function Probe(): ReactNode {
    seen.push(useMobileChatHostName('desk'))
    return null
  }
  const tree = server
    ? createElement(WorkspaceServerContext.Provider, { value: server }, createElement(Probe))
    : createElement(Probe)
  let renderer: ReactTestRenderer | null = null
  await act(async () => {
    renderer = create(tree)
  })
  await act(async () => renderer?.unmount())
  return seen.at(-1)
}

describe("the name of a chat's host on the phone", () => {
  it('is the paired desktop for a chat it does not relay', async () => {
    await expect(hostName()).resolves.toBe('desk')
  })

  it("is the relayed server's own name, asked of that server", async () => {
    const server = serverAnswering({ machineName: ' build-box ' })
    await expect(hostName({ client: server.client, state: 'connected' })).resolves.toBe('build-box')
    expect(server.sendRequest).toHaveBeenCalledWith('status.get')
  })

  it('is unknown, never the desktop, while the server has given no name', async () => {
    const unnamed = serverAnswering({})
    await expect(hostName({ client: unnamed.client, state: 'connected' })).resolves.toBeNull()
    const away = serverAnswering({ machineName: 'build-box' })
    await expect(hostName({ client: away.client, state: 'reconnecting' })).resolves.toBeNull()
    expect(away.sendRequest).not.toHaveBeenCalled()
  })
})
