import { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import type { Worktree } from '../worktree/workspace-list-types'
import { QODER_OWNED_TERMINAL_CREATE_CAPABILITY } from '../../../src/shared/qoder-terminal-create-capability'

const connection = vi.hoisted((): { client: RpcClient | null; state: ConnectionState } => ({
  client: null,
  state: 'connected'
}))
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => connection,
  useForceReconnect: () => vi.fn()
}))
import { useMobileAgentHistoryState } from './use-mobile-agent-history-state'
import {
  buildMobileAiVaultResumeLaunch,
  readMobileAiVaultResumeHost,
  resumeAiVaultSessionInTerminal
} from '../session/ai-vault-resume-launch'

type Send = RpcClient['sendRequest']

function fakeClient(sendRequest: Send, generation?: () => number): RpcClient {
  return {
    ...rpcTestClient([]),
    sendRequest,
    getState: () => connection.state,
    ...(generation ? { getGeneration: generation } : {})
  }
}

const emptyHistory = rpcOk({ sessions: [], issues: [] })

it.each([
  'host/client replacement',
  'host replacement',
  'same-client generation',
  'legacy-client reconnect'
])('requires current host evidence before owned resume: %s', async (scenario) => {
  const cap = QODER_OWNED_TERMINAL_CREATE_CAPABILITY
  const worktrees: Worktree[] = []
  let generation = 1
  let hostId = 'owned-host-a'
  const firstStatus = rpcOk({ hostPlatform: 'darwin', capabilities: ['aiVault.v1', cap] })
  const initialSend = vi.fn<Send>(async (method) =>
    method === 'status.get' ? firstStatus : emptyHistory
  )
  const initialClient = fakeClient(
    initialSend,
    scenario === 'legacy-client reconnect' ? undefined : () => generation
  )
  connection.client = initialClient
  connection.state = 'connected'
  const hook = await mountHookAsync(
    () =>
      useMobileAgentHistoryState({
        hostId,
        worktreeId: 'owned-worktree',
        worktrees,
        worktreesLoaded: true
      }),
    undefined
  )
  const read = () => hook.current
  const rerender = () => hook.rerenderAsync(undefined)
  expect(read().screenState.kind).toBe('ready')
  expect(readMobileAiVaultResumeHost(read().hostStatusResult).capabilities).toContain(cap)
  const retiredStatus = deferredPromise<RpcResponse>()
  initialSend.mockImplementation(async () => retiredStatus.promise)
  let refresh: Promise<void> | undefined
  await act(async () => {
    refresh = read().onRefresh()
  })
  const pendingStatus = deferredPromise<RpcResponse>()
  const currentSend = vi.fn<Send>(async (method) => {
    if (method === 'status.get') {
      return pendingStatus.promise
    }
    if (method === 'session.tabs.createTerminal') {
      return rpcOk({
        tab: { type: 'terminal', id: 'owned-tab', terminal: 'owned-pty', title: 'Terminal' }
      })
    }
    return method === 'terminal.send' ? rpcOk({ send: { accepted: true } }) : emptyHistory
  })
  let currentClient = initialClient
  if (scenario === 'host/client replacement') {
    currentClient = fakeClient(currentSend, () => 2)
    connection.client = currentClient
    hostId = 'owned-host-b'
  } else {
    initialSend.mockImplementation(currentSend)
    if (scenario === 'host replacement') {
      hostId = 'owned-host-b'
    } else if (scenario === 'same-client generation') {
      generation = 2
    } else {
      connection.state = 'reconnecting'
      await rerender()
      connection.state = 'connected'
    }
  }
  await rerender()
  expect(read().screenState.kind).toBe('ready')
  const launch = buildMobileAiVaultResumeLaunch({
    session: {
      agent: 'qoder',
      sessionId: 'owned-session',
      cwd: '/owned/workspace',
      codexHome: null
    },
    hostPlatform: 'darwin'
  })
  await act(async () => {
    retiredStatus.resolve(firstStatus)
    await refresh
  })
  const pendingHost = readMobileAiVaultResumeHost(read().hostStatusResult)
  expect(pendingHost.capabilities?.includes(cap) ?? false).toBe(false)
  await resumeAiVaultSessionInTerminal(currentClient, 'owned-worktree', {
    ...launch,
    hostCapabilities: pendingHost.capabilities,
    clientMutationId: 'pending-probe-resume'
  })
  const firstCreate = currentSend.mock.calls.find(
    ([method]) => method === 'session.tabs.createTerminal'
  )
  expect(firstCreate?.[1]).not.toHaveProperty('command')
  expect(currentSend.mock.calls.map(([method]) => method)).toContain('terminal.send')
  await act(async () => {
    pendingStatus.resolve(rpcOk({ hostPlatform: 'linux', capabilities: ['aiVault.v1', cap] }))
  })
  expect(readMobileAiVaultResumeHost(read().hostStatusResult)).toEqual({
    platform: 'linux',
    capabilities: ['aiVault.v1', cap]
  })
  currentSend.mockClear()
  await resumeAiVaultSessionInTerminal(currentClient, 'owned-worktree', {
    ...launch,
    hostCapabilities: readMobileAiVaultResumeHost(read().hostStatusResult).capabilities,
    clientMutationId: 'current-probe-resume'
  })
  expect(
    currentSend.mock.calls.find(([method]) => method === 'session.tabs.createTerminal')?.[1]
  ).toEqual(expect.objectContaining({ command: launch.command }))
  expect(currentSend.mock.calls.map(([method]) => method)).not.toContain('terminal.send')
})
