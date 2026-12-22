import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import { FakeSession } from '../transport/rpc-session-test-fake'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import {
  type ProviderLoadActionsInput,
  useMobileTasksProviderLoadActions
} from './use-mobile-tasks-provider-load-actions'

vi.mock('./mobile-tasks-dependencies', async () => {
  const { useCallback } = await import('react')
  return { useCallback }
})
vi.mock('./mobile-tasks-legacy-foundation', () => ({}))

function mountRefresh(client: RpcClient, clientRef: { current: RpcClient | null }) {
  const setJiraConnection = vi.fn()
  const jiraStatusRequestIdRef = { current: 0 }
  const hook = mountHook(() => {
    const input: ProviderLoadActionsInput = {
      appliedQuery: '',
      client,
      clientRef,
      connState: 'connected',
      defaultLinearTeamSelectionRef: { current: null },
      githubKind: 'issues',
      setJiraConnection,
      jiraStatusRequestIdRef,
      setLinearConnected: vi.fn(),
      setLinearTeams: vi.fn(),
      setLinearWorkspaces: vi.fn(),
      setSelectedLinearTeamIds: vi.fn(),
      setSelectedLinearWorkspaceId: vi.fn(),
      taskUiReady: true,
      tasksSupported: true
    }
    return useMobileTasksProviderLoadActions(input).refreshJiraConnection
  }, undefined)
  return { setJiraConnection, refresh: () => hook.current() }
}

describe('mobile Jira status host ownership', () => {
  it('applies an explicit status refresh for the current host', async () => {
    const client = new FakeSession('connected')
    client.sendRequest.mockResolvedValue({
      id: 'jira-test',
      ok: true,
      result: { connected: false }
    })
    const fixture = mountRefresh(client, { current: client })
    await fixture.refresh()
    expect(client.sendRequest).toHaveBeenCalledWith('jira.status')
    expect(fixture.setJiraConnection).toHaveBeenCalledTimes(1)
  })

  it('ignores an earlier explicit refresh that settles after a newer one', async () => {
    const client = new FakeSession('connected')
    const earlier = deferredPromise<RpcResponse>()
    const newer = deferredPromise<RpcResponse>()
    client.sendRequest.mockReturnValueOnce(earlier.promise).mockReturnValueOnce(newer.promise)
    const fixture = mountRefresh(client, { current: client })
    const first = fixture.refresh()
    const second = fixture.refresh()
    newer.resolve({ id: 'newer', ok: true, result: { connected: true } })
    await second
    earlier.resolve({ id: 'earlier', ok: true, result: { connected: false } })
    await first
    expect(fixture.setJiraConnection).toHaveBeenCalledTimes(1)
  })

  it('ignores a previous host status that arrives after switching hosts', async () => {
    const client = new FakeSession('connected')
    const nextClient = new FakeSession('connected')
    const status = deferredPromise<RpcResponse>()
    client.sendRequest.mockReturnValue(status.promise)
    const clientRef = { current: client }
    const fixture = mountRefresh(client, clientRef)
    const refresh = fixture.refresh()
    clientRef.current = nextClient
    status.resolve({ id: 'jira-test', ok: true, result: { connected: false } })
    await refresh
    expect(fixture.setJiraConnection).not.toHaveBeenCalled()
  })
})
