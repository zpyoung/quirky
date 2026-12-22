import { Buffer } from 'node:buffer'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  BrowserScreencastOpcode,
  type BrowserScreencastFrame
} from '../transport/browser-screencast-protocol'
import { rpcTestClient } from '../test-support/rpc-test-client'
import { browserPaneTab } from './browser-pane-tab.test-fixture'
import { MobileBrowserPane } from './MobileBrowserPane'
import { useBrowserBinaryScreencastGrant } from './use-browser-binary-screencast-grant'

// Native always grants; mocked so the refusal is reachable.
vi.mock('./use-browser-binary-screencast-grant', () => ({
  useBrowserBinaryScreencastGrant: vi.fn(() => true)
}))

vi.mock('./MobileBrowserLoadProgress', () => ({ MobileBrowserLoadProgress: () => null }))
vi.mock('./MobileBrowserOptionsMenu', () => ({ MobileBrowserOptionsMenu: () => null }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Platform: { OS: 'android' }
  })
)

type Subscription = {
  listener: (payload: unknown) => void
  onBinaryFrame?: (frame: BrowserScreencastFrame) => void
}

let pageCounter = 0

function makeFrame(): BrowserScreencastFrame {
  return {
    opcode: BrowserScreencastOpcode.Frame,
    seq: 1,
    format: 'jpeg',
    metadata: { deviceWidth: 360, deviceHeight: 640, pageScaleFactor: 1 },
    image: new TextEncoder().encode('frame')
  }
}

function spinnerCount(renderer: ReactTestRenderer): number {
  return renderer.root.findAllByType('ActivityIndicator').length
}

async function renderPane(): Promise<{
  renderer: ReactTestRenderer
  stream: Subscription | undefined
  subscriptions: Subscription[]
}> {
  pageCounter += 1
  const subscriptions: Subscription[] = []
  const client = rpcTestClient([])
  client.subscribe.mockImplementation((_method, _params, listener, options) => {
    subscriptions.push({ listener, onBinaryFrame: options?.onBinaryFrame })
    return () => {}
  })

  const tab = browserPaneTab({ id: `tab-${pageCounter}`, browserPageId: `page-${pageCounter}` })

  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(
      createElement(MobileBrowserPane, {
        client,
        // a unique worktree id keeps each test on a cold module-level frame cache.
        worktreeId: `wt-${pageCounter}`,
        tab,
        screencastSupported: true,
        keyboardLift: 0,
        bottomInset: 0,
        onToast: () => {}
      }),
      { createNodeMock: () => ({ setNativeProps: () => {} }) }
    )
    await Promise.resolve()
  })
  const mounted = renderer
  const viewport = mounted.root
    .findAllByType('View')
    .find((node) => typeof node.props.onLayout === 'function')
  if (!viewport) {
    throw new Error('Viewport with onLayout not found')
  }
  act(() => {
    viewport.props.onLayout({ nativeEvent: { layout: { width: 360, height: 640 } } })
  })
  return { renderer: mounted, stream: subscriptions[0], subscriptions }
}

async function renderStreamingPane() {
  const { renderer, stream } = await renderPane()
  if (!stream) {
    throw new Error('browser.screencast subscription not created')
  }
  act(() => {
    stream.listener({ type: 'ready', tab: { url: 'https://dashboard.example' } })
  })
  return { renderer, stream }
}

function errorMessages(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAllByType('Text')
    .flatMap((node) => (typeof node.props.children === 'string' ? [node.props.children] : []))
}

describe('MobileBrowserPane with a stream that reports ready but sends no frames', () => {
  // a host that stops painting still reports `ready`
  it('keeps showing the loading indicator instead of an empty black pane', async () => {
    const { renderer } = await renderStreamingPane()

    expect(spinnerCount(renderer)).toBeGreaterThan(0)
  })

  it('clears the indicator once real pixels arrive', async () => {
    const { renderer, stream } = await renderStreamingPane()

    act(() => {
      stream.onBinaryFrame?.(makeFrame())
    })

    expect(spinnerCount(renderer)).toBe(0)
    const source = renderer.root
      .findAllByType('Image')
      .map((image) => (image.props.source as { uri?: string } | null)?.uri)
      .find((uri) => typeof uri === 'string')
    expect(source).toContain(Buffer.from(makeFrame().image).toString('base64'))
  })
})

describe('MobileBrowserPane against a shell with no binary screencast lane', () => {
  // Subscribing anyway would leave the pane waiting on a stream that can never produce a frame.
  it('never subscribes, and says so with the stream-error state it already has', async () => {
    vi.mocked(useBrowserBinaryScreencastGrant).mockReturnValue(false)
    try {
      const { renderer, subscriptions } = await renderPane()

      expect(subscriptions).toEqual([])
      expect(errorMessages(renderer)).toContain(
        'Update the Quirky app to stream browser tabs here.'
      )
    } finally {
      vi.mocked(useBrowserBinaryScreencastGrant).mockReturnValue(true)
    }
  })

  it('subscribes when the shell names it, which is the control for the case above', async () => {
    const { renderer, subscriptions } = await renderPane()

    expect(subscriptions).toHaveLength(1)
    expect(errorMessages(renderer)).not.toContain(
      'Update the Quirky app to stream browser tabs here.'
    )
  })
})
