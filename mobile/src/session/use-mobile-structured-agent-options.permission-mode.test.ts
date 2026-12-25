import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import type { StructuredAgentSessionMutate } from './mobile-structured-agent-session-rpc'
import { useMobileStructuredAgentOptions } from './use-mobile-structured-agent-options'
import { publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

function optionsFor(permissionMode?: string): AgentSessionOptionsResult {
  return {
    models: [{ id: 'gpt-live', label: 'GPT Live', isDefault: true, efforts: [] }],
    current: { model: 'gpt-live', ...(permissionMode ? { permissionMode } : {}) }
  }
}

/** Answers each options read with the next mode in `modes`, repeating the last. */
function optionsClient(...modes: (string | undefined)[]) {
  let reads = 0
  const client: RpcClient = {
    sendRequest: async (method: string) => {
      if (method === 'agentSession.modelCatalog') {
        return {
          id: 'rpc-1',
          ok: false as const,
          error: { code: 'method_not_found', message: 'Unknown method' },
          _meta: { runtimeId: 'runtime-1' }
        }
      }
      const result =
        method === 'agentSession.options'
          ? optionsFor(modes[Math.min(reads++, modes.length - 1)])
          : {}
      return { id: 'rpc-1', ok: true as const, result, _meta: { runtimeId: 'runtime-1' } }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, reads: () => reads }
}

type Controller = ReturnType<typeof useMobileStructuredAgentOptions>
type ProbeProps = {
  client: RpcClient
  fence: number
  optionStamp: string
  agent?: string
  /** The chat's own host, where a plugin agent's driver is read. */
  agentHostId?: string
  hostAdvertisesPermissionModes?: boolean | null
}

const mutate: StructuredAgentSessionMutate = vi.fn()

async function mountOptions(props: ProbeProps) {
  const rendered: { current: Controller | null } = { current: null }
  function Probe(probe: ProbeProps): null {
    rendered.current = useMobileStructuredAgentOptions({
      agent: probe.agent ?? 'codex',
      agentHostId: probe.agentHostId,
      client: probe.client,
      sessionId: 'session-1',
      enabled: true,
      fence: probe.fence,
      mutate,
      optionStamp: probe.optionStamp,
      hostSupport:
        probe.hostAdvertisesPermissionModes === null
          ? null
          : { permissionModes: probe.hostAdvertisesPermissionModes ?? true }
    })
    return null
  }
  let renderer: ReactTestRenderer | null = null
  const settle = () =>
    act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  await act(async () => {
    renderer = create(createElement(Probe, props))
  })
  await settle()
  return {
    offered: () => {
      const entry = rendered.current?.optionSnapshot.find(
        (descriptor) => descriptor.id === 'permissionMode'
      )
      return entry?.kind.type === 'select' ? entry.kind.choices.map((choice) => choice.value) : []
    },
    permission: () => {
      const entry = rendered.current?.optionSnapshot.find(
        (descriptor) => descriptor.id === 'permissionMode'
      )
      return entry?.kind.type === 'select' ? entry.kind.currentValue : null
    },
    rerender: async (next: Partial<ProbeProps>) => {
      await act(async () => {
        renderer?.update(createElement(Probe, { ...props, ...next }))
      })
      await settle()
    },
    /** What the `/`-opened picker is handed back after a pick. */
    surfaceOffered: async (mode: string) => {
      let choices: string[] = []
      await act(async () => {
        const result = await rendered.current?.optionSurface.setOption('permissionMode', mode)
        const entry = result?.snapshot.find((descriptor) => descriptor.id === 'permissionMode')
        choices = entry?.kind.type === 'select' ? entry.kind.choices.map((c) => c.value) : []
      })
      return choices
    },
    pick: async (mode: string) => {
      await act(async () => {
        void rendered.current?.setStructuredOption('permissionMode', mode)
      })
      await settle()
    },
    unmount: () => act(async () => renderer?.unmount())
  }
}

describe('new ACP chat permissions on the phone', () => {
  it.each(['kimi', 'copilot', 'cursor', 'hermes', 'antigravity'])(
    'cannot select Full access for %s',
    async (agent) => {
      const options = await mountOptions({
        client: optionsClient('ask').client,
        agent,
        fence: 1,
        optionStamp: ''
      })
      expect(options.offered()).toContain('ask')
      expect(options.offered()).not.toContain('full-access')
      await options.pick('full-access')
      expect(options.permission()).toBe('ask')
      await options.unmount()
    }
  )
})

describe("a plugin agent's permissions on the phone", () => {
  it.each([
    ['pi-rpc', 'pi-bolt-p0000000001'],
    ['pi-durable', 'pi-durable-p0000000006']
  ] as const)('shows a %s agent full access and never offers Ask', async (driver, agent) => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(agent, { driver })])
    const options = await mountOptions({
      client: optionsClient('full-access').client,
      agent,
      agentHostId: 'host-1',
      fence: 1,
      optionStamp: ''
    })
    expect(options.permission()).toBe('full-access')
    expect(options.offered()).toEqual(['full-access'])
    await options.pick('ask')
    expect(options.permission()).toBe('full-access')
    await options.unmount()
  })

  it('offers only the current mode until the agent row names its driver', async () => {
    const agent = 'other-p0000000002'
    const options = await mountOptions({
      client: optionsClient('full-access').client,
      agent,
      agentHostId: 'host-1',
      fence: 1,
      optionStamp: ''
    })
    expect(options.offered()).toEqual(['full-access'])
    await act(async () => {
      publishMobileHostAgentRows('host-1', [pluginAgentRow(agent, { driver: 'acp' })])
    })
    expect(options.offered()).toEqual(['ask', 'full-access'])
    await options.unmount()
  })

  it("never offers Ask where the chat's own host runs pi-rpc, whatever another host runs", async () => {
    const agent = 'shared-p0000000003'
    publishMobileHostAgentRows('host-pi', [pluginAgentRow(agent, { driver: 'pi-rpc' })])
    publishMobileHostAgentRows('host-acp', [pluginAgentRow(agent, { driver: 'acp' })])
    vi.mocked(mutate).mockClear()

    const options = await mountOptions({
      client: optionsClient('full-access').client,
      agent,
      agentHostId: 'host-pi',
      fence: 1,
      optionStamp: ''
    })
    expect(options.offered()).toEqual(['full-access'])
    await options.pick('ask')
    expect(mutate).not.toHaveBeenCalled()
    await options.unmount()
  })

  it.each([
    ['pi-rpc first', ['pi-rpc', 'acp']],
    ['acp first', ['acp', 'pi-rpc']]
  ] as const)("follows each host's own driver in what is shown and set, %s", async (_, order) => {
    const agent = `both-${order[0] === 'acp' ? 'b' : 'a'}-p0000000005`
    for (const driver of order) {
      publishMobileHostAgentRows(`both-${driver}`, [pluginAgentRow(agent, { driver })])
    }
    vi.mocked(mutate).mockClear()
    vi.mocked(mutate).mockImplementation(() => new Promise(() => {}))

    const pi = await mountOptions({
      client: optionsClient('full-access').client,
      agent,
      agentHostId: 'both-pi-rpc',
      fence: 1,
      optionStamp: ''
    })
    expect(pi.permission()).toBe('full-access')
    expect(pi.offered()).toEqual(['full-access'])
    await pi.pick('ask')
    expect(mutate).not.toHaveBeenCalled()
    expect(await pi.surfaceOffered('ask')).toEqual(['full-access'])
    await pi.unmount()

    const acp = await mountOptions({
      client: optionsClient('ask').client,
      agent,
      agentHostId: 'both-acp',
      fence: 1,
      optionStamp: ''
    })
    expect(acp.permission()).toBe('ask')
    expect(acp.offered()).toEqual(['ask', 'full-access'])
    await acp.pick('full-access')
    expect(acp.permission()).toBe('full-access')
    await acp.pick('ask')
    expect(acp.permission()).toBe('ask')
    expect(mutate).toHaveBeenCalledTimes(2)
    await acp.unmount()
  })

  it("takes no driver from another host while the chat's own has named none", async () => {
    const agent = 'elsewhere-p0000000004'
    publishMobileHostAgentRows('host-acp', [pluginAgentRow(agent, { driver: 'acp' })])
    const options = await mountOptions({
      client: optionsClient('full-access').client,
      agent,
      agentHostId: 'host-silent',
      fence: 1,
      optionStamp: ''
    })
    expect(options.offered()).toEqual(['full-access'])
    await options.unmount()
  })
})

