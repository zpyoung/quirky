import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { BRIDGE_MAX_ROUTE_HREF_CHARS } from '../mobile-web-shell/bridge/bridge-caps'
import {
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  BRIDGE_PROTOCOL_VERSION
} from '../mobile-web-shell/bridge/bridge-envelope'
import { createShellPageClient } from '../mobile-web-shell/bridge/page-bootstrap'
import type { RouteHandoff } from './route-handoff'

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  navigate: vi.fn(),
  dismissTo: vi.fn(),
  prefetch: vi.fn(),
  back: vi.fn(),
  setParams: vi.fn(),
  canGoBack: vi.fn(() => false)
}))

vi.mock('expo-router', () => ({ useRouter: () => router, usePathname: () => '/' }))
// The web file re-exports the screen hooks through the provider module, and reaching the real ones
// imports the Expo runtime this test does not have. Nothing below calls one.
vi.mock('../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import { RpcClientProvider } from '../transport/client-context.web'
import { useRouteHandoff, WRAPPED_HREF_MEMBERS } from './route-handoff.web'

const INIT = {
  v: BRIDGE_PROTOCOL_VERSION,
  type: 'init',
  sessionId: 'session-a',
  buildId: 'build-a',
  connection: {
    state: 'connected',
    reconnectAttempt: 0,
    lastConnectedAt: 1,
    lastInboundAt: 1,
    generation: 0
  },
  grants: { rpc: { maxPendingRequests: 64, maxSubscriptions: 32 }, native: ['navigate'] },
  route: { pathname: '/h/host-a' },
  pageRoutes: ['/h/[hostId]']
}

const held: { handoff: RouteHandoff | null } = { handoff: null }

function Screen(): null {
  held.handoff = useRouteHandoff()
  return null
}

function installChannel(): { posted: string[]; deliver: (frame: unknown) => void } {
  const posted: string[] = []
  const channel: {
    postMessage: (json: string) => void
    onmessage: ((event: { data: string }) => void) | null
  } = {
    postMessage: (json) => {
      posted.push(json)
    },
    onmessage: null
  }
  Object.defineProperty(globalThis, 'quirkyBridge', { value: channel, configurable: true })
  return { posted, deliver: (frame) => channel.onmessage?.({ data: JSON.stringify(frame) }) }
}

/** The page as the entry leaves it: one client, already holding a session. */
function mount(init: unknown): { posted: string[]; handoff: RouteHandoff } {
  const channel = installChannel()
  const client = createShellPageClient()
  if (client === null) {
    throw new Error('no channel installed')
  }
  channel.deliver(init)
  mountTree(
    <RpcClientProvider client={client}>
      <Screen />
    </RpcClientProvider>
  )
  const handoff = held.handoff
  if (handoff === null) {
    throw new Error('no screen mounted')
  }
  return { posted: channel.posted, handoff }
}

const framesNamed = (posted: readonly string[], name: string): unknown[] =>
  posted.map((json) => JSON.parse(json)).filter((frame: { name?: string }) => frame.name === name)

const navigations = (posted: readonly string[]) => framesNamed(posted, 'navigate')
const backs = (posted: readonly string[]) => framesNamed(posted, BRIDGE_NAVIGATE_BACK_NOTIFY)

const navigateFrame = (href: string) => ({
  v: BRIDGE_PROTOCOL_VERSION,
  type: 'notify',
  name: 'navigate',
  href
})

const NO_NAVIGATE = { ...INIT, grants: { ...INIT.grants, native: [] } }
const NO_NAVIGATE_NO_PAGES = { ...NO_NAVIGATE, pageRoutes: [] }
const SESSION = '/h/host-a/session/wt-1'

let warn = vi.spyOn(console, 'warn')

beforeEach(() => {
  vi.useFakeTimers()
  held.handoff = null
  vi.clearAllMocks()
  router.canGoBack.mockReturnValue(false)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, 'quirkyBridge')
})

describe('a route the page does not render', () => {
  it.each([
    ['push', '/h/host-a/session/wt-1?name=a+b'],
    // The shell only knows how to push.
    ['replace', '/h/host-a/tasks'],
    ['navigate', SESSION],
    // Home is a native route, so the way out of the host is handed over.
    ['dismissTo', '/']
  ] as const)('%s hands %s to the shell, and nowhere inside this document', (member, href) => {
    const { posted, handoff } = mount(INIT)
    handoff[member](href)
    expect(navigations(posted)).toEqual([navigateFrame(href)])
    expect(router[member]).not.toHaveBeenCalled()
  })
})

