import { describe, expect, it } from 'vitest'
import { initOf, notify } from './bridge-host-exchange.test-fixture'
import { clientFrame, createFakeRpcClient } from './bridge-host-test-fakes'
import {
  harness,
  HOST,
  PAGE_ROUTE_GRANTS,
  PAGE_ROUTES,
  ROUTE,
  type Harness
} from './bridge-host-test-harness'
import {
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_ROUTE_PATHNAME_CHARS,
  BRIDGE_MAX_SUBSCRIPTIONS
} from './bridge/bridge-caps'
import {
  BRIDGE_FAULT_GRANT,
  BRIDGE_LONG_EXTERNAL_LINK_GRANT,
  BRIDGE_RPC_ENVELOPE_GRANT
} from './bridge/bridge-envelope'
import { routeViewOf } from './page-route-policy'

const PROTOCOL_GRANTS = [
  BRIDGE_FAULT_GRANT,
  BRIDGE_RPC_ENVELOPE_GRANT,
  BRIDGE_LONG_EXTERNAL_LINK_GRANT
]
const PINS = 'quirky:pins:host-a'

function ready(bridge: Harness): void {
  bridge.host.receive(clientFrame({ type: 'ready' }))
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve()
  }
}

describe('init and state', () => {
  it('answers ready with the getters, the caps it enforces, and the grants it honours', () => {
    const client = createFakeRpcClient({
      getState: () => 'reconnecting',
      getReconnectAttempt: () => 3,
      getLastConnectedAt: () => 1_700_000_000_000,
      getLastInboundAt: () => 1_700_000_000_500,
      getGeneration: () => 7
    })
    const bridge = harness({ client, ready: true })
    expect(bridge.last()).toEqual({
      v: 1,
      type: 'init',
      sessionId: 'session-a',
      buildId: 'build-a',
      connection: {
        state: 'reconnecting',
        reconnectAttempt: 3,
        lastConnectedAt: 1_700_000_000_000,
        lastInboundAt: 1_700_000_000_500,
        generation: 7
      },
      grants: {
        rpc: {
          maxPendingRequests: BRIDGE_MAX_PENDING_REQUESTS,
          maxSubscriptions: BRIDGE_MAX_SUBSCRIPTIONS
        },
        native: [
          ...PROTOCOL_GRANTS,
          'navigate',
          'storage',
          'externalLink',
          'screencastBinary',
          'haptics',
          'externalNavigation',
          'native.clipboard.write',
          'native.clipboard.read',
          'native.link.open',
          'native.media.pick',
          'native.media.read',
          'native.media.release',
          'native.media.name',
          'native.audio.start',
          'native.audio.read',
          'native.audio.stop',
          'native.speech.act',
          'native.storage.read',
          'native.store.row',
          'native.pdf.view',
          'native.file.handoff',
          'native.host.tool'
        ]
      },
      route: ROUTE,
      pageRoutes: PAGE_ROUTES,
      pageRouteGrants: PAGE_ROUTE_GRANTS,
      host: HOST,
      storage: {}
    })
  })

  it('carries what every page route declared, not only which patterns exist', () => {
    const init = initOf(harness({ ready: true }))
    expect((init.pageRouteGrants ?? []).map((entry) => entry.pathname)).toEqual([...PAGE_ROUTES])
    expect(init.pageRouteGrants).toEqual(PAGE_ROUTE_GRANTS)
  })

  // the pairs schema is strict, so a later desktop's manifest field must be stripped before it
  it('answers init for a route entry carrying a manifest field this build does not read', () => {
    const declared = [
      {
        pathname: '/h/[hostId]',
        grants: ['navigate', 'storage', 'haptics'],
        renderer: 'someLaterDesktopsField'
      }
    ]
    const bridge = harness({
      pageRouteGrants: routeViewOf(declared, ROUTE.pathname).pageRouteGrants,
      ready: true
    })
    expect(bridge.routeRefusals).toEqual([])
    expect(initOf(bridge).pageRouteGrants).toEqual([
      { pathname: '/h/[hostId]', grants: ['navigate', 'storage', 'haptics'] }
    ])
  })

  it("grants a session exactly what it publishes as that pattern's pair", () => {
    const declared = [
      {
        pathname: '/h/[hostId]',
        grants: ['navigate', 'storage', 'haptics'],
        optionalGrants: ['screencastBinary']
      }
    ]
    const view = routeViewOf(declared, ROUTE.pathname)
    const bridge = harness({
      routeGrants: view.routeGrants,
      pageRouteGrants: view.pageRouteGrants,
      ready: true
    })
    const init = initOf(bridge)
    expect(init.grants.native).toEqual([...PROTOCOL_GRANTS, ...view.routeGrants])
    const pair = (init.pageRouteGrants ?? []).find((entry) => entry.pathname === '/h/[hostId]')
    expect(pair?.grants).toEqual(view.routeGrants)
    expect(init.grants.native).toContain('screencastBinary')
  })

  it('refuses a grant name the manifest grammar refuses, naming the field it came from', () => {
    const bridge = harness({
      pageRouteGrants: [{ pathname: '/h/[hostId]', grants: ['native.clipboard'] }],
      ready: true
    })
    expect(bridge.posted.length).toBe(0)
    expect(bridge.routeRefusals).toHaveLength(1)
    const [reason] = bridge.routeRefusals
    expect(reason.startsWith('pageRouteGrants: ')).toBe(true)
    expect(reason.slice('pageRouteGrants: '.length)).not.toBe('')
    expect(bridge.diagnostics).toEqual([{ kind: 'route-refused', issue: reason }])
  })

  // control for the case above: the same channel, failing for the other reason
  it('blames the route, not the pairs, when the route is the malformed one', () => {
    const bridge = harness({ route: { pathname: '/h/a?b' }, ready: true })
    expect(bridge.routeRefusals).toHaveLength(1)
    const [reason] = bridge.routeRefusals
    expect(reason.startsWith('pageRouteGrants: ')).toBe(false)
    expect(reason).not.toBe('')
  })

  it('names the screen the page is standing in for, which its own `/` cannot tell it', () => {
    const route = { pathname: '/h/host-a/session/wt-1', params: { name: 'a branch' } }
    expect(initOf(harness({ route, ready: true })).route).toEqual(route)
  })

  it('refuses to open a session at all for a route the protocol does not allow', () => {
    for (const pathname of [
      '/h/a?b',
      '/h/a#b',
      '/h/a b',
      '/h/..',
      '/../../etc',
      '/h/a\\b',
      '//evil',
      `/h/${'a'.repeat(BRIDGE_MAX_ROUTE_PATHNAME_CHARS)}`
    ]) {
      const bridge = harness({ route: { pathname }, ready: true })
      expect(bridge.posted, pathname).toEqual([])
      expect(bridge.routeRefusals, pathname).toHaveLength(1)
      expect(
        bridge.diagnostics.map((diagnostic) => diagnostic.kind),
        pathname
      ).toEqual(['route-refused'])
    }
  })

  it('answers a ready for a refused route with nothing at all', async () => {
    const bridge = harness({ route: { pathname: '/h/a b' }, ready: true })
    await Promise.resolve()
    expect(bridge.posted).toEqual([])
    expect(bridge.pageReadyCount()).toBe(1)
  })

  it('reports a frame the view would not take, and waits for the next ask (ruling 34)', async () => {
    const bridge = harness({
      route: { pathname: '/h/host-a' },
      post: () => Promise.reject(new Error('the view is gone')),
      ready: true
    })
    await settle()
    expect(bridge.diagnostics.map((diagnostic) => diagnostic.kind)).toContain('post-failed')
    expect(bridge.posted).toHaveLength(1)
    ready(bridge)
    expect(bridge.posted).toHaveLength(2)
  })

  it('answers the next document with the route a tap wrote while the view was gone', async () => {
    const view = { gone: true }
    const bridge = harness({
      route: { pathname: '/h/host-a/session/wt-1' },
      post: () => (view.gone ? Promise.reject(new Error('the view is gone')) : Promise.resolve()),
      ready: true
    })
    const tapped = { pathname: '/h/host-a/session/wt-1', params: { paneKey: 'pane-1' } }
    bridge.host.publishRoute(tapped)
    await settle()
    expect(bridge.posted).toHaveLength(2)
    view.gone = false
    ready(bridge)
    expect(initOf(bridge).route).toEqual(tapped)
  })

  it('opens a session for the routes a screen actually produces', () => {
    for (const pathname of ['/h/host-a', '/h/host-a/tasks', '/h/a%20b', '/']) {
      const bridge = harness({ route: { pathname }, ready: true })
      expect(bridge.last().type, pathname).toBe('init')
      expect(bridge.routeRefusals, pathname).toEqual([])
    }
  })

  it('opens the screen a page asks for, without routing it to the client', () => {
    const bridge = harness({ ready: true })
    notify(bridge, 'navigate', { href: '/h/host-a/session/wt-1?name=a+b' })
    expect(bridge.navigations).toEqual(['/h/host-a/session/wt-1?name=a+b'])
    expect(bridge.client.requests).toEqual([])
    expect(bridge.frames().filter((frame) => frame.type === 'error')).toEqual([])
  })

  it('refuses a navigate frame that is not a path this app could open', () => {
    const bridge = harness({ ready: true })
    const refused = [
      '//evil.example/h',
      'h/host-a',
      'https://evil.example',
      '/h#top',
      '/h/../../etc/x',
      '/h/host-a/./tasks',
      '/h/a\\b'
    ]
    for (const href of refused) {
      notify(bridge, 'navigate', { href })
    }
    expect(bridge.navigations).toEqual([])
    expect(bridge.diagnostics).toEqual(
      refused.map(() => ({ kind: 'refused', refusal: 'unrecognised-message' }))
    )
  })

  it('opens a target whose segments merely contain dots, which the refusals above must not', () => {
    const bridge = harness({ ready: true })
    notify(bridge, 'navigate', { href: '/h/host-a/a..b?q=.' })
    expect(bridge.navigations).toEqual(['/h/host-a/a..b?q=.'])
  })

  it('serves no navigate to a page that has said goodbye', () => {
    const bridge = harness({ ready: true })
    bridge.host.receive(clientFrame({ type: 'close' }))
    notify(bridge, 'navigate', { href: '/h/host-a/tasks' })
    expect(bridge.navigations).toEqual([])
  })

  it('writes an allowlisted key into the app store, without routing it to the client', () => {
    const bridge = harness({ ready: true })
    notify(bridge, 'storage', { key: PINS, value: '["wt-1"]' })
    notify(bridge, 'storage', { key: PINS, value: null })
    expect(bridge.storageWrites).toEqual([
      { key: PINS, value: '["wt-1"]' },
      { key: PINS, value: null }
    ])
    expect(bridge.client.requests).toEqual([])
  })

  it('refuses a storage write for a key the page was never told about', () => {
    const bridge = harness({ ready: true })
    for (const key of ['quirky:pins:', 'quirky:hosts']) {
      notify(bridge, 'storage', { key, value: 'x' })
    }
    expect(bridge.storageWrites).toEqual([])
    expect(bridge.diagnostics).toEqual(
      Array.from({ length: 2 }, () => ({ kind: 'refused', refusal: 'unrecognised-message' }))
    )
  })

  it("refuses a write for another host's pinned list, which the envelope lets through", () => {
    const bridge = harness({ ready: true })
    notify(bridge, 'storage', { key: 'quirky:pins:other-host', value: '["x"]' })
    expect(bridge.storageWrites).toEqual([])
    expect(bridge.diagnostics).toEqual([{ kind: 'storage-refused', key: 'quirky:pins:other-host' }])
  })

  // an older desktop's page ignores `storageOversize`, so the shell has to refuse the clobber
  it('refuses a write for a key it could not hand the page, whatever the page believes', () => {
    const journal = 'quirky:mobileStructuredSendOperations:v1'
    const bridge = harness({
      readStorage: () => ({ storage: { [PINS]: '["one"]' }, storageOversize: [journal] }),
      ready: true
    })
    notify(bridge, 'storage', { key: journal, value: '{"v":1,"entries":[]}' })
    expect(bridge.storageWrites).toEqual([])
    expect(bridge.diagnostics).toEqual([{ kind: 'storage-refused', key: journal }])
    notify(bridge, 'storage', { key: PINS, value: '["two"]' })
    expect(bridge.storageWrites).toEqual([{ key: PINS, value: '["two"]' }])
  })

  it('reads the keys again for each init, rather than replaying what it started with', () => {
    let pins = '["one"]'
    const bridge = harness({
      readStorage: () => ({ storage: { [PINS]: pins }, storageOversize: [] }),
      ready: true
    })
    pins = '["one","two"]'
    ready(bridge)
    const inits = bridge.frames().filter((frame) => frame.type === 'init')
    expect(inits.map((frame) => (frame.type === 'init' ? frame.storage : null))).toEqual([
      { [PINS]: '["one"]' },
      { [PINS]: '["one","two"]' }
    ])
  })

  it('hands the page what the app holds for the keys it may read', () => {
    const init = initOf(harness({ storage: { [PINS]: '["wt-1"]' }, ready: true }))
    expect(init.storage).toEqual({ [PINS]: '["wt-1"]' })
    expect(init.host).toEqual(HOST)
  })

  it('reports a client without the optional getters as null rather than omitting the field', () => {
    expect(initOf(harness({ ready: true })).connection).toEqual({
      state: 'connected',
      reconnectAttempt: 0,
      lastConnectedAt: null,
      lastInboundAt: null,
      generation: null
    })
  })

  it('re-answers ready, which is how a page that missed a state frame recovers', () => {
    const bridge = harness({ ready: true })
    ready(bridge)
    expect(bridge.frames().filter((frame) => frame.type === 'init')).toHaveLength(2)
  })

  it('sends foreground exit only to the document that opted in', () => {
    const bridge = harness({ ready: true })
    bridge.host.sendAppInactive()
    expect(bridge.last().type).toBe('init')

    bridge.host.receive(clientFrame({ type: 'ready', appInactiveFrames: true }))
    bridge.host.sendAppInactive()
    expect(bridge.last().type).toBe('appInactive')

    ready(bridge)
    bridge.host.sendAppInactive()
    expect(bridge.last().type).toBe('init')
  })

  it('tells the shell the page spoke, on the first ask and on every re-ask', () => {
    const bridge = harness()
    expect(bridge.pageReadyCount()).toBe(0)
    ready(bridge)
    ready(bridge)
    expect(bridge.pageReadyCount()).toBe(2)
  })

  it('says nothing about a page that never asked, however much else it posts', () => {
    const bridge = harness()
    notify(bridge, 'foreground')
    expect(bridge.pageReadyCount()).toBe(0)
  })

  it('pushes the event state, not the getter a listener can outrun', () => {
    const bridge = harness()
    bridge.client.pushState('disconnected')
    const pushed = bridge.last()
    expect(pushed.type === 'state' && pushed.connection.state).toBe('disconnected')
  })

  it('drops the state listener on dispose', () => {
    const bridge = harness()
    expect(bridge.client.stateListeners()).toBe(1)
    bridge.host.dispose()
    expect(bridge.client.stateListeners()).toBe(0)
  })
})
