import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import type { RpcClient } from '../transport/rpc-client'
import { useMobileAgentLaunchOptions } from './use-mobile-agent-launch-options'

const HOST_LIST: AgentSessionModelCatalogResult = {
  origin: 'probe',
  models: [
    {
      id: 'm-a',
      label: 'Model A',
      isDefault: true,
      defaultEffort: 'low',
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    },
    { id: 'm-b', label: 'Model B', isDefault: false, efforts: [] }
  ],
  fetchedAt: 1_000
}

function client(answer: () => Promise<unknown>) {
  const sendRequest = vi.fn(async (_method: string, _params?: unknown, _options?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await answer(),
    _meta: { runtimeId: 'r' }
  }))
  const rpc: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { rpc, sendRequest }
}

function choices(descriptor: SessionOptionDescriptor | undefined): string[] {
  return descriptor?.kind.type === 'select'
    ? descriptor.kind.choices.map((choice) => choice.value)
    : []
}

type Props = { rpc: RpcClient; engine: string | null; startModel?: string }
type Hook = ReturnType<typeof useMobileAgentLaunchOptions>

async function mount(initial: Props) {
  const latest: { current: Hook | null } = { current: null }
  function Probe(props: Props): null {
    latest.current = useMobileAgentLaunchOptions({
      client: props.rpc,
      worktreeId: 'wt-1',
      engine: props.engine,
      ...(props.startModel ? { startModel: props.startModel } : {})
    })
    return null
  }
  let renderer: ReactTestRenderer | null = null
  await act(async () => {
    renderer = create(createElement(Probe, initial))
  })
  return {
    hook: () => latest.current!,
    update: (next: Props) =>
      act(async () => {
        renderer?.update(createElement(Probe, next))
      }),
    unmount: () => act(async () => renderer?.unmount())
  }
}

describe('the options a chat starts on before it exists', () => {
  let harness: Awaited<ReturnType<typeof mount>> | null = null
  afterEach(async () => {
    await harness?.unmount()
    harness = null
  })

  it("lists the engine's models from the host catalog for this workspace", async () => {
    const { rpc, sendRequest } = client(async () => HOST_LIST)
    harness = await mount({ rpc, engine: 'claude' })

    expect(sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      'agentSession.modelCatalog',
      { agent: 'claude', worktree: 'id:wt-1' }
    ])
    expect(choices(harness.hook().descriptors.model)).toEqual(['m-a', 'm-b'])
    expect(harness.hook().picks).toEqual({})
  })

  it('offers the efforts of the model picked, and drops one the next model lacks', async () => {
    harness = await mount({ rpc: client(async () => HOST_LIST).rpc, engine: 'claude' })

    await act(async () => harness!.hook().pick('model', 'm-a'))
    expect(choices(harness.hook().descriptors.effort)).toEqual(['low', 'high'])
    await act(async () => harness!.hook().pick('effort', 'high'))
    expect(harness.hook().picks).toEqual({ model: 'm-a', effort: 'high' })

    await act(async () => harness!.hook().pick('model', 'm-b'))
    expect(harness.hook().picks).toEqual({ model: 'm-b' })
    expect(harness.hook().descriptors.effort).toBeUndefined()
  })

  it('starts on the model the owner chose for new chats', async () => {
    harness = await mount({
      rpc: client(async () => HOST_LIST).rpc,
      engine: 'claude',
      startModel: 'm-b'
    })

    expect(harness.hook().picks).toEqual({ model: 'm-b' })
  })

  it('forgets the picks of the previous engine when the engine changes', async () => {
    harness = await mount({ rpc: client(async () => HOST_LIST).rpc, engine: 'claude' })
    await act(async () => harness!.hook().pick('model', 'm-a'))

    await harness.update({ rpc: client(async () => HOST_LIST).rpc, engine: 'codex' })

    expect(harness.hook().picks).toEqual({})
  })

  it('keeps the built-in models usable when the host cannot list them', async () => {
    const { rpc } = client(async () => {
      throw new Error('method_not_found')
    })
    harness = await mount({ rpc, engine: 'claude' })

    expect(choices(harness.hook().descriptors.model).length).toBeGreaterThan(0)
  })
})
