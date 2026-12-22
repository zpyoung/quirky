import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The provider module re-exports the screen hooks, and reaching the real ones imports the Expo
// runtime this test does not have. Nothing below calls one.
vi.mock('../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import { MobileWebBundleRouteSchema } from '../../../src/shared/mobile-web-bundle/manifest-contract'
import { BRIDGE_EXTERNAL_NAVIGATION_GRANT } from '../mobile-web-shell/cancelled-navigation-target'
import { RpcClientProvider } from '../transport/client-context.web'
import {
  createFakeBridgePortPair,
  type BridgePortPair
} from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { useHtmlPreviewLinkGrant } from './use-html-preview-link-grant.web'
import { useHtmlPreviewLinkGrant as useHtmlPreviewLinkGrantNatively } from './use-html-preview-link-grant'

const held: { granted: boolean | null } = { granted: null }

function Screen(): null {
  held.granted = useHtmlPreviewLinkGrant()
  return null
}

async function mount(pair: BridgePortPair): Promise<boolean> {
  await pair.flush()
  act(() => {
    create(
      <RpcClientProvider client={pair.client}>
        <Screen />
      </RpcClientProvider>
    )
  })
  if (held.granted === null) {
    throw new Error('nothing mounted')
  }
  return held.granted
}

beforeEach(() => {
  held.granted = null
})

describe('whether a link in the HTML preview opens, on the web', () => {
  it.each([
    [
      'is granted when the shell named it for this route',
      ['navigate', BRIDGE_EXTERNAL_NAVIGATION_GRANT],
      true
    ],
    [
      'is refused by a shell that cancels the navigation but did not grant this route',
      ['navigate'],
      false
    ],
    // Older shells drop the cancelled navigation in silence.
    ['is refused by a shell too old to have heard of it at all', [], false]
  ])('%s', async (_name, routeGrants, granted) => {
    expect(await mount(createFakeBridgePortPair({ routeGrants }))).toBe(granted)
  })

  it('is unconditional on native, where the preview is its own WebView', () => {
    expect(useHtmlPreviewLinkGrantNatively()).toBe(true)
  })

  // A grant the manifest refuses never reaches a shell, and no screen could say why.
  it('is a name the bundle manifest will carry, on either lane', () => {
    const route = (grants: string[], optionalGrants?: string[]) => ({
      pathname: '/h/[hostId]/session/[worktreeId]',
      grants,
      ...(optionalGrants === undefined ? {} : { optionalGrants })
    })

    expect(
      MobileWebBundleRouteSchema.safeParse(route([], [BRIDGE_EXTERNAL_NAVIGATION_GRANT])).success
    ).toBe(true)
    expect(
      MobileWebBundleRouteSchema.safeParse(route([BRIDGE_EXTERNAL_NAVIGATION_GRANT])).success
    ).toBe(true)
    // The grant grammar refuses a dotted, verb-like spelling.
    expect(
      MobileWebBundleRouteSchema.safeParse(route([], ['native.externalNavigation'])).success
    ).toBe(false)
  })
})
