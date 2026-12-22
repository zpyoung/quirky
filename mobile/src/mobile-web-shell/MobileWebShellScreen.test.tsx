import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = await vi.hoisted(async () => await import('./mobile-web-shell-screen-test-harness'))
const dependencies = vi.hoisted(() => harness.createScreenDependencies())

const { screenModuleMocks } = await vi.hoisted(
  async () => await import('./mobile-web-shell-screen-test-mocks')
)
const mocks = vi.hoisted(() => screenModuleMocks(dependencies))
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
vi.mock('expo-router', mocks['expo-router'])
vi.mock(
  '../../modules/quirky-mobile-web-shell/src',
  mocks['../../modules/quirky-mobile-web-shell/src']
)
vi.mock('../app-update/use-wall-app-update', mocks['../app-update/use-wall-app-update'])
vi.mock('../transport/host-client-hooks', mocks['../transport/host-client-hooks'])
vi.mock('./use-page-host-snapshot', mocks['./use-page-host-snapshot'])
vi.mock('./use-mobile-web-shell-session', mocks['./use-mobile-web-shell-session'])

import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { bridgeId, clientFrame, createFakeRpcClient } from './bridge-host-test-fakes'
import {
  byName,
  trackRenderedScreen,
  SCREEN_BUILD_ID as BUILD_ID,
  SCREEN_DIRECTORY as DIRECTORY,
  hostParentOf,
  readyState,
  renderScreen as mountScreen,
  textOf,
  updateScreen as reRenderScreen
} from './mobile-web-shell-screen-test-harness'
import { BRIDGE_BACK_CLAIM_NOTIFY } from './bridge/bridge-page-back'
import { BRIDGE_PAGE_PAINTED } from './bridge/bridge-page-painted'
import {
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  readBridgeHostMessage
} from './bridge/bridge-envelope'
import { MobileWebShellScreen } from './MobileWebShellScreen'
import { connectionLogStore } from '../transport/persisted-connection-log-store'
import type { MobileWebShellSessionState } from './mobile-web-shell-session-contract'
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer'

const renderScreen = (state: MobileWebShellSessionState): Promise<ReactTestRenderer> =>
  mountScreen(MobileWebShellScreen, dependencies, state)

const updateScreen = (tree: ReactTestRenderer, state: MobileWebShellSessionState): Promise<void> =>
  reRenderScreen(MobileWebShellScreen, dependencies, tree, state)

const view = (tree: ReactTestRenderer) => byName(tree, 'ShellViewProbe')[0]

const byTestID = (tree: ReactTestRenderer, testID: string) =>
  tree.root.findAll((node) => node.props.testID === testID)

const rootStyle = (tree: ReactTestRenderer): unknown =>
  tree.root.find((node) => node.props.testID === 'mobile-web-shell-ready').props.style[1]

/** Frames the page sends, delivered in one batch. */
async function fromPage(tree: ReactTestRenderer, ...frames: Record<string, unknown>[]) {
  await act(async () => {
    for (const frame of frames) {
      view(tree).props.onBridgeMessage({ nativeEvent: { json: clientFrame(frame) } })
    }
  })
}

const PAGE_READY = { type: 'ready' }

/** A ready screen with a client behind the bridge, the only case in which a host is built. */
async function renderBridged(sessionId = 'session-one') {
  dependencies.client = createFakeRpcClient()
  return await renderScreen(readyState(sessionId))
}

// Read with the page's own reader: a frame this refuses is one the page would refuse too.
function postedOfType<T extends 'init' | 'back'>(type: T) {
  return dependencies.posted.flatMap((json) => {
    const read = readBridgeHostMessage(json)
    return read.ok && read.message.type === type
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the filter above matched `type`.
        [read.message as Extract<typeof read.message, { type: T }>]
      : []
  })
}

function dismissControl(tree: ReactTestRenderer): ReactTestInstance | undefined {
  return byName(tree, 'Pressable').find(
    (node) => node.props.accessibilityLabel === 'Dismiss notice'
  )
}

async function dismissNotice(tree: ReactTestRenderer): Promise<void> {
  await act(async () => {
    dismissControl(tree)?.props.onPress()
  })
}

