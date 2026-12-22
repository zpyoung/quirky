import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { TerminalWebView } from './TerminalWebView'
import { nativeWebViewOf } from './terminal-webview-native-view.test-fixture'

vi.mock('react-native-webview', async () =>
  (await import('./terminal-webview-native-view.test-fixture')).nativeWebViewModule()
)

describe('TerminalWebView query reply routing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('routes only complete terminal query replies to native', () => {
    const onTerminalQueryReply = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = nativeWebViewOf(
      mountTree(createElement(TerminalWebView, { onTerminalQueryReply }))
    )

    view.notify({ type: 'terminal-data', bytes: '\x1b[3;4R' })
    view.notify({ type: 'terminal-data', bytes: 'a' })
    view.notify({ type: 'terminal-data', bytes: '\x1b[A' })

    expect(onTerminalQueryReply).toHaveBeenCalledTimes(1)
    expect(onTerminalQueryReply).toHaveBeenCalledWith('\x1b[3;4R')
  })
})
