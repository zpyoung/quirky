// Host-area navigation: a fold must keep the page's session, and leaving one must not stack a second.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = await vi.hoisted(async () => await import('./mobile-web-shell-screen-test-harness'))
const dependencies = vi.hoisted(() => harness.createScreenDependencies())
const { screenModuleMocks } = await vi.hoisted(
  async () => await import('./mobile-web-shell-screen-test-mocks')
)
const mocks = vi.hoisted(() => screenModuleMocks(dependencies))
const device = vi.hoisted(() => ({ width: 390, height: 844, dismissTo: vi.fn() }))

vi.mock('react-native', () => ({
  ...mocks['react-native'](),
  useWindowDimensions: () => ({ width: device.width, height: device.height })
}))
vi.mock('expo-router', () => {
  const base = mocks['expo-router']()
  return {
    ...base,
    useRouter: () => ({ ...base.useRouter(), dismissTo: device.dismissTo })
  }
})
vi.mock('expo-clipboard', mocks['expo-clipboard'])
vi.mock('expo-haptics', mocks['expo-haptics'])
vi.mock('expo-document-picker', mocks['expo-document-picker'])
vi.mock('@quirky/expo-two-way-audio', mocks['@quirky/expo-two-way-audio'])
vi.mock('expo-keep-awake', mocks['expo-keep-awake'])
vi.mock('expo-image-picker', mocks['expo-image-picker'])
vi.mock('expo-file-system', mocks['expo-file-system'])
vi.mock('../device-store/device-store', mocks['../device-store/device-store'])
vi.mock('lucide-react-native', mocks['lucide-react-native'])
vi.mock('react-native-safe-area-context', mocks['react-native-safe-area-context'])
vi.mock(
  '../../modules/quirky-mobile-web-shell/src',
  mocks['../../modules/quirky-mobile-web-shell/src']
)
vi.mock('../app-update/use-wall-app-update', mocks['../app-update/use-wall-app-update'])
vi.mock('../transport/host-client-hooks', mocks['../transport/host-client-hooks'])
vi.mock('./use-page-host-snapshot', mocks['./use-page-host-snapshot'])
vi.mock('./use-mobile-web-shell-session', mocks['./use-mobile-web-shell-session'])

import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { mountTreeAsync } from '../test-support/mounted-react'
import { clientFrame, createFakeRpcClient } from './bridge-host-test-fakes'
import { byName } from './mobile-web-shell-screen-test-harness'
import { MobileWebShellScreen } from './MobileWebShellScreen'

const HOST = '/h/host-1'
const DETAIL = '/h/host-1/session/wt-1'
const BOUNCE = '/h/host-1?notice=worktree-missing'
const UNFOLDED = { width: 951, height: 669 }
const COVER = { width: 466, height: 678 }
const IPAD = { width: 1180, height: 820 }
const PHONE = { width: 390, height: 844 }

const hostEntry = { key: 'entry-0', name: '[hostId]/index', params: { hostId: 'host-1' } }
const sessionEntry = {
  key: 'entry-1',
  name: '[hostId]/session/[worktreeId]',
  params: { hostId: 'host-1', worktreeId: 'wt-1' }
}

function stackOf(routes: readonly (typeof hostEntry | typeof sessionEntry)[]) {
  const hostStack = { key: 'host-stack', index: routes.length - 1, routes: [...routes] }
  return { key: 'root-stack', index: 0, routes: [{ key: 'h', name: 'h', state: hostStack }] }
}

/** The shell screen at `pathname` with a ready page, which then sends `notify` if there is one. */
async function showPage(pathname: string, notify: { name: string; href: string } | null) {
  dependencies.client = createFakeRpcClient()
  dependencies.state = harness.readyState('session-one')
  dependencies.pageRoutes = ['/h/[hostId]', '/h/[hostId]/session/[worktreeId]']
  const screen = () =>
    createElement(MobileWebShellScreen, { hostId: 'host-1', route: { pathname } })
  const tree = await mountTreeAsync(screen())
  const view = byName(tree, 'ShellViewProbe')[0]
  await act(async () => {
    view?.props.onBridgeMessage({ nativeEvent: { json: clientFrame({ type: 'ready' }) } })
    if (notify !== null) {
      view?.props.onBridgeMessage({
        nativeEvent: { json: clientFrame({ type: 'notify', ...notify }) }
      })
    }
  })
  return { tree, screen }
}