// STA-10671: a 1.4.224 host ignores per-chat modes and runs its own Agent Permissions.
describe('the permission pill against a host predating per-chat modes', () => {
  it("says the chat runs the host's Agent Permissions, and offers nothing to pick", async () => {
    const options = await mountOptions({
      client: optionsClient(undefined).client,
      fence: 1,
      optionStamp: 'gpt-live|',
      hostAdvertisesPermissionModes: false
    })
    expect(options.permission()).toBe('host')
    expect(options.offered()).toEqual(['host'])
    await options.unmount()
  })

  // 1.4.225–1.4.226 apply modes without advertising the capability: their stated mode wins.
  it('shows the mode a host states even when it does not advertise per-chat modes', async () => {
    const options = await mountOptions({
      client: optionsClient('ask').client,
      fence: 1,
      optionStamp: 'gpt-live|ask',
      hostAdvertisesPermissionModes: false
    })
    expect(options.permission()).toBe('ask')
    await options.unmount()
  })

  it('shows no host pill before the host capability probe answers', async () => {
    const options = await mountOptions({
      client: optionsClient(undefined).client,
      fence: 1,
      optionStamp: 'gpt-live|',
      hostAdvertisesPermissionModes: null
    })
    expect(options.permission()).toBeNull()
    await options.unmount()
  })
})

