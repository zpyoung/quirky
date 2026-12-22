// The route files that hand off to the shell: the pathname and params each one gives it.
import { createElement, type ComponentType } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type ShellRoute = { pathname: string; params?: Record<string, string> }

const dependencies = vi.hoisted(
  (): {
    routes: ShellRoute[]
    refusals: string[]
    /** Tells a remount, which drops the old session's bridge and grants, from a prop update. */
    lifecycle: string[]
    /** Every `onRouteParamClear` handed over, so a case can erase the way the page does. */
    clears: ((param: 'paneKey', value: string) => void)[]
    params: Record<string, string | string[] | undefined>
  } => ({ routes: [], refusals: [], lifecycle: [], clears: [], params: {} })
)

// The workspace route reads the desktop's connection to decide whether a server is reachable.
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => ({ client: null, state: 'disconnected' })
}))
vi.mock('../transport/workspace-server', () => ({
  useWorkspaceServer: () => ({ routeHost: undefined, server: null })
}))
vi.mock('expo-router', () => ({
  useLocalSearchParams: () => dependencies.params,
  useRouter: () => ({
    setParams: (next: Record<string, string>) => {
      dependencies.params = { ...dependencies.params, ...next }
    }
  })
}))

vi.mock('./PageRouteUnavailableScreen', () => ({
  PageRouteUnavailableScreen: (props: { hostId: string }) => {
    dependencies.refusals.push(props.hostId)
    return null
  }
}))

vi.mock('./MobileWebShellScreen', async () => {
  const React = await import('react')
  return {
    MobileWebShellScreen: (props: {
      route: ShellRoute
      onRouteParamClear?: (param: 'paneKey', value: string) => void
    }) => {
      dependencies.routes.push(props.route)
      if (props.onRouteParamClear) {
        dependencies.clears.push(props.onRouteParamClear)
      }
      // Empty deps: keyed on the pathname, a prop update would read exactly like a remount.
      const mountedAs = React.useRef(props.route.pathname)
      React.useEffect(() => {
        const pathname = mountedAs.current
        dependencies.lifecycle.push(`mount:${pathname}`)
        return () => {
          dependencies.lifecycle.push(`unmount:${pathname}`)
        }
      }, [])
      return null
    }
  }
})

import HostWorktreeRoute from '../../app/h/[hostId]/index'
import AgentHistoryRoute from '../../app/h/[hostId]/agent-history/[worktreeId]'
import FilesRoute from '../../app/h/[hostId]/files/[worktreeId]'
import FilePreviewRoute from '../../app/h/[hostId]/files/preview/[worktreeId]'
import SessionRoute from '../../app/h/[hostId]/session/[worktreeId]'
import { mountTreeAsync } from '../test-support/mounted-react'
import { BRIDGE_ROUTE_PATHNAME_PATTERN } from './bridge/bridge-caps'

const UNENCODED_IDS = ['a?b', 'a#b', 'a b', 'a/b', 'a\\b']
const DOT_SEGMENTS = ['.', '..']
const WORKSPACE = { hostId: 'host-1', worktreeId: 'wt-1', name: 'my worktree' }

async function render(Route: ComponentType) {
  const tree = await mountTreeAsync(createElement(Route))
  return {
    update: async () => {
      await act(async () => {
        tree.update(createElement(Route))
      })
    }
  }
}

function reset(params: Record<string, string | string[] | undefined>): void {
  dependencies.routes.length = 0
  dependencies.refusals.length = 0
  dependencies.lifecycle.length = 0
  dependencies.clears.length = 0
  dependencies.params = params
}

beforeEach(() => reset({ ...WORKSPACE }))