async function foldAfterPageShows(location: string | null, focused = true): Promise<void> {
  Object.assign(device, UNFOLDED)
  dependencies.ownsHostArea = true
  dependencies.screenFocused = focused
  // Unfocused means a native session was pushed over this host-route shell.
  dependencies.rootState = focused ? stackOf([hostEntry]) : stackOf([hostEntry, sessionEntry])
  const { tree, screen } = await showPage(
    HOST,
    location === null ? null : { name: 'location', href: location }
  )
  Object.assign(device, COVER)
  dependencies.ownsHostArea = false
  await act(async () => {
    tree.update(screen())
  })
}

/** A stack entry: the route's pathname and its search, as the native stack holds them. */
type Entry = string

/**
 * The native stack the screen's calls act on, with expo-router 55's semantics: `push` adds,
 * `dismissTo` pops back to the nearest entry of that route with the new params, or replaces the
 * current entry when there is none below it.
 */
function applied(stack: readonly Entry[]): Entry[] {
  const next = [...stack]
  for (const [href] of dependencies.push.mock.calls) {
    next.push(String(href))
  }
  for (const [href] of device.dismissTo.mock.calls) {
    const target = String(href)
    const route = target.split('?')[0]
    const found = next.findLastIndex((entry) => entry.split('?')[0] === route)
    if (found === -1) {
      next.splice(-1, 1, target)
    } else {
      next.splice(found, next.length - found, target)
    }
  }
  return next
}

/** The session page on screen, asking the shell for `href`. */
async function hopFromSession(viewport: { width: number; height: number }, href: string) {
  Object.assign(device, viewport)
  await showPage(DETAIL, { name: 'navigate', href })
}

afterEach(() => {
  harness.unmountRenderedScreens()
  vi.clearAllMocks()
})

beforeEach(() => {
  harness.resetScreenDependencies(dependencies)
  device.dismissTo.mockReset()
})

describe('folding while the host-area page shows a session', () => {
  it('reopens that session natively on the cover screen', async () => {
    await foldAfterPageShows(DETAIL)
    expect(dependencies.push.mock.calls).toEqual([[DETAIL]])
  })

  it('stays on the list when the page was showing the list', async () => {
    await foldAfterPageShows(HOST)
    expect(dependencies.push).not.toHaveBeenCalled()
  })

  it('leaves the stack alone from a host-route shell covered by a pushed session', async () => {
    await foldAfterPageShows(HOST, false)
    expect(dependencies.push).not.toHaveBeenCalled()
    expect(dependencies.dispatch).not.toHaveBeenCalled()
  })

  it('stays on the list for an older page that never reports where it is', async () => {
    await foldAfterPageShows(null)
    expect(dependencies.push).not.toHaveBeenCalled()
  })
})

describe('leaving a wide detail session for its host route', () => {
  it.each([
    [
      'returns to the host-area session below it, so Back does not reopen the session',
      HOST,
      [HOST, DETAIL],
      [HOST]
    ],
    [
      'carries the bounce notice to that host route, and still stacks nothing',
      BOUNCE,
      [HOST, DETAIL],
      [BOUNCE]
    ],
    [
      'lands on one host route from a cold deep link, with nothing below the session',
      BOUNCE,
      [DETAIL],
      [BOUNCE]
    ]
  ])('%s', async (_name, href, stack, expected) => {
    await hopFromSession(IPAD, href)
    expect(applied(stack)).toEqual(expected)
  })
})

describe('the same hop on a phone', () => {
  it('pushes, as it always has', async () => {
    await hopFromSession(PHONE, HOST)
    expect(device.dismissTo).not.toHaveBeenCalled()
    expect(applied([HOST, DETAIL])).toEqual([HOST, DETAIL, HOST])
  })
})
