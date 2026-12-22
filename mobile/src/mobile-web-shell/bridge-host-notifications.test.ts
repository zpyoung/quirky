import { describe, expect, it } from 'vitest'
import { initOf, notify, request } from './bridge-host-exchange.test-fixture'
import { ID, harness, type Harness } from './bridge-host-test-harness'
import { clientFrame, createFakeRpcClient, flushBridge } from './bridge-host-test-fakes'
import {
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY
} from './bridge/bridge-envelope'
import { BRIDGE_PAGE_PAINTED } from './bridge/bridge-page-painted'
import { BRIDGE_ROUTE_PARAM_CLEAR } from './bridge/bridge-route-update'
import {
  BRIDGE_HAPTICS_GRANT,
  BRIDGE_HAPTICS_KINDS,
  BRIDGE_HAPTICS_NOTIFY
} from './bridge/bridge-haptics-notify'
import { BRIDGE_NATIVE_GRANTS } from './bridge/bridge-init-frame'
import { MOBILE_WEB_SHELL_GRANTS } from './page-route-policy'

const FAULT = { category: 'Error', message: 'route threw', isRpcDeliveryUnknown: false }
const BAD_FRAME = { kind: 'refused', refusal: 'unrecognised-message' }
const SESSION_ROUTE = { pathname: '/h/host-a/session/wt-1' }
const VIEWPORT = { terminal: 't1', cols: 80, rows: 24 }

function fault(bridge: Harness): void {
  notify(bridge, BRIDGE_FAULT_GRANT, { error: FAULT })
}

function ready(bridge: Harness): void {
  bridge.host.receive(clientFrame({ type: 'ready' }))
}

describe('notifications, refusals and the fence', () => {
  it('forwards foreground with the arity the page used, and the viewport whole', () => {
    const bridge = harness({ ready: true })
    notify(bridge, 'foreground')
    notify(bridge, 'foreground', { reason: 'app-resume' })
    notify(bridge, 'terminalViewport', VIEWPORT)
    expect(bridge.client.foregroundCalls).toEqual([[], ['app-resume']])
    expect(bridge.client.viewports).toEqual([VIEWPORT])
  })

  it('hands a page fault to the session and asks the client for nothing', () => {
    const bridge = harness({ ready: true })
    fault(bridge)
    expect(bridge.pageFaults).toEqual([FAULT])
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.client.foregroundCalls).toEqual([])
    expect(bridge.diagnostics).toEqual([])
  })

  it('serves the grant it issued once the page has asked for a session', () => {
    const bridge = harness({ ready: true })
    expect(initOf(bridge).grants.native).toEqual(BRIDGE_NATIVE_GRANTS)
    fault(bridge)
    expect(bridge.pageFaults).toHaveLength(1)
    expect(bridge.diagnostics).toEqual([])
  })

  it('drops a page fault that arrives after the document said goodbye', () => {
    const bridge = harness()
    bridge.host.receive(clientFrame({ type: 'close' }))
    fault(bridge)
    expect(bridge.pageFaults).toEqual([])
    expect(bridge.diagnostics).toEqual([{ kind: 'frame-after-close' }])
  })

  it('reports a refused frame and forwards nothing from it', () => {
    const bridge = harness()
    bridge.host.receive('{"v":1,"type":')
    request(bridge, 'short', 'x')
    expect(bridge.diagnostics).toEqual([{ kind: 'refused', refusal: 'malformed-json' }, BAD_FRAME])
    expect(bridge.client.requests).toHaveLength(0)
  })

  // the frame arrives on a native event handler, which an escaping throw would take down
  it.each([
    {
      name: 'a listener that throws on a page fault',
      build: (failure: Error) =>
        harness({
          onPageFault: () => {
            throw failure
          }
        }),
      send: [fault, fault]
    },
    {
      name: 'a client that throws on a notify',
      build: (failure: Error) => {
        const refuse = (): never => {
          throw failure
        }
        return harness({
          client: {
            ...createFakeRpcClient(),
            notifyForeground: refuse,
            updateTerminalSubscriptionViewport: refuse
          }
        })
      },
      send: [
        (bridge: Harness) => notify(bridge, 'foreground'),
        (bridge: Harness) => notify(bridge, 'terminalViewport', VIEWPORT)
      ]
    },
    {
      name: 'a screen that threw on the pop',
      build: (failure: Error) =>
        harness({
          onNavigateBack: () => {
            throw failure
          }
        }),
      send: [
        (bridge: Harness) => notify(bridge, BRIDGE_NAVIGATE_BACK_NOTIFY),
        (bridge: Harness) => notify(bridge, BRIDGE_NAVIGATE_BACK_NOTIFY)
      ]
    }
  ])('reports $name once per session, and keeps reading', ({ build, send }) => {
    const failure = new Error('the session is gone')
    const bridge = build(failure)
    ready(bridge)
    for (const step of send) {
      step(bridge)
    }
    expect(bridge.diagnostics).toEqual([{ kind: 'notify-failed', error: failure }])
    ready(bridge)
    expect(bridge.last().type).toBe('init')
  })

  it('reports a post that throws instead of rejecting, and does not take the sender down', () => {
    const failure = new Error('the bridge module is gone')
    const client = createFakeRpcClient()
    const bridge = harness({
      client,
      post: () => {
        throw failure
      }
    })
    // the `state` frame is sent from inside the client's fan-out, which a throw would break
    expect(() => client.pushState('reconnecting')).not.toThrow()
    expect(bridge.diagnostics).toEqual([{ kind: 'post-failed', error: failure }])
  })

  it('reports a failing post once per session', async () => {
    const failure = new Error('nowhere to post')
    const bridge = harness({ post: () => Promise.reject(failure) })
    ready(bridge)
    ready(bridge)
    await flushBridge()
    expect(bridge.diagnostics).toEqual([{ kind: 'post-failed', error: failure }])
    expect(bridge.posted).toHaveLength(2)
  })

  it('forwards to the client it was built with, whatever host the frame names', () => {
    const mine = createFakeRpcClient()
    const theirs = createFakeRpcClient()
    const bridge = harness({ ready: true, client: mine })
    harness({ client: theirs })
    request(bridge, ID, 'status.get', { hostId: 'other-host' })
    expect(mine.requests.map((sent) => sent.args)).toEqual([['status.get']])
    expect(theirs.requests).toHaveLength(0)
  })
})

