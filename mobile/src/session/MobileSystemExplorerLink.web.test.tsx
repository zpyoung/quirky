import { act } from 'react'
import { expect, it, vi } from 'vitest'
import {
  createFakeBridgePortPair,
  type BridgePortPair
} from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { mountTree } from '../test-support/mounted-react'
import { RpcClientProvider } from '../transport/client-context.web'
import { MobileSystemExplorerLink } from './MobileSystemExplorerLink.web'
import { press, pressableWithText, textIn } from './mobile-native-chat-message-row.test-fixture'

vi.mock('../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

const LABEL = 'Show in System Explorer'
const place = { projectKey: 'project:app', resourceId: `context:${'a'.repeat(32)}` }

async function draw(options: Parameters<typeof createFakeBridgePortPair>[0]) {
  const pair: BridgePortPair = createFakeBridgePortPair(options)
  await pair.flush()
  const { root } = mountTree(
    <RpcClientProvider client={pair.client}>
      <MobileSystemExplorerLink hostId="mac" place={place} />
    </RpcClientProvider>
  )
  return {
    words: () => textIn(root),
    press: async () => {
      press(pressableWithText(root, LABEL))
      await act(async () => {
        await pair.flush()
      })
    }
  }
}

it('asks the app for the panel, and says when it could not open', async () => {
  const serveNativeVerb = vi
    .fn<() => Promise<unknown>>()
    .mockRejectedValueOnce(new Error('no sheet'))
    .mockResolvedValue({ opened: true })
  const page = await draw({ serveNativeVerb })
  await page.press()
  expect(serveNativeVerb).toHaveBeenLastCalledWith('native.host.tool', {
    tool: 'plugins',
    panel: {
      pluginKey: 'quirky.code-intelligence',
      panelId: 'explorer',
      slotId: 'explorer-workspace',
      ...place
    }
  })
  expect(page.words()).toEqual([LABEL, 'Could not open the host tool in the Quirky app.'])
  await page.press()
  expect(page.words()).toEqual([LABEL])
})

it('offers nothing in an app that can’t open a panel over the page', async () => {
  const page = await draw({ routeGrants: ['navigate', 'storage'] })
  expect(page.words()).toEqual([])
})
