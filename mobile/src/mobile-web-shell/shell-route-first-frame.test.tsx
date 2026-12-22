import { createElement, type ComponentType } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type SwitchDependencies = {
  /** Committed mounts, not renders: what this file is about is what the user was shown. */
  refusals: number
  shells: string[]
  params: Record<string, string | string[] | undefined>
}

const dependencies = vi.hoisted((): SwitchDependencies => ({
  refusals: 0,
  shells: [],
  params: {}
}))

const refusalScreen = vi.hoisted(
  () => async (): Promise<ComponentType<Record<string, unknown>>> => {
    const React = await import('react')
    return function RefusalScreen() {
      React.useEffect(() => {
        dependencies.refusals += 1
      }, [])
      return null
    }
  }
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
  useRouter: () => ({ setParams: () => {} })
}))

vi.mock('./MobileWebShellScreen', async () => {
  const React = await import('react')
  return {
    MobileWebShellScreen: (props: { route: { pathname: string } }) => {
      const pathname = React.useRef(props.route.pathname)
      React.useEffect(() => {
        dependencies.shells.push(pathname.current)
      }, [])
      return null
    }
  }
})

vi.mock('./PageRouteUnavailableScreen', async () => ({
  PageRouteUnavailableScreen: await refusalScreen()
}))

import HostListRoute from '../../app/h/[hostId]/index'
import TasksRoute from '../../app/h/[hostId]/tasks'
import AccountsRoute from '../../app/h/[hostId]/accounts'
import AgentHistoryRoute from '../../app/h/[hostId]/agent-history/[worktreeId]'
import FilesRoute from '../../app/h/[hostId]/files/[worktreeId]'
import FilesPreviewRoute from '../../app/h/[hostId]/files/preview/[worktreeId]'
import SourceControlRoute from '../../app/h/[hostId]/source-control/[worktreeId]'
import ReviewRoute from '../../app/h/[hostId]/review/[worktreeId]'
import SessionRoute from '../../app/h/[hostId]/session/[worktreeId]'
import CatchAllRoute from './catch-all-page-route'
import { mountTree } from '../test-support/mounted-react'

type Params = Record<string, string | string[]>

/** Every route switch: params the shell could open, params naming no screen, and the pathname. */
function switchCase(
  name: string,
  Route: ComponentType,
  params: Params,
  unroutableParams: Params,
  pathname: string
) {
  return { name, Route, params, unroutableParams, pathname }
}

const HOST = { hostId: 'host-1' }
const NO_HOST = { hostId: '' }
const WORKSPACE = { hostId: 'host-1', worktreeId: 'wt-1' }
const NO_WORKTREE = { hostId: 'host-1', worktreeId: '' }

const SWITCHES = [
  switchCase('host list', HostListRoute, HOST, NO_HOST, '/h/host-1'),
  switchCase('tasks', TasksRoute, HOST, NO_HOST, '/h/host-1/tasks'),
  switchCase('accounts', AccountsRoute, HOST, NO_HOST, '/h/host-1/accounts'),
  switchCase(
    'agent history',
    AgentHistoryRoute,
    WORKSPACE,
    NO_WORKTREE,
    '/h/host-1/agent-history/wt-1'
  ),
  switchCase(
    'files',
    FilesRoute,
    WORKSPACE,
    { hostId: 'host-1', worktreeId: '..' },
    '/h/host-1/files/wt-1'
  ),
  switchCase(
    'file preview',
    FilesPreviewRoute,
    { ...WORKSPACE, relativePath: 'src/index.ts' },
    WORKSPACE,
    '/h/host-1/files/preview/wt-1'
  ),
  switchCase(
    'source control',
    SourceControlRoute,
    WORKSPACE,
    NO_WORKTREE,
    '/h/host-1/source-control/wt-1'
  ),
  switchCase('review', ReviewRoute, WORKSPACE, NO_WORKTREE, '/h/host-1/review/wt-1'),
  switchCase('session', SessionRoute, WORKSPACE, NO_WORKTREE, '/h/host-1/session/wt-1'),
  switchCase(
    'catch-all',
    CatchAllRoute,
    { ...HOST, page: ['settings'] },
    HOST,
    '/h/host-1/settings'
  )
]

describe.each(SWITCHES)('the $name switch', (entry) => {
  beforeEach(() => {
    dependencies.refusals = 0
    dependencies.shells.length = 0
  })

  it('commits the shell on its first frame', async () => {
    dependencies.params = { ...entry.params }
    // `mountTree` commits the first frame and its effects, and nothing async after it.
    mountTree(createElement(entry.Route))
    expect(dependencies.shells).toEqual([entry.pathname])
    await act(async () => {})
    expect(dependencies.refusals).toBe(0)
    expect(dependencies.shells).toEqual([entry.pathname])
  })

  it('commits the refusal for params that name no screen the shell could open', async () => {
    dependencies.params = { ...entry.unroutableParams }
    mountTree(createElement(entry.Route))
    await act(async () => {})
    expect(dependencies.refusals).toBe(1)
    expect(dependencies.shells).toEqual([])
  })
})
