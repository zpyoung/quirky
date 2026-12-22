import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcOk as reply } from '../test-support/rpc-test-client'
import { useMobileOmpModelDiscovery } from './use-mobile-omp-model-discovery'
import {
  useMobileNativeChatSessionOptions,
  clearMobileSessionOptionRecordsForTests
} from './use-mobile-native-chat-session-options'

import type { RpcResponse } from '../transport/types'

type Args = Parameters<typeof useMobileOmpModelDiscovery>[0]
type Options = ReturnType<typeof useMobileNativeChatSessionOptions>
type Props = { args: Args; switchCapability: string | undefined }
let hook: MountedHook<Props, Options>
const reportedModel = 'custom/current'
function useOmpPicker({ args, switchCapability }: Props): Options {
  const discoveredModels = useMobileOmpModelDiscovery(args)
  return useMobileNativeChatSessionOptions({
    agent: 'omp',
    scopeKey: `${args.hostId}:${args.worktreeId}`,
    reportedModel,
    discoveredModels,
    modelSwitchCommand: switchCapability,
    dispatchCommand: async () => 'accepted'
  })
}
async function mount(client: Args['client']): Promise<Props> {
  const props: Props = {
    args: { client, enabled: true, hostId: 'host-a', worktreeId: 'folder:one' },
    switchCapability: 'quirky-model'
  }
  hook = await mountHookAsync<Props, Options>(useOmpPicker, props)
  return props
}
function modelChoices(): unknown {
  return hook.current.snapshot.find((row) => row.id === 'model')?.kind
}
beforeEach(() => clearMobileSessionOptionRecordsForTests())
const listed = {
  success: true,
  catalogOrigin: 'probe',
  models: [{ id: 'provider/new', label: 'New model' }]
}

describe('mobile OMP model discovery and picker choices', () => {
  it('queries the execution workspace and retains the current model beside configured choices', async () => {
    const sendRequest = vi.fn(async () => reply(listed))
    await mount({ sendRequest })
    expect(sendRequest).toHaveBeenCalledWith(
      'git.discoverCommitMessageModels',
      {
        worktree: 'id:folder:one',
        agentId: 'omp'
      },
      undefined
    )
    expect(modelChoices()).toMatchObject({
      currentValue: reportedModel,
      choices: expect.arrayContaining([
        expect.objectContaining({ value: 'provider/new', label: 'New model' }),
        expect.objectContaining({ value: reportedModel })
      ])
    })
  })
  it('makes discovered choices selectable only after the live extension advertises support', async () => {
    const props = await mount({ sendRequest: vi.fn(async () => reply(listed)) })
    expect(hook.current.snapshot[0]?.settable).toBe(true)
    await act(async () => {
      expect(await hook.current.setOption('model', 'provider/new')).toBe(true)
    })
    await hook.rerenderAsync({ ...props, switchCapability: undefined })
    expect(hook.current.snapshot[0]?.settable).toBe(false)
    await act(async () => {
      expect(await hook.current.setOption('model', reportedModel)).toBe(false)
    })
  })
  it.each([
    new Error('Unknown method'),
    { success: false, error: 'SSH unavailable' },
    { ...listed, catalogOrigin: 'spec' },
    { success: true, models: listed.models }
  ])('keeps the hook model on failure or an older host response', async (value) => {
    const sendRequest = vi.fn(async () => {
      if (value instanceof Error) {
        throw value
      }
      return reply(value)
    })
    await mount({ sendRequest })
    expect(modelChoices()).toMatchObject({
      currentValue: reportedModel,
      choices: [expect.objectContaining({ value: reportedModel })]
    })
  })
  it('does not expose a previous host response after changing hosts', async () => {
    const stale = deferredPromise<RpcResponse>()
    const props = await mount({ sendRequest: vi.fn(() => stale.promise) })
    const otherHost = reply({ ...listed, models: [{ id: 'other/host', label: 'Other' }] })
    await hook.rerenderAsync({
      ...props,
      args: {
        ...props.args,
        hostId: 'host-b',
        client: { sendRequest: vi.fn(async () => otherHost) }
      }
    })
    await act(async () => stale.resolve(reply(listed)))
    expect(modelChoices()).toMatchObject({
      choices: expect.arrayContaining([expect.objectContaining({ value: 'other/host' })])
    })
    expect(JSON.stringify(modelChoices())).not.toContain('provider/new')
  })
})