describe('a shell-side notify from a page it has told nothing', () => {
  it.each([
    [BRIDGE_FAULT_GRANT, { error: FAULT }, (b: Harness) => b.pageFaults],
    ['foreground', {}, (b: Harness) => b.client.foregroundCalls],
    [BRIDGE_NAVIGATE_BACK_NOTIFY, {}, (b: Harness) => b.backPops],
    [BRIDGE_EXTERNAL_LINK_GRANT, { url: 'https://example.com' }, (b: Harness) => b.externalLinks],
    [BRIDGE_HAPTICS_NOTIFY, { kind: 'selection' }, (b: Harness) => b.haptics],
    [
      BRIDGE_ROUTE_PARAM_CLEAR,
      { param: 'paneKey', value: 'p-1' },
      (b: Harness) => b.routeParamClears()
    ]
  ])('refuses %s', (name, fields, sink) => {
    const bridge = harness({ route: SESSION_ROUTE })
    notify(bridge, name, fields)
    expect(sink(bridge)).toEqual([])
    expect(bridge.diagnostics).toEqual([{ kind: 'notify-refused', name, why: 'before-ready' }])
  })

  it('refuses a first-paint report from a document nothing has answered', () => {
    const bridge = harness()
    notify(bridge, BRIDGE_PAGE_PAINTED)
    expect(bridge.pagePaintCount()).toBe(0)
    expect(bridge.diagnostics).toContainEqual({
      kind: 'notify-refused',
      name: BRIDGE_PAGE_PAINTED,
      why: 'before-ready'
    })
  })
})

describe('what init advertises for each notify', () => {
  it.each([
    ['navigate', BRIDGE_NAVIGATE_BACK_NOTIFY],
    [BRIDGE_EXTERNAL_LINK_GRANT, null],
    [BRIDGE_HAPTICS_GRANT, BRIDGE_HAPTICS_NOTIFY]
  ])('offers the %s grant, never the notify name it carries', (grant, notifyName) => {
    const { native } = initOf(harness({ ready: true })).grants
    expect(native).toContain(grant)
    if (notifyName !== null) {
      expect(native).not.toContain(notifyName)
    }
  })
})

describe('navigate-back', () => {
  it('pops the shell stack and asks the client for nothing', () => {
    const bridge = harness({ ready: true })
    notify(bridge, BRIDGE_NAVIGATE_BACK_NOTIFY)
    expect(bridge.backPops).toEqual(['popped'])
    expect(bridge.navigations).toEqual([])
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.diagnostics).toEqual([])
  })

  // nothing crosses back, so the diagnostic is all that exposes a dead Back button
  it.each(['nothing-to-pop', 'pop-pending'] as const)('reports a pop refused as %s', (why) => {
    const bridge = harness({ onNavigateBack: () => why, ready: true })
    notify(bridge, BRIDGE_NAVIGATE_BACK_NOTIFY)
    expect(bridge.backPops).toEqual([why])
    expect(bridge.diagnostics).toEqual([{ kind: 'navigate-back-refused', why }])
  })
})

