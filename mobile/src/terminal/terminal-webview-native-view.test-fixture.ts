import { createElement, forwardRef, useImperativeHandle } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { vi } from 'vitest'

export const nativeWebViewMethods = {
  postMessage: vi.fn<(message: string) => void>(),
  reload: vi.fn<() => void>()
}

/** Stands in for react-native-webview, handing its ref the methods above. */
export function nativeWebViewModule() {
  const WebView = forwardRef((props: Record<string, unknown>, ref) => {
    useImperativeHandle(ref, () => nativeWebViewMethods)
    return createElement('WebView', props)
  })
  return { WebView, default: WebView }
}

/** Both directions of the bridge of the mounted TerminalWebView. */
export function nativeWebViewOf(renderer: ReactTestRenderer) {
  const node = () => renderer.root.find((found) => typeof found.props.onMessage === 'function')
  const posted = (): Record<string, unknown>[] =>
    nativeWebViewMethods.postMessage.mock.calls.map(([message]) => JSON.parse(message))
  return {
    node,
    posted,
    postedTypes: () => posted().map((message) => message.type),
    notify: (payload: Record<string, unknown>) => {
      act(() => {
        node().props.onMessage({ nativeEvent: { data: JSON.stringify(payload) } })
      })
    }
  }
}
