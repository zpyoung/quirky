// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import {
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdateCheckResult
} from '../../../shared/agent-cli-update'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import { AgentCliUpdateRow } from '@/components/status-bar/AgentCliUpdateStatusSegment'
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

it('filters unsafe paired-host actions and drops replies from a replaced pairing', async () => {
  vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
  const { promise, resolve } = Promise.withResolvers<AgentCliUpdateCheckResult>()
  const versions = { installedVersion: '1.0.0', latestVersion: '2.0.0' }
  const offers = [
    {
      ...versions,
      agent: 'claude',
      action: { kind: 'command', command: 'brew upgrade --cask claude-code' }
    },
    {
      ...versions,
      agent: 'codex',
      action: { kind: 'instructions', url: 'https://developers.openai.com/codex/cli/' }
    }
  ]
  mock.call
    .mockReturnValueOnce(
      Promise.resolve({
        updates: [
          ...offers,
          {
            ...versions,
            agent: 'grok',
            action: { kind: 'command', command: 'curl example.test/install | sh' }
          },
          {
            ...versions,
            agent: 'grok',
            action: { kind: 'command', command: 'brew upgrade grok; sh' }
          },
          {
            ...versions,
            agent: 'omp',
            action: { kind: 'instructions', url: 'https://example.test/install' }
          },
          { ...versions, agent: 'unknown', action: { kind: 'update' } },
          { ...versions, installedVersion: 'unknown', agent: 'kimi', action: { kind: 'update' } }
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
    await waitFor(() => expect(result.current).toMatchObject([{ name: 'studio', updates: offers }]))
    expect(result.current[0]?.updates).toEqual(offers)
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

it('lets the owning desktop retry a failed CLI update without choosing another host', async () => {
  const offer = {
    agent: 'grok',
    installedVersion: '1.0.0',
    latestVersion: '2.0.0',
    action: { kind: 'update' }
  } as const
  let attempts = 0
  mock.call.mockReset().mockImplementation(async (route, method) => {
    if (method === 'agentCliUpdate.check') {
      return {
        updates: route.target.kind === 'local' && attempts === 2 ? [] : [offer],
        updating: null
      }
    }
    if (method !== 'agentCliUpdate.run' || route.target.kind !== 'local') {
      throw new Error('The Retry left its install host')
    }
    return ++attempts === 1 ? { ok: false, reason: 'failed' } : { ok: true }
  })
  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment('travel', 'travel-1', 1)],
    runtimeStatusByEnvironmentId: new Map([['travel', status('travel-1', true)]])
  })
  function UpdateRows() {
    return useAgentCliUpdateGroups().map((group) => (
      <ul key={group.key} aria-label={group.name ?? 'This computer'}>
        {group.updates.map((row) => (
          <AgentCliUpdateRow key={row.agent} group={group} row={row} />
        ))}
      </ul>
    ))
  }
  const stop = followAgentCliUpdateHosts()
  const view = render(<UpdateRows />)
  try {
    const owner = within(await view.findByRole('list', { name: 'This computer' }))
    const other = within(await view.findByRole('list', { name: 'travel' }))
    fireEvent.click(owner.getByRole('button', { name: 'Update' }))
    fireEvent.click(await owner.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(view.queryByRole('list', { name: 'This computer' })).toBeNull())
    expect(other.getByRole('button', { name: 'Update' }).hasAttribute('disabled')).toBe(false)
    expect(attempts).toBe(2)
  } finally {
    view.unmount()
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
    useAppStore.setState({ runtimeEnvironments: [], runtimeStatusByEnvironmentId: new Map() })
    stop()
    vi.unstubAllGlobals()
  }
})
