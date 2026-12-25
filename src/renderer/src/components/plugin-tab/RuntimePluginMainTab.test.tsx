// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import {
  clickElement,
  findButton,
  renderNode,
  unmountRendered
} from '../settings/plugin-approval-test-dom'
import { RuntimePluginMainTab } from './RuntimePluginMainTab'

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({ subscribeRuntimeRpc: vi.fn() }))
vi.mock('../right-sidebar/PluginPanel', () => ({
  PluginPanelSurface: () => <div>plugin frame</div>
}))

afterEach(() => {
  unmountRendered()
  vi.resetAllMocks()
})

it('asks an older host for no panel until that host is updated', async () => {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(false)
  const tabKey = 'plugin:quirky.code-intelligence/explorer'
  const container = await renderNode(
    <RuntimePluginMainTab
      tabKey={`runtime-plugin:${tabKey}`}
      tabId="tab-1"
      hostId="runtime:studio"
    />
  )
  await vi.waitFor(() =>
    expect(container.textContent).toContain('Update Quirky on this host to see its plugin panels.')
  )
  expect(callRuntimeRpc).not.toHaveBeenCalled()
  expect(subscribeRuntimeRpc).not.toHaveBeenCalled()

  vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(true)
  await clickElement(findButton('Reload'))
  await vi.waitFor(() => expect(subscribeRuntimeRpc).toHaveBeenCalledOnce())
  expect(container.textContent).not.toContain('Update Quirky on this host')
})
