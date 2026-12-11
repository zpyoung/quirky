/**
 * The pane's dialog card against a host that answers the way Chromium does.
 *
 * Measured on Chromium 1217, 2026-09-20: a page that opens a dialog runs nothing else until the
 * dialog is answered, and `Page.javascriptDialogClosed` is what says it was. So the card is the
 * page's block, not a local overlay — closing it on the press reports an answer the page never
 * got, and hides a page that is still waiting.
 */
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY } from '../../../src/shared/browser-runtime-capabilities'
import { HostStatusGatesContext } from '../components/host-protocol-gates-context'
import { createBridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { createFakeRpcClient, rpcSuccess } from '../mobile-web-shell/bridge-host-test-fakes'
import { MobileBrowserPane, type MobileBrowserTab } from './MobileBrowserPane'

vi.mock('./use-browser-binary-screencast-grant', () => ({
  useBrowserBinaryScreencastGrant: vi.fn(() => true)
}))

vi.mock('./MobileBrowserLoadProgress', () => ({ MobileBrowserLoadProgress: () => null }))
vi.mock('./MobileBrowserOptionsMenu', () => ({ MobileBrowserOptionsMenu: () => null }))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Image: 'Image',
  PanResponder: { create: () => ({ panHandlers: {} }) },
  PixelRatio: { get: () => 2 },
  Platform: { OS: 'android' },
  Pressable: 'Pressable',
  StyleSheet: {
    absoluteFillObject: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    create: (styles: unknown) => styles
  },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))

vi.mock('lucide-react-native', () => ({
  ArrowUp: 'ArrowUp',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Ellipsis: 'Ellipsis',
  Keyboard: 'Keyboard',
  Monitor: 'Monitor',
  RefreshCw: 'RefreshCw',
  Smartphone: 'Smartphone',
  X: 'X'
}))

const TAB: MobileBrowserTab = {
  type: 'browser',
  id: 'tab-1',
  title: 'Dialogs',
  browserWorkspaceId: 'bw-1',
  browserPageId: 'page-1',
  url: 'https://dialogs.example/',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: true
}

/**
 * A page that runs `alert('first')` and then `confirm('second')`, stopped at each one.
 *
 * `answer` is the only thing that moves it, which is the property the product has to hold: the
 * card may not clear until this has run.
 */
function createBlockedPage(emit: (event: unknown) => void) {
  let step = 0
  let confirmValue: boolean | null = null
  const run = (): void => {
    step += 1
    if (step === 1) {
      emit({ type: 'dialog', dialogType: 'alert', message: 'first' })
    } else if (step === 2) {
      emit({ type: 'dialog', dialogType: 'confirm', message: 'second' })
    }
  }
  return {
    start: run,
    answer: (accept: boolean): void => {
      if (step === 2) {
        confirmValue = accept
      }
      emit({ type: 'dialogClosed' })
      run()
    },
    confirmValue: (): boolean | null => confirmValue
  }
}

/** Host components are strings under the react-native double, which `findAllByType` will not take. */
function nodesOfType(root: ReactTestInstance, type: string): ReactTestInstance[] {
  return root.findAll((node) => node.type === type)
}

function cardMessages(renderer: ReactTestRenderer): string[] {
  return nodesOfType(renderer.root, 'Text')
    .map((node) => node.props.children)
    .filter((child): child is string => typeof child === 'string')
}

function findButton(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const button = nodesOfType(renderer.root, 'Pressable').find((node) =>
    nodesOfType(node, 'Text').some((text) => text.props.children === label)
  )
  if (!button) {
    throw new Error(`no ${label} button on screen`)
  }
  return button
}

function pressButton(renderer: ReactTestRenderer, label: string): void {
  const button = findButton(renderer, label)
  act(() => {
    button.props.onPress()
  })
}

async function openPaneOverTheBridge(
  hostCapabilities: string[] = [],
  dialogProtocol = 'desktop-legacy'
) {
  const rpc = createFakeRpcClient()
  const pair = createBridgePortPair({ rpc, routeGrants: ['screencastBinary'] })
  await pair.flush()
  let renderer!: ReactTestRenderer
  await act(async () => {
    const pane = createElement(MobileBrowserPane, {
      client: pair.client,
      worktreeId: 'worktree-1',
      tab: TAB,
      screencastSupported: true,
      keyboardLift: 0,
      bottomInset: 0,
      onToast: () => {}
    })
    renderer = create(
      createElement(
        HostStatusGatesContext.Provider,
        {
          value: {
            hostCapabilities,
            floatingWorkspaceEnabled: false,
            desktopAppVersion: null,
            compatVerdict: { kind: 'ok' },
            hostProtocolWindow: {
              protocolVersion: undefined,
              minCompatibleMobileVersion: undefined
            },
            statusPending: false,
            statusReadable: true
          }
        },
        pane
      ),
      { createNodeMock: () => ({ setNativeProps: () => {} }) }
    )
    await Promise.resolve()
  })
  const viewport = nodesOfType(renderer.root, 'View').find(
    (node) => typeof node.props.onLayout === 'function'
  )
  act(() => {
    viewport?.props.onLayout({ nativeEvent: { layout: { width: 402, height: 593 } } })
  })
  await pair.flush()
  const stream = rpc.streams.find((entry) => entry.method === 'browser.screencast')
  if (!stream) {
    throw new Error('the pane did not subscribe to browser.screencast through the bridge')
  }
  await act(async () => {
    stream.emit({ type: 'ready', subscriptionId: 'current-stream', dialogProtocol })
    await pair.flush()
  })
  const page = createBlockedPage((event) => {
    stream.emit(event)
  })
  const flush = async (): Promise<void> => {
    await act(async () => {
      await pair.flush()
    })
  }
  /** Settles the dialog reply the pane sent, the way a host that reached the stream would. */
  const answerFromTheHost = async (accept: boolean): Promise<void> => {
    const request = rpc.requests.at(-1)
    if (!request || !request.method.startsWith('browser.dialog')) {
      throw new Error(`the pane's last request was ${request?.method ?? 'nothing'}`)
    }
    await act(async () => {
      request.resolve(rpcSuccess(`req-${rpc.requests.length}`, {}))
      page.answer(accept)
      await pair.flush()
    })
  }
  return { answerFromTheHost, flush, page, renderer, rpc, stream }
}