const fetching = (receivedBytes: number, totalBytes: number): MobileWebShellSessionState => ({
  kind: 'fetching',
  completedAssets: 0,
  totalAssets: 128,
  receivedBytes,
  totalBytes
})

const progressBar = (tree: ReactTestRenderer) => byTestID(tree, 'mobile-web-shell-progress-bar')

/** The width the bar's fill is given, which is its style's second entry. */
function fillWidthOf(tree: ReactTestRenderer): unknown {
  const bar = tree.root.find((node) => node.props.testID === 'mobile-web-shell-progress-bar')
  const [fill] = bar.findAll((node) => node !== bar && String(node.type) === 'View')
  return fill.props.style[1].width
}

afterEach(harness.unmountRenderedScreens)

beforeEach(() => {
  harness.resetScreenDependencies(dependencies)
})

describe('the hybrid shell screen', () => {
  it('renders the update wall for a bundle verdict, with no shell view', async () => {
    const tree = await renderScreen({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-unavailable' }
    })
    expect(textOf(tree)).toContain('Update Quirky on your computer')
    expect(byName(tree, 'ShellViewProbe')).toEqual([])
  })

  it('renders the refetch wall a cached generation older than the host earns', async () => {
    const tree = await renderScreen({
      kind: 'wall',
      verdict: {
        kind: 'blocked',
        reason: 'bundle-incompatible',
        side: 'mobile',
        bundleRuntimeProtocolVersion: 3,
        requiredBundleRuntimeProtocolVersion: 9
      }
    })
    expect(textOf(tree)).toContain('Refresh the mobile workspace')
  })

  it('offers Try again on a failure a retry can clear', async () => {
    const tree = await renderScreen({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: true
    })
    expect(textOf(tree)).toContain('The downloaded app could not be opened.')
    const retry = byTestID(tree, 'mobile-web-shell-retry')
    expect(retry).toHaveLength(1)
    await act(async () => {
      retry[0].props.onPress()
    })
    expect(dependencies.retry).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'offers no retry when the device cannot isolate a WebView',
      'isolation-unavailable',
      "This device's WebView is too old"
    ],
    [
      'offers no retry for a status that could not be read, since the gate is settled',
      'status-unreadable',
      "Could not read this host's status"
    ]
  ] as const)('%s', async (_name, reason, copy) => {
    const tree = await renderScreen({ kind: 'failed', reason, retriedOnce: false })
    expect(textOf(tree)).toContain(copy)
    expect(byTestID(tree, 'mobile-web-shell-retry')).toEqual([])
  })

  it('names what is missing when the host is unreachable and nothing is cached', async () => {
    expect(textOf(await renderScreen({ kind: 'offline' }))).toContain(
      'Connect to this host to download the latest app'
    )
  })

  it('shows the download as a progress bar with megabytes from the paired host', async () => {
    const tree = await renderScreen(fetching(2_020_592, 8_082_368))
    expect(textOf(tree)).toContain('Downloading the latest app')
    expect(textOf(tree)).toContain('from Host One · 2.0 of 8.1 MB')
    const bar = progressBar(tree)
    expect(bar).toHaveLength(1)
    expect(bar[0].props.accessibilityRole).toBe('progressbar')
    expect(bar[0].props.accessibilityValue).toEqual({ min: 0, max: 100, now: 25 })
    expect(fillWidthOf(tree)).toBe('25%')
    expect(byName(tree, 'ActivityIndicator')).toEqual([])
  })

  it('fills the bar to exactly what the caption counts, with no easing behind it', async () => {
    const tree = await renderScreen(fetching(2_020_592, 8_082_368))
    expect(fillWidthOf(tree)).toBe('25%')
    await updateScreen(tree, fetching(8_000_000, 8_082_368))
    expect(textOf(tree)).toContain('8.0 of 8.1 MB')
    expect(fillWidthOf(tree)).toBe(`${(8_000_000 / 8_082_368) * 100}%`)
  })

  it('caps the fill at a full bar when more bytes arrive than the total named', async () => {
    expect(fillWidthOf(await renderScreen(fetching(9_000_000, 8_082_368)))).toBe('100%')
  })

  it('reads an empty download as no progress rather than dividing by zero', async () => {
    const tree = await renderScreen({
      kind: 'fetching',
      completedAssets: 0,
      totalAssets: 0,
      receivedBytes: 0,
      totalBytes: 0
    })
    expect(progressBar(tree)[0].props.accessibilityValue).toEqual({ min: 0, max: 100, now: 0 })
    expect(fillWidthOf(tree)).toBe('0%')
    expect(textOf(tree)).toContain('0.0 of 0.0 MB')
  })

  it('hands the shell view the generation path and the session id', async () => {
    const tree = await renderScreen(readyState('session-one'))
    expect(view(tree).props.generationDirectory).toBe(DIRECTORY)
    expect(view(tree).props.sessionId).toBe('session-one')
  })

  it('opens the bridge channel on a ready session and hands it a receiver', async () => {
    const tree = await renderScreen(readyState('session-one'))
    expect(view(tree).props.bridgeEnabled).toBe(true)
    // Delivered with no client behind it: there is no host to answer, and nothing throws.
    await act(async () => {
      view(tree).props.onBridgeMessage({ nativeEvent: { json: '{"v":1,"type":"ready"}' } })
    })
  })

  it('rebuilds the view rather than updating it when the session id changes', async () => {
    const tree = await renderScreen(readyState('session-one'))
    await updateScreen(tree, readyState('session-two'))
    expect(dependencies.lifecycle).toEqual([
      'mount:session-one',
      'unmount:session-one',
      'mount:session-two'
    ])
  })

  it('forwards a failure the native view reports and drops a payload it cannot read', async () => {
    const tree = await renderScreen(readyState('session-one'))
    await act(async () => {
      view(tree).props.onLoadState({ nativeEvent: { state: 'ready' } })
      view(tree).props.onLoadState({ nativeEvent: { state: 'failed', reason: 'invented' } })
      view(tree).props.onLoadState({
        nativeEvent: { state: 'failed', reason: 'render-process-gone' }
      })
    })
    expect(dependencies.reportShellFailure.mock.calls).toEqual([['render-process-gone']])
  })

  it('starts the wait for the page when the native view says the document finished', async () => {
    const tree = await renderScreen(readyState('session-one'))
    await act(async () => {
      view(tree).props.onLoadState({ nativeEvent: { state: 'loading' } })
      view(tree).props.onLoadState({ nativeEvent: { state: 'ready' } })
      view(tree).props.onLoadState({
        nativeEvent: { state: 'failed', reason: 'document-load-failed' }
      })
    })
    expect(dependencies.reportDocumentLoaded).toHaveBeenCalledTimes(1)
    // The document that started is what drops the previous one's paint.
    expect(dependencies.reportDocumentStarted).toHaveBeenCalledTimes(1)
  })

  it('fails the session when this host could not be read from the app store', async () => {
    // Otherwise the page re-posts `ready` to a view with no host behind it for as long as it shows.
    dependencies.snapshotUnreadable = true
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const logged = () => connectionLogStore.get('host-1').map((entry) => entry.message)
    const before = logged().length
    await renderScreen(readyState('session-one'))
    expect(dependencies.reportShellFailure.mock.calls).toEqual([['host-profile-unreadable']])
    // Named in the exported log, not only as the generic failure it causes.
    expect(logged().slice(before)).toEqual(['Web shell: host profile unreadable'])
    warned.mockRestore()
  })

  it('re-reads the app store on every ask, so the next init is not the first one again', async () => {
    await fromPage(await renderBridged(), PAGE_READY, PAGE_READY)
    expect(dependencies.storageRefreshes).toBe(2)
  })

  /** One screen whose route the case moves, and the route params of every init that went out. */
  async function renderForRoute(params: Record<string, string>) {
    const element = (next: Record<string, string>) =>
      createElement(MobileWebShellScreen, {
        hostId: 'host-1',
        route: { pathname: '/h/host-1', params: next }
      })
    dependencies.state = readyState('session-one')
    const rendered: { tree: ReactTestRenderer | null } = { tree: null }
    await act(async () => {
      rendered.tree = create(element(params))
    })
    const tree = rendered.tree
    if (tree === null) {
      throw new Error('screen did not render')
    }
    trackRenderedScreen(tree)
    return {
      initRoutes: () => postedOfType('init').map((frame) => frame.route?.params),
      move: async (next: Record<string, string>) => {
        await act(async () => {
          tree.update(element(next))
        })
      },
      ready: () => fromPage(tree, PAGE_READY)
    }
  }

  it('posts one init for a route that moved, and none for a render that moved nothing', async () => {
    dependencies.client = createFakeRpcClient()
    const page = await renderForRoute({ paneKey: '' })
    await page.ready()
    expect(page.initRoutes()).toEqual([{ paneKey: '' }])
    await page.move({ paneKey: 'pane-1' })
    expect(page.initRoutes()).toEqual([{ paneKey: '' }, { paneKey: 'pane-1' }])
    await page.move({ paneKey: 'pane-1' })
    expect(page.initRoutes()).toHaveLength(2)
  })

  it('answers every ask with the route it holds then, which is how a lost frame is repaired', async () => {
    dependencies.client = createFakeRpcClient()
    dependencies.postFails = true
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const page = await renderForRoute({ paneKey: '' })
    await page.ready()
    await page.move({ paneKey: 'pane-1' })
    expect(dependencies.posted).toHaveLength(2)
    dependencies.postFails = false
    await page.ready()
    expect(page.initRoutes().at(-1)).toEqual({ paneKey: 'pane-1' })
    warned.mockRestore()
  })

  it('ends that wait on the page asking for a session', async () => {
    await fromPage(await renderBridged(), PAGE_READY)
    expect(dependencies.reportPageReady).toHaveBeenCalled()
  })

  // A host rebuilt under a new client takes the handshake from the reducer; the page never re-asks.
  it('serves a page whose session handshook before this host was built', async () => {
    const client = createFakeRpcClient()
    dependencies.client = client
    dependencies.pageReady = true
    const tree = await renderScreen(readyState('session-one'))
    await fromPage(tree, { type: 'request', id: bridgeId(1), method: 'status.get' })
    expect(client.requests.map((request) => request.method)).toEqual(['status.get'])
  })

  it('fails the session on a page fault, so a blank page becomes the failure screen', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // The `ready` first is what earns the page the `fault` grant.
    await fromPage(await renderBridged(), PAGE_READY, {
      type: 'notify',
      name: BRIDGE_FAULT_GRANT,
      error: { category: 'Error', message: 'the route threw', isRpcDeliveryUnknown: false }
    })
    expect(dependencies.reportShellFailure.mock.calls).toEqual([['document-load-failed']])
    warned.mockRestore()
    const failed = await renderScreen({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: true
    })
    expect(textOf(failed)).toContain('The downloaded app could not be opened.')
  })

  it('reports a URL nothing on this phone could open, which is the dead tap that survives', async () => {
    const failure = new Error('no activity found')
    // A rejection built per call, so none sits unhandled before the frame arrives.
    dependencies.openUrl.mockImplementation(() => Promise.reject(failure))
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fromPage(await renderBridged(), PAGE_READY, {
      type: 'notify',
      name: 'externalLink',
      url: 'mailto:someone@example.com'
    })
    expect(warned.mock.calls).toContainEqual([
      '[web-shell] could not open a URL for the page',
      { url: 'mailto:someone@example.com', error: failure }
    ])
    warned.mockRestore()
  })

  it('pops its own stack when the page hands its back button over', async () => {
    await fromPage(await renderBridged(), PAGE_READY, {
      type: 'notify',
      name: BRIDGE_NAVIGATE_BACK_NOTIFY
    })
    expect(dependencies.back).toHaveBeenCalledTimes(1)
    expect(dependencies.push).not.toHaveBeenCalled()
  })

  it('carries the page taking the device Back key up to the session', async () => {
    await fromPage(await renderBridged(), PAGE_READY, {
      type: 'notify',
      name: BRIDGE_BACK_CLAIM_NOTIFY,
      claimed: true
    })
    expect(dependencies.reportPageBackClaim).toHaveBeenCalledWith(true)
  })

  it('takes the stack swipe away while the session says the page is holding the key', async () => {
    dependencies.backClaimed = true
    await renderScreen(readyState('session-one'))
    expect(dependencies.setScreenOptions).toHaveBeenCalledWith({ gestureEnabled: false })
  })

  it('leaves the swipe alone while the page is holding nothing', async () => {
    await renderScreen(readyState('session-one'))
    expect(dependencies.setScreenOptions).toHaveBeenCalledWith({ gestureEnabled: true })
  })

  it('pops nothing when this page is the first screen on the stack, rather than dismissing it', async () => {
    dependencies.canGoBack = false
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fromPage(await renderBridged(), PAGE_READY, {
      type: 'notify',
      name: BRIDGE_NAVIGATE_BACK_NOTIFY
    })
    expect(dependencies.back).not.toHaveBeenCalled()
    // The page is told nothing either way, so the log is all a dead Back button leaves.
    expect(warned.mock.calls).toContainEqual([
      '[web-shell-bridge] did not pop the stack for a page going back',
      { why: 'nothing-to-pop' }
    ])
    warned.mockRestore()
  })

  it('shows a build id prefix and never the whole one, the cache path, or the host id', async () => {
    const text = textOf(await renderScreen(readyState('session-one')))
    expect(text).toContain(BUILD_ID.slice(0, 12))
    expect(text).toContain('4096 B')
    expect(text).toContain('811 ms')
    expect(text).not.toContain(BUILD_ID)
    expect(text).not.toContain(DIRECTORY)
    expect(text).not.toContain('host-1')
  })
})

