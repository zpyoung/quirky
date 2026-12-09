// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import {
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdateCheckResult
} from '../../../shared/agent-cli-update'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import { useAppStore } from '@/store'
import { followAgentCliUpdateHosts, useAgentCliUpdateGroups } from './agent-cli-update-state'
import { runtimeEnvironment } from './server-layout-frames.test-fixture'

const mock = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('./host-route-call', () => ({ callHostRoute: mock.call }))

function status(runtimeId: string, capable: boolean): RuntimeEnvironmentStatus {
  return {
    checkedAt: 1,
    status: {
      runtimeId,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: capable ? [AGENT_CLI_UPDATE_RUNTIME_CAPABILITY] : []
    }
  }
}

it('shows offers from the capable paired host and drops replies from a replaced pairing', async () => {
  vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
  const { promise, resolve } = Promise.withResolvers<AgentCliUpdateCheckResult>()
  mock.call
    .mockReturnValueOnce(
      Promise.resolve({
        updates: [
          {
            agent: 'claude',
            installedVersion: '1.0.0',
            latestVersion: '2.0.0',
            action: { kind: 'update' }
          }
        ],
        updating: null
      })
    )
    .mockReturnValueOnce(promise)
  useAppStore.setState({
    runtimeEnvironments: [
      runtimeEnvironment('old', 'pre-update-server', 1),
      runtimeEnvironment('studio', 'studio-1', 1)
    ],
    runtimeStatusByEnvironmentId: new Map([
      ['old', status('pre-update-server', false)],
      ['studio', status('studio-1', true)]
    ])
  })
  const stop = followAgentCliUpdateHosts()
  const { result } = renderHook(useAgentCliUpdateGroups)
  try {
    await waitFor(() =>
      expect(result.current).toMatchObject([{ name: 'studio', updates: [{ agent: 'claude' }] }])
    )
    expect(mock.call).toHaveBeenCalledExactlyOnceWith(
      { at: 'local', target: { kind: 'environment', environmentId: 'studio' } },
      'agentCliUpdate.check',
      undefined,
      expect.objectContaining({ expectedEnvironmentRuntimeId: 'studio-1' })
    )
    act(() =>
      useAppStore.setState({
        runtimeEnvironments: [runtimeEnvironment('studio', 'studio-2', 2)],
        runtimeStatusByEnvironmentId: new Map([['studio', status('studio-2', true)]])
      })
    )
    expect(result.current).toEqual([])
    await act(async () => {
      useAppStore.setState({ runtimeEnvironments: [], runtimeStatusByEnvironmentId: new Map() })
      resolve({
        updates: [
          {
            agent: 'codex',
            installedVersion: '0.140.0',
            latestVersion: '0.141.0',
            action: { kind: 'update' }
          }
        ],
        updating: null
      })
      await promise
    })
    expect(result.current).toEqual([])
  } finally {
    stop()
    vi.unstubAllGlobals()
  }
})