// Agent history moves only the worktree, so a key on the host alone would be caught.
describe.each([
  ['file explorer', 'files', FilesRoute, 'host-2', 'wt-9'],
  ['session', 'session', SessionRoute, 'host-2', 'wt-9'],
  ['agent-history', 'agent-history', AgentHistoryRoute, 'host-1', 'wt-2']
] as const)('the %s route that hands off to the shell', (_name, segment, Route, nextHost, next) => {
  it('opens the shell on this screen, with the name as the search half', async () => {
    await render(Route)
    expect(dependencies.routes).toEqual([
      { pathname: `/h/host-1/${segment}/wt-1`, params: { name: 'my worktree' } }
    ])
  })

  // `encodeURIComponent('..')` is `'..'`, which the bridge's segment rule refuses.
  it('refuses a dot-segment id the bridge would refuse', async () => {
    for (const hostId of DOT_SEGMENTS) {
      reset({ hostId, worktreeId: 'wt-1' })
      await render(Route)
      expect(dependencies.routes, hostId).toEqual([])
      expect(dependencies.refusals.at(-1), hostId).toBe(hostId)
    }
  })

  it('encodes both dynamic segments, so a deep-linked id stays one segment each', async () => {
    for (const hostId of UNENCODED_IDS) {
      reset({ hostId, worktreeId: 'wt/1' })
      await render(Route)
      const pathname = dependencies.routes[0]?.pathname ?? ''
      expect(pathname, hostId).toBe(
        `/h/${encodeURIComponent(hostId)}/${segment}/${encodeURIComponent('wt/1')}`
      )
      expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(pathname), hostId).toBe(true)
    }
  })

  // The host captures a session's grants, so a reused screen would authorise under the old ones.
  it('remounts the shell when the route changes rather than updating it', async () => {
    const screen = await render(Route)
    expect(dependencies.lifecycle).toEqual([`mount:/h/host-1/${segment}/wt-1`])
    dependencies.params = { hostId: nextHost, worktreeId: next }
    await screen.update()
    // Unmount before mount: the old bridge is gone before the new session exists.
    expect(dependencies.lifecycle).toEqual([
      `mount:/h/host-1/${segment}/wt-1`,
      `unmount:/h/host-1/${segment}/wt-1`,
      `mount:/h/${nextHost}/${segment}/${next}`
    ])
  })
})

// A repeated query key arrives as an array, which a template would join into one valid segment.
const PARAM_ROUTES: [string, string, ComponentType, Record<string, string[]>][] = [
  ['file explorer', 'files', FilesRoute, {}],
  ['session', 'session', SessionRoute, { paneKey: ['pane-1', 'pane-2'] }]
]

describe.each(PARAM_ROUTES)('the %s route and its params', (_name, segment, Route, extra) => {
  it('takes the first value of a repeated param, not the joined array', async () => {
    dependencies.params = {
      hostId: ['host-a', 'host-b'],
      worktreeId: ['wt-1', 'wt-2'],
      name: ['first', 'second'],
      ...extra
    }
    await render(Route)
    expect(dependencies.routes).toEqual([
      {
        pathname: `/h/host-a/${segment}/wt-1`,
        params: { name: 'first', ...('paneKey' in extra ? { paneKey: 'pane-1' } : {}) }
      }
    ])
    const pathname = dependencies.routes[0]?.pathname ?? ''
    expect(pathname).not.toContain('%2C')
    expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(pathname)).toBe(true)
  })

  // The page reads its route once, out of `init`.
  it('remounts when a param other than the pane changes, which the page cannot learn otherwise', async () => {
    const screen = await render(Route)
    dependencies.params = { ...WORKSPACE, name: 'renamed' }
    await screen.update()
    expect(dependencies.lifecycle).toEqual([
      `mount:/h/host-1/${segment}/wt-1`,
      `unmount:/h/host-1/${segment}/wt-1`,
      `mount:/h/host-1/${segment}/wt-1`
    ])
  })
})

describe('the agent-history route and what it cannot open', () => {
  it('names no params when the caller named no worktree', async () => {
    dependencies.params = { hostId: 'host-1', worktreeId: 'wt-1' }
    await render(AgentHistoryRoute)
    expect(dependencies.routes).toEqual([{ pathname: '/h/host-1/agent-history/wt-1' }])
  })

  it.each([
    [
      'refuses a dot-segment worktree id too, which is the other segment',
      { hostId: 'host-1', worktreeId: '..', name: 'n' }
    ],
    [
      'refuses when the route names no worktree, which the shell could not open',
      { hostId: 'host-1' }
    ]
  ])('%s', async (_name, params) => {
    dependencies.params = params
    await render(AgentHistoryRoute)
    expect(dependencies.routes).toEqual([])
    expect(dependencies.refusals.at(-1)).toBe('host-1')
  })
})