describe('a route the page does not serve and no side can be blamed for', () => {
  it('paints the unavailable screen itself, with no view and no spinner', async () => {
    const tree = await renderScreen({ kind: 'route-unavailable' })
    expect(textOf(tree)).toContain('This workspace screen is not available on this host.')
    expect(byName(tree, 'ShellViewProbe')).toEqual([])
    expect(byName(tree, 'ActivityIndicator')).toEqual([])
  })
})

describe('the dropped-frame count on the dev facts line', () => {
  /** 500,000 bytes encodes past the frame cap, so every one of these is dropped. */
  const oversized = {
    opcode: 1 as const,
    seq: 1,
    format: 'jpeg' as const,
    metadata: {},
    image: new Uint8Array(500_000)
  }

  async function renderScreencast(): Promise<ReactTestRenderer> {
    dependencies.routeGrants = ['navigate', 'screencastBinary']
    const tree = await renderBridged()
    await fromPage(tree, PAGE_READY)
    await fromPage(tree, {
      type: 'subscribe',
      id: 'a'.repeat(22),
      method: 'browser.screencast',
      params: {},
      wantsBinary: true
    })
    return tree
  }

  async function drop(times: number): Promise<void> {
    for (let index = 0; index < times; index += 1) {
      await act(async () => {
        dependencies.client?.streams[0]?.emitBinary?.({ ...oversized, seq: index + 1 })
      })
    }
  }

  function devFactsText(tree: ReactTestRenderer): string | null {
    const line = byName(tree, 'Text').find(
      (node) => node.props.testID === 'mobile-web-shell-dev-facts'
    )
    return line === undefined ? null : String(line.props.children)
  }

  it('shows the running total and resets it when the host is rebuilt', async () => {
    const tree = await renderScreencast()
    await drop(2)
    expect(devFactsText(tree)).toContain('2 frames dropped')
    await updateScreen(tree, readyState('session-two'))
    expect(devFactsText(tree)).not.toContain('dropped')
  })

  // The line renders null in production, so state behind it would re-render the screen for nothing.
  it('renders the screen not once more per dropped frame in a production build', async () => {
    Object.assign(globalThis, { __DEV__: false })
    try {
      const tree = await renderScreencast()
      expect(devFactsText(tree)).toBeNull()
      const before = dependencies.viewRenders
      await drop(5)
      expect({ extraRenders: dependencies.viewRenders - before }).toEqual({ extraRenders: 0 })
      expect(devFactsText(tree)).toBeNull()
    } finally {
      Object.assign(globalThis, { __DEV__: true })
    }
  })
})

