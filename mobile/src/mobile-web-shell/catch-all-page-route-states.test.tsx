/**
 * What the catch-all paints for each state the shell settles on, over the real shell screen and the
 * real refusal. Only the session reducer is stubbed.
 */
import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileWebShellSessionState } from './mobile-web-shell-session-contract'

const harness = await vi.hoisted(async () => await import('./mobile-web-shell-screen-test-harness'))
const dependencies = vi.hoisted(() => harness.createScreenDependencies())
const { screenModuleMocks } = await vi.hoisted(
  async () => await import('./mobile-web-shell-screen-test-mocks')
)
const mocks = vi.hoisted(() => screenModuleMocks(dependencies))
const route = vi.hoisted(
  (): {
    params: Record<string, string | string[] | undefined>
    replace: (href: string) => void
  } => ({
    params: {},
    replace: vi.fn()
  })
)

vi.mock('react-native', mocks['react-native'])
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
vi.mock('expo-router', () => {
  const base = mocks['expo-router']()
  return {
    ...base,
    useLocalSearchParams: () => route.params,
    useRouter: () => ({ ...base.useRouter(), replace: route.replace })
  }
})
vi.mock(
  '../../modules/quirky-mobile-web-shell/src',
  mocks['../../modules/quirky-mobile-web-shell/src']
)
vi.mock('../app-update/use-wall-app-update', mocks['../app-update/use-wall-app-update'])
vi.mock('../transport/host-client-hooks', mocks['../transport/host-client-hooks'])
vi.mock('./use-page-host-snapshot', mocks['./use-page-host-snapshot'])
vi.mock('./use-mobile-web-shell-session', mocks['./use-mobile-web-shell-session'])

import MobileWebPageCatchAllScreen from './catch-all-page-route'
import { mountTreeAsync } from '../test-support/mounted-react'
import { byName } from './mobile-web-shell-screen-test-harness'

const UNAVAILABLE = 'This workspace screen is not available on this host.'
const BACK_LABEL = 'Back to workspaces'
/** What the same control says when there is no host to go back to. */
const ROOT_LABEL = 'Back to hosts'

async function renderRoute(state: MobileWebShellSessionState): Promise<ReactTestRenderer> {
  dependencies.state = state
  return await mountTreeAsync(createElement(MobileWebPageCatchAllScreen))
}

function backControl(tree: ReactTestRenderer, label: string = BACK_LABEL): ReactTestInstance {
  const found = byName(tree, 'Pressable').filter((node) => node.props.accessibilityLabel === label)
  expect(found.length, `one control labelled "${label}"`).toBe(1)
  return found[0]!
}

function textOf(tree: ReactTestRenderer): string {
  return byName(tree, 'Text')
    .flatMap((node) => (Array.isArray(node.children) ? node.children : []))
    .filter((child): child is string => typeof child === 'string')
    .join(' ')
}

beforeEach(() => {
  harness.resetScreenDependencies(dependencies)
  dependencies.canGoBack = false
  route.params = { hostId: 'host-1', page: ['settings'] }
  vi.mocked(route.replace).mockClear()
})

async function pressBack(tree: ReactTestRenderer, label?: string): Promise<void> {
  await act(async () => {
    backControl(tree, label).props.onPress()
  })
}

describe('the screen the catch-all paints for each shell state', () => {
  it('shows the refusal when the shell finds the page does not serve the pathname', async () => {
    const tree = await renderRoute({ kind: 'route-unavailable' })
    expect(textOf(tree)).toContain(UNAVAILABLE)
    expect(textOf(tree)).not.toContain('too old')
    expect(backControl(tree)).toBeDefined()
  })

  it('shows the same refusal, with no shell mounted, for a pathname naming no screen', async () => {
    route.params = { hostId: 'host-1', page: [] }
    const tree = await renderRoute({ kind: 'checking' })
    expect(textOf(tree)).toContain(UNAVAILABLE)
    expect(backControl(tree)).toBeDefined()
  })

  it('leaves the dead end rather than stacking it, on the encoded host route', async () => {
    await pressBack(await renderRoute({ kind: 'route-unavailable' }))
    expect(route.replace).toHaveBeenCalledWith('/h/host-1')
    expect(dependencies.push).not.toHaveBeenCalled()
  })

  // A raw `/h/a/b` would match the catch-all again with `hostId` now `a`.
  it('encodes the host id into the route it leaves on', async () => {
    for (const hostId of ['a?b', 'a#b', 'a b', 'a/b', 'a\\b']) {
      route.params = { hostId, page: ['settings'] }
      vi.mocked(route.replace).mockClear()
      await pressBack(await renderRoute({ kind: 'route-unavailable' }))
      expect(route.replace, hostId).toHaveBeenCalledWith(`/h/${encodeURIComponent(hostId)}`)
    }
  })

  // `/h/` matches the `h` layout with no child, so a press would paint nothing.
  it('goes to the app root when there is no host to go back to', async () => {
    route.params = { page: ['settings'] }
    await pressBack(await renderRoute({ kind: 'route-unavailable' }), ROOT_LABEL)
    expect(route.replace).toHaveBeenCalledWith('/')
    expect(route.replace).not.toHaveBeenCalledWith('/h/')
    expect(dependencies.push).not.toHaveBeenCalled()
  })

  // Offline means the bundle cannot be fetched, not that the screen does not exist.
  it('says the host is unreachable rather than that the screen is unavailable', async () => {
    const text = textOf(await renderRoute({ kind: 'offline' }))
    expect(text).toContain('Connect to this host to download the latest app')
    expect(text).not.toContain(UNAVAILABLE)
  })

  // Only the shell paints `Checking host`, so this proves the cases above had a shell to render.
  it('waits on the shell while the answer is still coming', async () => {
    const tree = await renderRoute({ kind: 'checking' })
    expect(textOf(tree)).toContain('Checking host')
    expect(textOf(tree)).not.toContain(UNAVAILABLE)
  })
})
