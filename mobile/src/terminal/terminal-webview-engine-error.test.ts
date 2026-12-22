import { createElement, createRef } from 'react'
import { Platform } from 'react-native'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { TerminalWebView } from './TerminalWebView'
import type { TerminalWebViewHandle } from './terminal-webview-contract'
import { nativeWebViewMethods, nativeWebViewOf } from './terminal-webview-native-view.test-fixture'

vi.mock('react-native-webview', async () =>
  (await import('./terminal-webview-native-view.test-fixture')).nativeWebViewModule()
)

// Mounting arms the web-ready watchdog; the suite's auto-unmount takes its timer back.
function mount(props: Record<string, unknown> = {}) {
  const onEngineError = vi.fn()
  const renderer = mountTree(createElement(TerminalWebView, { onEngineError, ...props }))
  return { onEngineError, renderer, ...nativeWebViewOf(renderer) }
}

function renderedText(renderer: ReactTestRenderer): string {
  return renderer.root
    .findAllByType('Text')
    .flatMap((node) => node.props.children)
    .join(' ')
}

const fatal = (message: string) => ({ type: 'error', fatal: true, message })

describe('TerminalWebView engine errors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders the reload overlay for fatal engine errors from the WebView', () => {
    const { onEngineError, renderer, notify } = mount()

    notify(fatal('terminal engine missing - SyntaxError - Chrome 74'))

    expect(onEngineError).toHaveBeenCalledWith('terminal engine missing - SyntaxError - Chrome 74')
    expect(renderedText(renderer)).toContain('Terminal failed to load')
    expect(renderedText(renderer)).toContain('terminal engine missing - SyntaxError - Chrome 74')
    expect(renderedText(renderer)).toContain('Reload')
  })

  it('reports non-fatal engine errors without covering a live terminal', () => {
    const { onEngineError, renderer, notify } = mount()

    notify({ type: 'error', fatal: false, message: 'terminal message failed - malformed chunk' })

    expect(onEngineError).toHaveBeenCalledWith('terminal message failed - malformed chunk')
    expect(renderedText(renderer)).not.toContain('Terminal failed to load')
  })

  it('keeps the first fatal diagnostics when later fatal reports cascade', () => {
    const { renderer, notify } = mount()

    notify(fatal('terminal engine missing - root cause'))
    notify(fatal('Terminal did not initialize - watchdog cascade'))

    expect(renderedText(renderer)).toContain('terminal engine missing - root cause')
    expect(renderedText(renderer)).not.toContain('watchdog cascade')
  })

  // A document that dies before it can post anything fires no message and no native error handler.
  it('paints the fatal overlay when web-ready never arrives', () => {
    vi.useFakeTimers()
    const { onEngineError, renderer } = mount()

    act(() => {
      vi.advanceTimersByTime(15000)
    })

    expect(onEngineError).toHaveBeenCalledWith(
      'Terminal did not initialize - no ready signal from the terminal view'
    )
    expect(renderedText(renderer)).toContain('Terminal failed to load')
  })

  it('does not fire the watchdog once web-ready has arrived', () => {
    vi.useFakeTimers()
    const { onEngineError, renderer, notify } = mount()

    notify({ type: 'web-ready' })
    act(() => {
      vi.advanceTimersByTime(60000)
    })

    expect(onEngineError).not.toHaveBeenCalled()
    expect(renderedText(renderer)).not.toContain('Terminal failed to load')
  })

  it('queues iOS foreground traffic until the current document answers its ping', () => {
    const terminalRef = createRef<TerminalWebViewHandle>()
    const onWebReady = vi.fn()
    const terminalTheme = {
      mode: 'dark',
      theme: { background: '#111111', foreground: '#eeeeee' }
    }
    const { notify, postedTypes, posted } = mount({ ref: terminalRef, onWebReady, terminalTheme })
    notify({ type: 'web-ready' })
    nativeWebViewMethods.postMessage.mockClear()

    act(() => {
      terminalRef.current?.prepareForForegroundRecovery()
      terminalRef.current?.write('queued output')
    })

    const ping = posted()[0]
    expect(postedTypes()).toEqual(['ping'])
    notify({ type: 'pong', pingId: Number(ping?.id) + 1 })
    expect(postedTypes()).toEqual(['ping'])

    notify({ type: 'pong', pingId: ping?.id })
    expect(postedTypes()).toEqual(['ping', 'set-interaction-active', 'set-theme', 'write'])
    expect(posted()[1]).toMatchObject({ type: 'set-interaction-active', active: true })
    expect(onWebReady).toHaveBeenCalledTimes(1)
  })

  it('keeps Android foreground traffic on the existing ready document', () => {
    const terminalRef = createRef<TerminalWebViewHandle>()
    const { notify, postedTypes } = mount({ ref: terminalRef })
    notify({ type: 'web-ready' })
    nativeWebViewMethods.postMessage.mockClear()
    const mutablePlatform = Platform as { OS: string }
    mutablePlatform.OS = 'android'
    try {
      act(() => {
        terminalRef.current?.prepareForForegroundRecovery()
        terminalRef.current?.write('android output')
      })
      expect(postedTypes()).toEqual(['write'])
    } finally {
      mutablePlatform.OS = 'ios'
    }
  })

  it('reloads a terminated iOS content process and restores theme on readiness', () => {
    const terminalRef = createRef<TerminalWebViewHandle>()
    const { onEngineError, notify, node, posted, postedTypes } = mount({
      ref: terminalRef,
      interactionActive: false,
      terminalTheme: {
        mode: 'light',
        theme: { background: '#ffffff', foreground: '#111111' }
      }
    })
    notify({ type: 'web-ready' })
    nativeWebViewMethods.postMessage.mockClear()
    const webView = node()

    act(() => {
      webView.props.onContentProcessDidTerminate({ nativeEvent: {} })
      terminalRef.current?.write('after termination')
    })

    expect(nativeWebViewMethods.reload).toHaveBeenCalledTimes(1)
    expect(nativeWebViewMethods.postMessage).not.toHaveBeenCalled()
    expect(onEngineError).not.toHaveBeenCalled()

    notify({ type: 'web-ready' })
    expect(postedTypes()).toEqual(['set-interaction-active', 'set-theme', 'write'])
    expect(posted()[0]).toMatchObject({ type: 'set-interaction-active', active: false })
  })
})