describe('a refused update is said beside the page, not in front of it', () => {
  async function renderRefused() {
    dependencies.updateNotice = 'update-failed'
    return await renderScreen(readyState('session-one'))
  }

  it('serves the page and says the update did not happen, promising no retry', async () => {
    const tree = await renderRefused()
    expect(byName(tree, 'ShellViewProbe')).toHaveLength(1)
    const text = textOf(tree)
    expect(text).toContain("Couldn't download the latest app from this host")
    expect(text).toContain('Showing the last version that worked')
    expect(text).not.toContain('Try again')
  })

  it('carries the notice to a reader who never arrives at the top of the page', async () => {
    const tree = await renderRefused()
    const alert = byName(tree, 'View').find((node) => node.props.accessibilityRole === 'alert')
    expect(alert).toBeDefined()
    expect(alert?.props.accessibilityLiveRegion).toBe('assertive')
  })

  it('says nothing when the generation on screen is the one the host serves', async () => {
    const tree = await renderScreen(readyState('session-one'))
    expect(dismissControl(tree)).toBeUndefined()
    expect(textOf(tree)).not.toContain("Couldn't update")
  })

  it('keeps the same document mounted when the notice is dismissed', async () => {
    const tree = await renderRefused()
    dependencies.lifecycle.length = 0
    await dismissNotice(tree)
    expect(dismissControl(tree)).toBeUndefined()
    expect(textOf(tree)).not.toContain("Couldn't update")
    expect(byName(tree, 'ShellViewProbe')).toHaveLength(1)
    expect(dependencies.lifecycle).toEqual([])
  })

  it('shows a later refusal rather than staying dismissed for the rest of the host', async () => {
    const tree = await renderRefused()
    await dismissNotice(tree)
    await updateScreen(tree, readyState('session-two'))
    expect(dismissControl(tree)).toBeDefined()
  })
})