describe('the session route and its pane key', () => {
  const paneKeysSeen = () => dependencies.routes.map((route) => route.params?.paneKey ?? '')

  // The page erases the native param, so a second tap for the same pane is a change again.
  it('hands a repeat tap for the same pane to the mounted page, twice, with no remount', async () => {
    dependencies.params = { hostId: 'host-1', worktreeId: 'wt-1', paneKey: 'pane-1' }
    const screen = await render(SessionRoute)
    expect(paneKeysSeen()).toEqual(['pane-1'])
    await act(async () => {
      dependencies.clears.at(-1)?.('paneKey', 'pane-1')
    })
    await screen.update()
    expect(dependencies.params.paneKey).toBe('')
    dependencies.params = { ...dependencies.params, paneKey: 'pane-1' }
    await screen.update()
    expect(paneKeysSeen().filter((key) => key === 'pane-1')).toHaveLength(2)
    expect(dependencies.lifecycle).toEqual(['mount:/h/host-1/session/wt-1'])
  })

  it('hands a different pane to the mounted page with no remount', async () => {
    dependencies.params = { hostId: 'host-1', worktreeId: 'wt-1', paneKey: 'pane-1' }
    const screen = await render(SessionRoute)
    dependencies.params = { ...dependencies.params, paneKey: 'pane-2' }
    await screen.update()
    expect(paneKeysSeen().at(-1)).toBe('pane-2')
    expect(dependencies.lifecycle).toEqual(['mount:/h/host-1/session/wt-1'])
  })
})

describe('the file preview route that hands off to the shell', () => {
  const PREVIEW = '/h/host-1/files/preview/wt-1'

  beforeEach(() => {
    dependencies.params = { hostId: 'host-1', worktreeId: 'wt-1', relativePath: 'docs/readme.md' }
  })

  it('opens the shell on this screen, with the file path as a param', async () => {
    await render(FilePreviewRoute)
    expect(dependencies.routes).toEqual([
      { pathname: PREVIEW, params: { relativePath: 'docs/readme.md', source: 'worktree' } }
    ])
  })

  it('remounts for another file in the same worktree, which keeps the pathname', async () => {
    const screen = await render(FilePreviewRoute)
    dependencies.params = { hostId: 'host-1', worktreeId: 'wt-1', relativePath: 'docs/other.md' }
    await screen.update()
    expect(dependencies.lifecycle).toEqual([
      `mount:${PREVIEW}`,
      `unmount:${PREVIEW}`,
      `mount:${PREVIEW}`
    ])
    expect(dependencies.routes.at(-1)?.params?.relativePath).toBe('docs/other.md')
  })

  it('remounts the shell when the route changes rather than updating it', async () => {
    const screen = await render(FilePreviewRoute)
    dependencies.params = { hostId: 'host-2', worktreeId: 'wt-9', relativePath: 'a.md' }
    await screen.update()
    expect(dependencies.lifecycle).toEqual([
      `mount:${PREVIEW}`,
      `unmount:${PREVIEW}`,
      'mount:/h/host-2/files/preview/wt-9'
    ])
  })
})

describe('the worktree-list route that hands off to the shell', () => {
  const pathnames = () => dependencies.routes.map((route) => route.pathname)

  it('encodes the host id into the pathname, like the shell route already does', async () => {
    for (const hostId of UNENCODED_IDS) {
      reset({ hostId })
      await render(HostWorktreeRoute)
      const pathname = pathnames()[0]
      expect(pathname, hostId).toBe(`/h/${encodeURIComponent(hostId)}`)
      expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(pathname ?? ''), hostId).toBe(true)
    }
  })

  // `%2e%2e` is a dot segment to the URL parser too, so encoding cannot save it.
  it('refuses a dot-segment host id instead of handing over a route the page refuses', async () => {
    for (const hostId of DOT_SEGMENTS) {
      reset({ hostId })
      await render(HostWorktreeRoute)
      expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(`/h/${hostId}`), hostId).toBe(false)
      expect(pathnames(), hostId).toEqual([])
      expect(dependencies.refusals.length, hostId).toBeGreaterThan(0)
    }
  })

  it('opens the first of a repeated host id, never the pair joined into one', async () => {
    dependencies.params = { hostId: ['host-1', 'host-2'] }
    await render(HostWorktreeRoute)
    expect(pathnames()).toEqual(['/h/host-1'])
  })

  it('refuses an empty repeated host id, which names no host at all', async () => {
    dependencies.params = { hostId: [] }
    await render(HostWorktreeRoute)
    expect(pathnames()).toEqual([])
    expect(dependencies.refusals.length).toBeGreaterThan(0)
  })
})
