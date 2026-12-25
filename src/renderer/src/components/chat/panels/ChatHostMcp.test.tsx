// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
import type { PluginAgentDriver } from '../../../../../shared/plugins/plugin-agent-manifest'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  loadHostStructuredAgents,
  readHostStructuredAgentsForRuntime,
  resetHostStructuredAgentsForTests
} from '@/runtime/host-structured-agents'
import { ChatHostMcp } from './ChatHostMcp'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  store: {
    runtimeStatusByEnvironmentId: new Map([['env-1', { status: { runtimeId: 'rt-1' } }]])
  }
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mocks.store) => unknown) => select(mocks.store),
    { getState: () => mocks.store, subscribe: () => () => {} }
  )
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => true
}))

const AGENT = 'bolt-p0123456789'
const LOCAL: RuntimeClientTarget = { kind: 'local' }
const PAIRED: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

/** What each host lists the one agent id as. */
function hostsRunIt(drivers: { local?: PluginAgentDriver; paired?: PluginAgentDriver }): void {
  mocks.call.mockImplementation(async (target: RuntimeClientTarget) => ({
    agents: [
      {
        agent: AGENT,
        capabilities: {},
        driver: target.kind === 'local' ? drivers.local : drivers.paired
      }
    ]
  }))
}

async function listAgents(executionHostId: string, runtimeId: string | null): Promise<void> {
  await act(() =>
    loadHostStructuredAgents(
      executionHostId,
      [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
      runtimeId
    )
  )
}

function control(target: RuntimeClientTarget, agent = AGENT): HTMLElement | null {
  const { container } = render(<ChatHostMcp target={target} agent={agent} worktreeId="repo::/w" />)
  return container.firstElementChild instanceof HTMLElement ? container.firstElementChild : null
}

describe('the chat’s MCP control', () => {
  beforeEach(() => {
    mocks.call.mockReset()
  })
  afterEach(() => {
    cleanup()
    resetHostStructuredAgentsForTests()
    localStorage.clear()
  })

  it.each(['pi-rpc', 'pi-durable'] as const)(
    'is hidden once the chat’s host says it runs the plugin agent on %s',
    async (driver) => {
      hostsRunIt({ local: driver })
      render(<ChatHostMcp target={LOCAL} agent={AGENT} worktreeId="repo::/w" />)
      expect(screen.getByRole('button', { name: 'MCP Servers' })).toBeInTheDocument()

      await listAgents('local', null)

      expect(screen.queryByRole('button', { name: 'MCP Servers' })).toBeNull()
    }
  )

  it('stays for a plugin agent on acp', async () => {
    hostsRunIt({ local: 'acp' })
    await listAgents('local', null)
    expect(readHostStructuredAgentsForRuntime('local', null)).toMatchObject([{ driver: 'acp' }])

    expect(control(LOCAL)).toHaveTextContent('MCP Servers')
  })

  it('stays while the driver is unknown: no answer yet, or a row that names none', async () => {
    hostsRunIt({})
    render(<ChatHostMcp target={LOCAL} agent={AGENT} worktreeId="repo::/w" />)
    expect(screen.getByRole('button', { name: 'MCP Servers' })).toBeInTheDocument()

    await listAgents('local', null)
    expect(readHostStructuredAgentsForRuntime('local', null)).toMatchObject([{ agent: AGENT }])

    expect(screen.getByRole('button', { name: 'MCP Servers' })).toBeInTheDocument()
  })

  it('follows the chat’s own host where two run one id on different drivers', async () => {
    hostsRunIt({ local: 'acp', paired: 'pi-rpc' })
    await listAgents('local', null)
    await listAgents('runtime:env-1', 'rt-1')

    expect(control(PAIRED)).toBeNull()
    expect(control(LOCAL)).not.toBeNull()

    cleanup()
    resetHostStructuredAgentsForTests()
    hostsRunIt({ local: 'pi-rpc', paired: 'acp' })
    await listAgents('local', null)
    await listAgents('runtime:env-1', 'rt-1')

    expect(control(LOCAL)).toBeNull()
    expect(control(PAIRED)).not.toBeNull()
  })

  it('stays hidden for the built-in Pi', () => {
    expect(control(LOCAL, 'pi')).toBeNull()
  })
})