describe('the pane keeps its dialog card until the page is unblocked', () => {
  it('ignores unscoped and stale native dialog events and replies to the exact request', async () => {
    const pane = await openPaneOverTheBridge([], 'offscreen-v1')
    const receipt = { subscriptionId: 'current-stream', requestId: 'exact-native-request' }
    try {
      await act(async () => {
        pane.stream.emit({ type: 'dialog', dialogType: 'confirm', message: 'Unscoped' })
        pane.stream.emit({
          type: 'dialog',
          dialogType: 'confirm',
          message: 'Wrong stream',
          receipt: { ...receipt, subscriptionId: 'retired-stream' }
        })
        pane.stream.emit({
          type: 'dialog',
          dialogType: 'confirm',
          message: 'Current dialog',
          receipt
        })
        pane.stream.emit({
          type: 'dialogClosed',
          receipt: { ...receipt, requestId: 'old-request' }
        })
        await pane.flush()
      })
      expect(cardMessages(pane.renderer)).toContain('Current dialog')
      expect(cardMessages(pane.renderer)).not.toContain('Unscoped')
      expect(cardMessages(pane.renderer)).not.toContain('Wrong stream')
      pressButton(pane.renderer, 'OK')
      await pane.flush()
      const request = pane.rpc.requests.at(-1)
      expect(request?.args.slice(0, 2)).toEqual([
        'browser.pagePromptAnswer',
        { ...receipt, answer: { accept: true, promptText: '' } }
      ])
      await act(async () => {
        request?.resolve(rpcSuccess('req-1', { result: 'answered' }))
        pane.stream.emit({ type: 'dialogClosed', receipt })
        await pane.flush()
      })
      expect(cardMessages(pane.renderer)).not.toContain('Current dialog')
    } finally {
      act(() => pane.renderer.unmount())
    }
  })

  it('answers a streamed permission prompt by request ID', async () => {
    const pane = await openPaneOverTheBridge([BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY])
    try {
      const requestId = 'permission-1'
      expect(pane.stream.params).toMatchObject({ pagePrompts: 1 })
      await act(async () => {
        pane.stream.emit({
          type: 'pagePrompt',
          request: {
            requestId,
            kind: 'site-permission',
            details: { origin: 'https://example.test', permissions: ['camera'] }
          }
        })
        await pane.flush()
      })
      expect(cardMessages(pane.renderer)).toContain('Use the camera')
      pressButton(pane.renderer, 'Allow')
      await pane.flush()
      const request = pane.rpc.requests.at(-1)
      expect(request?.args.slice(0, 2)).toEqual([
        'browser.pagePromptAnswer',
        { requestId, answer: 'allow' }
      ])
      await act(async () => {
        request?.resolve(rpcSuccess('req-1', { result: 'answered' }))
        await pane.flush()
      })
      expect(cardMessages(pane.renderer)).not.toContain('Use the camera')
    } finally {
      act(() => pane.renderer.unmount())
    }
  })

  it('sends an edited prompt response to the page through the bridge', async () => {
    const pane = await openPaneOverTheBridge()
    try {
      expect(pane.stream.params).not.toHaveProperty('pagePrompts')
      await act(async () => {
        pane.stream.emit({
          type: 'dialog',
          dialogType: 'prompt',
          message: 'Name?',
          defaultPromptText: 'default'
        })
        await pane.flush()
      })
      const input = nodesOfType(pane.renderer.root, 'TextInput').find(
        (node) => node.props.accessibilityLabel === 'Prompt response'
      )
      expect(input?.props.value).toBe('default')
      act(() => input?.props.onChangeText('phone'))
      pressButton(pane.renderer, 'OK')
      await pane.flush()
      const request = pane.rpc.requests.at(-1)
      expect(request?.method).toBe('browser.dialogAccept')
      expect(request?.args[1]).toMatchObject({ text: 'phone' })
      await pane.answerFromTheHost(true)
    } finally {
      act(() => pane.renderer.unmount())
    }
  })

  it('raises the second dialog and answers the confirm with OK', async () => {
    const pane = await openPaneOverTheBridge()
    await act(async () => {
      pane.page.start()
      await pane.flush()
    })
    expect(cardMessages(pane.renderer)).toContain('first')

    pressButton(pane.renderer, 'OK')
    await pane.flush()
    // The host has the reply and has not answered the page. The alert is still up on the page,
    // so it is still up here.
    expect(cardMessages(pane.renderer)).toContain('first')

    await pane.answerFromTheHost(true)
    // The page moved on, so the card did too: the confirm, with a Cancel beside the OK.
    expect(cardMessages(pane.renderer)).toContain('second')
    expect(cardMessages(pane.renderer)).not.toContain('first')
    expect(cardMessages(pane.renderer)).toContain('Cancel')

    pressButton(pane.renderer, 'OK')
    await pane.flush()
    await pane.answerFromTheHost(true)
    expect(pane.page.confirmValue()).toBe(true)
    expect(cardMessages(pane.renderer)).not.toContain('second')
  })

  it('keeps the card pressable and says so when the answer does not reach the page', async () => {
    const pane = await openPaneOverTheBridge()
    await act(async () => {
      pane.page.start()
      await pane.flush()
    })
    expect(cardMessages(pane.renderer)).toContain('first')

    pressButton(pane.renderer, 'OK')
    await pane.flush()
    const refused = pane.rpc.requests.at(-1)
    await act(async () => {
      refused?.reject(new Error('the host refused'))
      await pane.flush()
    })

    // The page never took the answer, so the alert is still up and the card says why.
    expect(cardMessages(pane.renderer)).toContain('first')
    expect(cardMessages(pane.renderer)).toContain('That answer did not reach the page.')

    // And the button still works: the retry reaches the host, which answers, and the page moves on.
    pressButton(pane.renderer, 'OK')
    await pane.flush()
    await pane.answerFromTheHost(true)
    expect(cardMessages(pane.renderer)).toContain('second')
    expect(cardMessages(pane.renderer)).not.toContain('That answer did not reach the page.')
  })

  it('kills the card buttons while an answer is in flight, so a double tap sends one', async () => {
    const pane = await openPaneOverTheBridge()
    await act(async () => {
      pane.page.start()
      await pane.flush()
    })

    pressButton(pane.renderer, 'OK')
    await pane.flush()
    const inFlight = pane.rpc.requests.length
    // The host takes one answer per dialog: a second would be refused, or would settle the page's
    // next dialog unseen. The button is what stops the second tap from ever being sent.
    expect(findButton(pane.renderer, 'OK').props.disabled).toBe(true)

    await pane.answerFromTheHost(true)
    expect(pane.rpc.requests.length).toBe(inFlight)
    // The next dialog arrives with live buttons of its own.
    expect(cardMessages(pane.renderer)).toContain('second')
    expect(findButton(pane.renderer, 'OK').props.disabled).toBe(false)
    expect(findButton(pane.renderer, 'Cancel').props.disabled).toBe(false)
  })

  it('stamps the failure on the dialog that was answered, never on the one that replaced it', async () => {
    const pane = await openPaneOverTheBridge()
    await act(async () => {
      pane.page.start()
      await pane.flush()
    })
    expect(cardMessages(pane.renderer)).toContain('first')

    pressButton(pane.renderer, 'OK')
    await pane.flush()
    const answeringFirst = pane.rpc.requests.at(-1)

    // The page moves on without the pane hearing about it: the alert was settled and the confirm
    // raised, but the reply to that first answer is still out there.
    await act(async () => {
      pane.page.answer(true)
      await pane.flush()
    })
    expect(cardMessages(pane.renderer)).toContain('second')

    // Now it times out. It belongs to the alert, which is gone, so the confirm must not wear it.
    await act(async () => {
      answeringFirst?.reject(new Error('timed out after 5000ms'))
      await pane.flush()
    })

    expect(cardMessages(pane.renderer)).toContain('second')
    expect(cardMessages(pane.renderer)).not.toContain('That answer did not reach the page.')
    expect(findButton(pane.renderer, 'OK').props.disabled).toBe(false)
    expect(findButton(pane.renderer, 'Cancel').props.disabled).toBe(false)
  })

  it('answers the confirm with Cancel', async () => {
    const pane = await openPaneOverTheBridge()
    await act(async () => {
      pane.page.start()
      await pane.flush()
    })
    pressButton(pane.renderer, 'OK')
    await pane.flush()
    await pane.answerFromTheHost(true)

    pressButton(pane.renderer, 'Cancel')
    await pane.flush()
    expect(pane.rpc.requests.at(-1)?.method).toBe('browser.dialogDismiss')
    await pane.answerFromTheHost(false)
    expect(pane.page.confirmValue()).toBe(false)
    expect(cardMessages(pane.renderer)).not.toContain('second')
  })
})