// Each wrapper forwards `(href, options)` whole, so no options reaches the router as `undefined`.
describe('a route the page does render', () => {
  it.each([
    ['push', '/h/host-b'],
    // The query is not part of what the pattern matches.
    ['push', '/h/host-b?from=list'],
    ['replace', '/h/host-b'],
    ['navigate', '/h/host-b']
  ] as const)('%s keeps %s in this document', (member, href) => {
    const { posted, handoff } = mount(INIT)
    handoff[member](href)
    expect(navigations(posted)).toEqual([])
    expect(router[member]).toHaveBeenCalledWith(href, undefined)
  })

  it('keeps a back this document can serve itself', () => {
    router.canGoBack.mockReturnValue(true)
    const { posted, handoff } = mount(INIT)
    handoff.back()
    expect(router.back).toHaveBeenCalled()
    expect(backs(posted)).toEqual([])
  })
})

describe('a shell that granted no navigate', () => {
  it.each([
    ['push', NO_NAVIGATE_NO_PAGES],
    ['navigate', NO_NAVIGATE]
  ] as const)(
    'refuses %s rather than mounting a screen this page does not serve',
    (member, init) => {
      const { posted, handoff } = mount(init)
      handoff[member](SESSION)
      expect(navigations(posted)).toEqual([])
      expect(router[member]).not.toHaveBeenCalled()
    }
  )

  it('names the reason once per hook instance, not once per tap', () => {
    const { handoff } = mount(NO_NAVIGATE_NO_PAGES)
    handoff.push(SESSION)
    handoff.push('/h/host-a/session/wt-2')
    handoff.replace('/h/host-a/tasks')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls[0])).toContain('shell-refused')
  })
})

describe('a target the shell would refuse', () => {
  it.each([
    [
      'the Connection-log link object form',
      INIT,
      { pathname: '/connection-log', params: { hostId: 'host a/b' } },
      '/connection-log?hostId=host+a%2Fb'
    ],
    [
      'a dynamic segment from its own param',
      { ...INIT, pageRoutes: [] },
      { pathname: '/h/[hostId]/tasks', params: { hostId: 'host-b', from: 'list' } },
      '/h/host-b/tasks?from=list'
    ]
  ])('resolves %s rather than posting [object Object]', (_name, init, target, href) => {
    const { posted, handoff } = mount(init)
    handoff.push(target)
    expect(navigations(posted)).toEqual([navigateFrame(href)])
    expect(router.push).not.toHaveBeenCalled()
  })

  it.each([
    ['a fragment', '/h/host-a/tasks#top'],
    ['a climb', '/h/host-a/../tasks'],
    ['a percent-encoded climb', '/h/host-a/%2e%2e/tasks'],
    ['a backslash', '/h/a\\b/tasks'],
    ['an href over the cap', `/h/host-a/${'a'.repeat(BRIDGE_MAX_ROUTE_HREF_CHARS)}`]
  ])('refuses %s rather than opening it here instead', (_name, href) => {
    const { posted, handoff } = mount(INIT)
    handoff.push(href)
    expect(navigations(posted)).toEqual([])
    expect(router.push).not.toHaveBeenCalled()
  })

  it('names a malformed href separately from a shell that would not take it', () => {
    const { handoff } = mount(INIT)
    handoff.push('/h/host-a/tasks#top')
    expect(JSON.stringify(warn.mock.calls[0])).toContain('malformed-href')
  })
})

// The document holds one history entry, so the stack with somewhere to go is the shell's.
describe('a back this document cannot serve', () => {
  it('hands the pop to the shell rather than going nowhere', () => {
    const { posted, handoff } = mount(INIT)
    handoff.back()
    expect(backs(posted)).toEqual([
      { v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_NAVIGATE_BACK_NOTIFY }
    ])
    expect(router.back).not.toHaveBeenCalled()
  })

  it('falls through to this document when the shell granted no navigate', () => {
    const { posted, handoff } = mount(NO_NAVIGATE_NO_PAGES)
    handoff.back()
    expect(backs(posted)).toEqual([])
    expect(router.back).toHaveBeenCalled()
  })

  it('does not throw out of a tap handler when there is nowhere to post', () => {
    const { handoff } = mount(NO_NAVIGATE)
    expect(() => handoff.back()).not.toThrow()
  })
})

