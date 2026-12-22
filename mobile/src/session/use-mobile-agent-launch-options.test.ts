import { act } from 'react'
import { describe, expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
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

const client = (answer: () => unknown = () => HOST_LIST) =>
  rpcTestClient(async () => rpcOk(await answer()))

function choices(descriptor: SessionOptionDescriptor | undefined): string[] {
  return descriptor?.kind.type === 'select'
    ? descriptor.kind.choices.map((choice) => choice.value)
    : []
}

type Props = { rpc: RpcClient; engine: string | null; startModel?: string }
const mount = (initial: Props) =>
  mountHookAsync(
    ({ rpc, engine, startModel }: Props) =>
      useMobileAgentLaunchOptions({
        client: rpc,
        worktreeId: 'wt-1',
        engine,
        ...(startModel ? { startModel } : {})
      }),
    initial
  )

describe('the options a chat starts on before it exists', () => {
  it("lists the engine's models from the host catalog for this workspace", async () => {
    const rpc = client()
    const hook = await mount({ rpc, engine: 'claude' })

    expect(rpc.sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      'agentSession.modelCatalog',
      { agent: 'claude', worktree: 'id:wt-1' }
    ])
    expect(choices(hook.current.descriptors.model)).toEqual(['m-a', 'm-b'])
    expect(hook.current.picks).toEqual({})
  })

  it('offers the efforts of the model picked, and drops one the next model lacks', async () => {
    const hook = await mount({ rpc: client(), engine: 'claude' })

    await act(async () => hook.current.pick('model', 'm-a'))
    expect(choices(hook.current.descriptors.effort)).toEqual(['low', 'high'])
    await act(async () => hook.current.pick('effort', 'high'))
    expect(hook.current.picks).toEqual({ model: 'm-a', effort: 'high' })

    await act(async () => hook.current.pick('model', 'm-b'))
    expect(hook.current.picks).toEqual({ model: 'm-b' })
    expect(hook.current.descriptors.effort).toBeUndefined()
  })

  it('starts on the model the owner chose for new chats', async () => {
    const hook = await mount({ rpc: client(), engine: 'claude', startModel: 'm-b' })

    expect(hook.current.picks).toEqual({ model: 'm-b' })
  })

  it('forgets the picks of the previous engine when the engine changes', async () => {
    const hook = await mount({ rpc: client(), engine: 'claude' })
    await act(async () => hook.current.pick('model', 'm-a'))

    await hook.rerenderAsync({ rpc: client(), engine: 'codex' })

    expect(hook.current.picks).toEqual({})
  })

  it('keeps the built-in models usable when the host cannot list them', async () => {
    const rpc = client(() => {
      throw new Error('method_not_found')
    })
    const hook = await mount({ rpc, engine: 'claude' })

    expect(choices(hook.current.descriptors.model).length).toBeGreaterThan(0)
  })
})