describe('the frame under a page that has not painted', () => {
  const cover = (tree: ReactTestRenderer) => byTestID(tree, 'mobile-web-shell-cover')

  async function renderUnpainted(sessionId = 'session-a') {
    dependencies.pageFrame = 'unpainted'
    return await renderScreen(readyState(sessionId))
  }

  it('keeps the shell frame over a mounted view, with the view underneath it', async () => {
    const tree = await renderUnpainted()
    expect(cover(tree)).toHaveLength(1)
    // Over, not instead of: the document is loading the whole time the cover is up.
    expect(byName(tree, 'ShellViewProbe')).toHaveLength(1)
    expect(textOf(tree)).toContain('Opening workspace')
  })

  it('carries the same label the screen was already painting while it opened the generation', async () => {
    const opening = await renderScreen({ kind: 'activating', source: 'cache' })
    expect(textOf(opening)).toContain('Opening workspace')
    dependencies.pageFrame = 'unpainted'
    await updateScreen(opening, readyState('session-a'))
    expect(textOf(opening)).toContain('Opening workspace')
  })

  it('takes the frame down once the page reports one of its own', async () => {
    const tree = await renderUnpainted()
    dependencies.pageFrame = 'painted'
    await updateScreen(tree, readyState('session-a'))
    expect(cover(tree)).toEqual([])
  })

  it('covers the same box the view gets, which the keyboard does not shorten', async () => {
    const tree = await renderUnpainted('session-keyboard-cover')
    await act(async () => {
      dependencies.keyboardListeners.get('keyboardWillShow')?.({ endCoordinates: { height: 336 } })
    })
    expect(rootStyle(tree)).toEqual({ paddingTop: 0 })
    expect(cover(tree)).toHaveLength(1)
    expect(cover(tree)[0].props.style[0]).toMatchObject({
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0
    })
    // Both sit directly in the root, so neither has a padding of its own to disagree about.
    expect(hostParentOf(cover(tree)[0])).toBe('mobile-web-shell-ready')
    expect(hostParentOf(view(tree))).toBe('mobile-web-shell-ready')
  })

  it('hands the page report to the session', async () => {
    dependencies.pageFrame = 'unpainted'
    const tree = await renderBridged('session-a')
    await fromPage(tree, PAGE_READY)
    expect(dependencies.reportPageReady).toHaveBeenCalledTimes(1)
    await fromPage(tree, { type: 'notify', name: BRIDGE_PAGE_PAINTED })
    expect(dependencies.reportPagePainted).toHaveBeenCalledTimes(1)
  })
})