describe('the permission mode on the phone', () => {
  it('re-reads once when the host status moves, so a desktop pick shows here', async () => {
    const rpc = optionsClient('ask', 'full-access')
    const options = await mountOptions({
      client: rpc.client,
      fence: 1,
      optionStamp: 'gpt-live|ask'
    })
    expect(options.permission()).toBe('ask')
    expect(rpc.reads()).toBe(1)

    await options.rerender({ optionStamp: 'gpt-live|full-access' })
    expect(options.permission()).toBe('full-access')
    expect(rpc.reads()).toBe(2)
    await options.unmount()
  })

  it('keeps the mode across a fence of the same chat', async () => {
    const rpc = optionsClient('auto')
    const options = await mountOptions({ client: rpc.client, fence: 1, optionStamp: '' })
    expect(options.permission()).toBe('auto')
    await options.rerender({ fence: 2 })
    expect(options.permission()).toBe('auto')
    await options.unmount()
  })

  it('shows a pick at once while its write waits behind a start, and stays pickable', async () => {
    vi.mocked(mutate).mockClear()
    vi.mocked(mutate).mockImplementation(() => new Promise(() => {}))
    const rpc = optionsClient('ask')
    const options = await mountOptions({ client: rpc.client, fence: 1, optionStamp: '' })
    await options.pick('full-access')
    expect(options.permission()).toBe('full-access')
    await options.pick('auto')
    expect(options.permission()).toBe('auto')
    expect(vi.mocked(mutate)).toHaveBeenCalledTimes(2)
    await options.unmount()
  })

  it('shows no pill for a host that states no mode', async () => {
    const rpc = optionsClient(undefined)
    const options = await mountOptions({ client: rpc.client, fence: 1, optionStamp: '' })
    expect(rpc.reads()).toBe(1)
    expect(options.permission()).toBeNull()
    await options.unmount()
  })
})

/** A host whose account listing lands only after the chat's first options read. */
function listingLandsLaterClient() {
  let landed = false
  let land: () => void = () => {}
  const lands = new Promise<void>((resolve) => (land = resolve))
  const rows = [
    { id: 'opus[1m]', label: 'Opus', isDefault: true, efforts: [], supportsAutoMode: true },
    { id: 'haiku', label: 'Haiku', isDefault: false, efforts: [] }
  ]
  const answer = async (method: string, waitForListing: boolean) => {
    if (method === 'agentSession.modelCatalog') {
      if (!waitForListing) {
        return { origin: 'unknown', listingInProgress: true }
      }
      await lands
      return { origin: 'probe', fetchedAt: 1, models: rows }
    }
    // At rest, a read before the listing lands answers from the agent's built-in list.
    return landed
      ? { models: rows, current: { model: 'opus[1m]', permissionMode: 'ask' } }
      : {
          models: [{ id: 'sonnet', label: 'Sonnet', isDefault: true, efforts: [] }],
          current: { permissionMode: 'ask' }
        }
  }
  const client: RpcClient = {
    ...optionsClient().client,
    sendRequest: async (method: string, params?: unknown) => ({
      id: 'rpc-1',
      ok: true as const,
      result: await answer(
        method,
        typeof params === 'object' && params !== null && 'waitForListing' in params
      ),
      _meta: { runtimeId: 'runtime-1' }
    })
  }
  return {
    client,
    land: () => {
      landed = true
      land()
    }
  }
}

describe('Approve for me on a phone chat opened before its account was listed', () => {
  it('is offered once the listing lands', async () => {
    const host = listingLandsLaterClient()
    const options = await mountOptions({
      client: host.client,
      fence: 1,
      optionStamp: '',
      agent: 'claude'
    })
    expect(options.offered()).toEqual(['ask', 'accept-edits', 'full-access'])
    host.land()
    await options.rerender({})
    expect(options.offered()).toContain('auto')
    await options.unmount()
  })
})