describe('externalLink', () => {
  function open(bridge: Harness, urls: string[]): void {
    for (const url of urls) {
      notify(bridge, BRIDGE_EXTERNAL_LINK_GRANT, { url })
    }
  }

  it('hands an allowed URL to the caller and asks the client for nothing', () => {
    const bridge = harness({ ready: true })
    const urls = ['https://github.com/stablyai/orca/pull/1', 'mailto:someone@example.com']
    open(bridge, urls)
    expect(bridge.externalLinks).toEqual(urls)
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.navigations).toEqual([])
    expect(bridge.diagnostics).toEqual([])
  })

  it('hands over the URL the parser read, not the string the page sent', () => {
    const bridge = harness({ ready: true })
    open(bridge, [
      'ht\ntps://example.com',
      'https://example.com/a\r\n',
      '  https://example.com/a  ',
      'https:example.com'
    ])
    expect(bridge.externalLinks).toEqual([
      'https://example.com/',
      'https://example.com/a',
      'https://example.com/a',
      'https://example.com/'
    ])
  })

  it('refuses a scheme the grant does not cover, as a frame the reader never accepts', () => {
    const bridge = harness({ ready: true })
    open(bridge, ['javascript:alert(1)', 'file:///etc/passwd', 'quirky-mobile-web://s/x'])
    expect(bridge.externalLinks).toEqual([])
    expect(bridge.diagnostics).toEqual([BAD_FRAME, BAD_FRAME, BAD_FRAME])
  })
})

describe('haptics', () => {
  function play(bridge: Harness, kind: string): void {
    notify(bridge, BRIDGE_HAPTICS_NOTIFY, { kind })
  }

  it('plays each kind on the device and asks the client for nothing', () => {
    const bridge = harness({ ready: true })
    for (const kind of BRIDGE_HAPTICS_KINDS) {
      play(bridge, kind)
    }
    expect(bridge.haptics).toEqual([...BRIDGE_HAPTICS_KINDS])
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.client.foregroundCalls).toEqual([])
    expect(bridge.diagnostics).toEqual([])
  })

  it('plays one per frame, so a twelve-row scroll is twelve taps and not one', () => {
    const bridge = harness({ ready: true })
    for (let row = 0; row < 12; row += 1) {
      play(bridge, 'selection')
    }
    expect(bridge.haptics).toHaveLength(12)
  })

  it('plays nothing for a route that was granted no haptics', () => {
    const bridge = harness({
      routeGrants: MOBILE_WEB_SHELL_GRANTS.filter((grant) => grant !== BRIDGE_HAPTICS_GRANT),
      ready: true
    })
    play(bridge, 'selection')
    expect(bridge.haptics).toEqual([])
    expect(bridge.diagnostics).toEqual([
      { kind: 'notify-refused', name: BRIDGE_HAPTICS_NOTIFY, why: 'ungranted' }
    ])
  })

  // kinds are a closed list: an older shell refuses a newer one rather than playing something else
  it('plays nothing for a kind this app has no function for', () => {
    const bridge = harness({ ready: true })
    play(bridge, 'heavyImpact')
    expect(bridge.haptics).toEqual([])
    expect(bridge.diagnostics).toEqual([BAD_FRAME])
  })
})

describe('the page erasing a one-shot route param', () => {
  function clear(param: string, value: string): Harness {
    const bridge = harness({ route: SESSION_ROUTE, ready: true })
    notify(bridge, BRIDGE_ROUTE_PARAM_CLEAR, { param, value })
    return bridge
  }

  it('carries a page clear up with the param and the value it named', () => {
    expect(clear('paneKey', 'p-1').routeParamClears()).toEqual([{ param: 'paneKey', value: 'p-1' }])
  })

  it('refuses a clear for a param the page may not erase', () => {
    const bridge = clear('name', 'x')
    expect(bridge.routeParamClears()).toEqual([])
    expect(bridge.diagnostics).toEqual([BAD_FRAME])
  })
})

describe('the page reporting its first frame', () => {
  it('hands the report to the session and asks the client for nothing', () => {
    const bridge = harness({ ready: true })
    notify(bridge, BRIDGE_PAGE_PAINTED)
    expect(bridge.pagePaintCount()).toBe(1)
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.client.foregroundCalls).toHaveLength(0)
  })
})