it('leaves Back to the native screen after handoff and resumes the page claim on return', async () => {
  dependencies.platform = 'android'
  dependencies.client = createFakeRpcClient()
  const state = readyState('host-area-session')
  const tree = await renderScreen(state)
  await fromPage(tree, PAGE_READY)
  await fromPage(tree, { type: 'notify', name: BRIDGE_BACK_CLAIM_NOTIFY, claimed: true })
  expect(dependencies.reportPageBackClaim).toHaveBeenCalledWith(true)
  dependencies.backClaimed = true
  await updateScreen(tree, state)

  const handler = dependencies.backHandlers.get('hardwareBackPress')
  if (!handler) {
    throw new Error('Claimed page has no Back handler')
  }
  expect(handler()).toBe(true)
  expect(postedOfType('back')).toHaveLength(1)

  await fromPage(tree, { type: 'notify', name: 'navigate', href: '/terminal-settings' })
  expect(dependencies.push).toHaveBeenCalledWith('/terminal-settings')
  dependencies.screenFocused = false
  expect(handler()).toBe(false)
  expect(postedOfType('back')).toHaveLength(1)

  dependencies.screenFocused = true
  expect(handler()).toBe(true)
  expect(postedOfType('back')).toHaveLength(2)
})

// Every page gets the whole window and pads for the bars and keyboard itself, from `init`.
describe('the insets a page is handed', () => {
  const WINDOW = { top: 44, right: 0, bottom: 8, left: 0 }

  async function openPage(sessionId: string) {
    const tree = await renderBridged(sessionId)
    await fromPage(tree, PAGE_READY)
    return tree
  }

  const initInsets = () => postedOfType('init').map((frame) => frame.safeAreaInsets ?? null)

  it('draws the view edge-to-edge and hands the page the insets it now sits under', async () => {
    const tree = await openPage('session-owned')
    expect(rootStyle(tree)).toEqual({ paddingTop: 0 })
    expect(initInsets()).toEqual([WINDOW])
  })

  it('gives the status bar strip to the update banner while it shows', async () => {
    dependencies.updateNotice = 'update-failed'
    const tree = await openPage('session-owned-banner')
    expect(rootStyle(tree)).toEqual({ paddingTop: 44 })
    expect(initInsets()).toEqual([{ ...WINDOW, top: 0 }])
    expect(dismissControl(tree)).toBeDefined()
    await dismissNotice(tree)
    expect(rootStyle(tree)).toEqual({ paddingTop: 0 })
    expect(initInsets()).toEqual([{ ...WINDOW, top: 0 }, WINDOW])
  })

  it.each(['ios', 'android'] as const)(
    'never shortens the view, and publishes show, a height change and hide (%s)',
    async (platform) => {
      dependencies.platform = platform
      const tree = await openPage(`session-overlay-${platform}`)
      const phase = platform === 'ios' ? 'Will' : 'Did'
      // Pixel_API_37: 312 up, 346 with the suggestion strip, then closed.
      for (const height of [312, 346, 0]) {
        await act(async () => {
          const name = `keyboard${phase}${height > 0 ? 'Show' : 'Hide'}`
          dependencies.keyboardListeners.get(name)?.({ endCoordinates: { height } })
        })
        expect(rootStyle(tree)).toEqual({ paddingTop: 0 })
      }
      // The bottom inset stays the window's.
      expect(
        postedOfType('init').map((frame) => ({
          keyboard: frame.keyboardInset ?? 0,
          insets: frame.safeAreaInsets
        }))
      ).toEqual([
        { keyboard: 0, insets: WINDOW },
        { keyboard: 312, insets: WINDOW },
        { keyboard: 346, insets: WINDOW },
        { keyboard: 0, insets: WINDOW }
      ])
    }
  )
})