describe('every member that takes a target', () => {
  it('is replaced rather than handed through, all of them', () => {
    const { handoff } = mount(INIT)
    for (const member of WRAPPED_HREF_MEMBERS) {
      expect(typeof handoff[member], member).toBe('function')
      expect(handoff[member], member).not.toBe(router[member])
    }
  })

  // Without this the assertion above would pass on a hook that wrapped everything.
  it('leaves a member that takes no target exactly as the router had it', () => {
    const { handoff } = mount(INIT)
    expect(handoff.setParams).toBe(router.setParams)
  })
})

// The only thing the shell can be told is `navigate`, so a background load must never reach it.
describe('prefetch', () => {
  it('warms a route this document renders, which is what the chunk split makes worth doing', () => {
    const { handoff } = mount(INIT)
    handoff.prefetch('/h/host-b')
    expect(router.prefetch).toHaveBeenCalledWith('/h/host-b')
  })

  it('drops one it does not render, without posting, opening or warning', () => {
    const { posted, handoff } = mount(INIT)
    handoff.prefetch(SESSION)
    expect(navigations(posted)).toEqual([])
    expect(router.prefetch).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('navigation options', () => {
  const options = { withAnchor: false }

  it.each(['push', 'replace', 'navigate', 'dismissTo'] as const)(
    'reach the router through %s on the branch this document serves',
    (member) => {
      const { handoff } = mount(INIT)
      handoff[member]('/h/host-b', options)
      expect(router[member]).toHaveBeenCalledWith('/h/host-b', options)
    }
  )

  it('do not cross to the shell, which the notify has no room for', () => {
    const { posted, handoff } = mount(INIT)
    handoff.push(SESSION, options)
    expect(navigations(posted)).toEqual([navigateFrame(SESSION)])
  })
})

// Grants are resolved once for the opened route, so a local hop runs under the opener's list.
describe('an in-page hop and the session grants', () => {
  const TASKS = '/h/host-a/tasks'
  const HOST_GRANTS = ['navigate', 'storage', 'haptics']
  const TASKS_GRANTS = ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write']
  const HOST_PAIR = { pathname: '/h/[hostId]', grants: HOST_GRANTS }
  const session = (native: string[], extra: Record<string, unknown> = {}) => ({
    ...INIT,
    grants: { ...INIT.grants, native },
    pageRoutes: ['/h/[hostId]', '/h/[hostId]/tasks'],
    ...extra
  })
  const paired = (native: string[]) =>
    session(native, {
      pageRouteGrants: [HOST_PAIR, { pathname: '/h/[hostId]/tasks', grants: TASKS_GRANTS }]
    })

  it.each([
    ['the target needs a grant this session lacks', paired(HOST_GRANTS), TASKS],
    // Withholds `externalLink` alone, so a rule reading only the verb grants cannot pass.
    [
      "the session lacks any one of the target's grants",
      paired(['navigate', 'storage', 'haptics', 'native.clipboard.write']),
      TASKS
    ],
    ['the target is not a page route', paired(HOST_GRANTS), SESSION],
    [
      'the shell lists the target with no grant entry of its own',
      session(HOST_GRANTS, { pageRouteGrants: [HOST_PAIR] }),
      TASKS
    ]
  ])('goes to the shell when %s', (_name, init, href) => {
    const { posted, handoff } = mount(init)
    handoff.push(href)
    expect(navigations(posted)).toEqual([navigateFrame(href)])
    expect(router.push).not.toHaveBeenCalled()
  })

  it.each([
    ['the session already covers the target', paired(TASKS_GRANTS), TASKS],
    [
      'the target declares a subset of what the opener was granted',
      session(['navigate', 'storage', 'externalLink', 'haptics'], {
        pageRoutes: ['/h/[hostId]/files/[worktreeId]', '/h/[hostId]/files/preview/[worktreeId]'],
        pageRouteGrants: [
          { pathname: '/h/[hostId]/files/[worktreeId]', grants: HOST_GRANTS },
          { pathname: '/h/[hostId]/files/preview/[worktreeId]', grants: ['navigate', 'haptics'] }
        ]
      }),
      '/h/host-a/files/preview/wt-1'
    ],
    // Absent, not empty: an older shell that names no grants keeps the old rule.
    ['the shell named no grants at all', session(HOST_GRANTS), TASKS]
  ])('stays in this document when %s', (_name, init, href) => {
    const { posted, handoff } = mount(init)
    handoff.push(href)
    expect(navigations(posted)).toEqual([])
    expect(router.push).toHaveBeenCalledWith(href, undefined)
  })
})
