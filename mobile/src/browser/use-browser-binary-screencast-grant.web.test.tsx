import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real screen hooks import the Expo runtime, which this test does not have.
vi.mock('../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import { mountTree } from '../test-support/mounted-react'
import { MobileWebBundleRouteSchema } from '../../../src/shared/mobile-web-bundle/manifest-contract'
import { RpcClientProvider } from '../transport/client-context.web'
import { createFakeBridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { useBrowserBinaryScreencastGrant } from './use-browser-binary-screencast-grant.web'
import { useBrowserBinaryScreencastGrant as useBrowserBinaryScreencastGrantNatively } from './use-browser-binary-screencast-grant'

// Restated here so a rename has to change both sides of the seam.
const GRANT = 'screencastBinary'

const held: { granted: boolean | null } = { granted: null }

function Screen(): null {
  held.granted = useBrowserBinaryScreencastGrant()
  return null
}

async function mount(routeGrants: string[]): Promise<boolean> {
  const pair = createFakeBridgePortPair({ routeGrants })
  await pair.flush()
  mountTree(
    <RpcClientProvider client={pair.client}>
      <Screen />
    </RpcClientProvider>
  )
  if (held.granted === null) {
    throw new Error('nothing mounted')
  }
  return held.granted
}

beforeEach(() => {
  held.granted = null
})

describe('the binary screencast grant on the web', () => {
  it.each([
    ['granted when the shell named it for this route', ['navigate', GRANT], true],
    ['refused by a shell that has the encoder but did not grant this route', ['navigate'], false],
    ['refused by a shell too old to have heard of it at all', [], false]
  ])('is %s', async (_name, routeGrants, granted) => {
    expect(await mount(routeGrants)).toBe(granted)
  })

  it('is unconditional on native, where the socket carries the frame itself', () => {
    expect(useBrowserBinaryScreencastGrantNatively()).toBe(true)
  })

  // A route naming a grant the manifest refuses never reaches a shell at all.
  it('is a name the bundle manifest will carry', () => {
    const route = (grant: string) => ({ pathname: '/h/[hostId]/session/[id]', grants: [grant] })

    expect(MobileWebBundleRouteSchema.safeParse(route(GRANT)).success).toBe(true)
    expect(MobileWebBundleRouteSchema.safeParse(route('browser.screencast.binary')).success).toBe(
      false
    )
  })
})
