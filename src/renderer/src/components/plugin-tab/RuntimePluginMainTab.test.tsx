// @vitest-environment happy-dom

import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderNode, unmountRendered } from '../settings/plugin-approval-test-dom'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
const stream = vi.hoisted((): { emit: (frame: unknown) => void } => ({ emit: () => {} }))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc,
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    handlers: { onEvent: (frame: unknown) => void }
  ) => {
    stream.emit = handlers.onEvent
    return { unsubscribe: () => {} }
  }
}))

import { RuntimePluginMainTab } from './RuntimePluginMainTab'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const FIRST = 'a'.repeat(43)
const AFTER_RECONNECT = 'b'.repeat(43)
let sessionToken = FIRST

beforeEach(() => {
  sessionToken = FIRST
  callRuntimeRpc.mockReset().mockImplementation(async (_target: unknown, method: string) => {
    if (method === 'plugins.list') {
      return [
        {
          pluginKey: 'lab.flows',
          name: 'Flows',
          status: 'running',
          panels: [
            { id: 'main', title: 'Flows', tabKey: 'plugin:lab.flows/main', location: 'main' }
          ]
        }
      ]
    }
    if (method === 'plugins.readPanelEntry') {
      return { html: '<h1>Runs</h1>', sessionToken, generation: 'one' }
    }
    return { outcome: { ok: true, value: null } }
  })
})
afterEach(unmountRendered)

it('keeps the open panel and gives it a working session after its host reconnects', async () => {
  await renderNode(
    <RuntimePluginMainTab
      tabKey="runtime-plugin:plugin:lab.flows/main"
      tabId="tab-1"
      hostId="runtime:laptop"
    />
  )
  await act(async () => stream.emit({ type: 'ready' }))
  const frame = await vi.waitFor(() => {
    const found = document.querySelector('iframe')
    expect(found).not.toBeNull()
    return found!
  })
  const reads = () =>
    callRuntimeRpc.mock.calls.filter(([, method]) => method === 'plugins.readPanelEntry')
  expect(reads()).toHaveLength(1)

  // The host drops a panel's session with the connection that opened it.
  sessionToken = AFTER_RECONNECT
  await act(async () => stream.emit({ type: 'ready' }))
  await act(async () => {
    const pressed = new MessageEvent('message', {
      data: {
        type: 'quirky-panel-action',
        requestId: 'one',
        action: 'commands.invoke',
        params: { id: 'panel.read' }
      }
    })
    Object.defineProperty(pressed, 'source', { value: frame.contentWindow })
    window.dispatchEvent(pressed)
  })

  expect(document.querySelector('iframe')).toBe(frame)
  expect(callRuntimeRpc).toHaveBeenLastCalledWith(
    expect.anything(),
    'plugins.panelAction',
    expect.objectContaining({ sessionToken: AFTER_RECONNECT }),
    expect.anything()
  )
})
