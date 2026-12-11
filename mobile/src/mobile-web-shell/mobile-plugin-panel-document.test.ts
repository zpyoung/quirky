import { Window } from 'happy-dom'
import { expect, it, vi } from 'vitest'
import { PANEL_ACTION_REQUEST_TYPE } from '../../../src/shared/plugins/plugin-panel-bridge'
import {
  allowsMobilePluginPanelNavigation,
  buildMobilePluginPanelDocument
} from './mobile-plugin-panel-document'

it('keeps plugin HTML in the opaque child and forwards only its panel requests', () => {
  const document = buildMobilePluginPanelDocument('<h1>Planner</h1>', 'phone-token', 'Planner')
  const script = document.slice(
    document.indexOf('<script>') + '<script>'.length,
    document.lastIndexOf('</script>')
  )
  const window = new Window()
  const postMessage = vi.fn()
  Object.defineProperty(window, 'ReactNativeWebView', { value: { postMessage } })
  try {
    window.eval(script)
    const frame = window.document.querySelector('iframe')
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(frame?.srcdoc).toContain('<h1>Planner</h1>')
    expect(window.document.querySelector('h1')).toBeNull()
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: {
          type: PANEL_ACTION_REQUEST_TYPE,
          requestId: 'check',
          action: 'service.fetch',
          params: { serviceId: 'planner', path: '/' }
        }
      })
    )
    expect(postMessage).not.toHaveBeenCalled()
  } finally {
    void window.close()
  }
})

it('permits only the native shell document and its child, not preview or external navigations', () => {
  expect(allowsMobilePluginPanelNavigation('about:blank', true)).toBe(true)
  expect(allowsMobilePluginPanelNavigation('about:srcdoc', false)).toBe(true)
  expect(allowsMobilePluginPanelNavigation('about:srcdoc', true)).toBe(false)
  expect(allowsMobilePluginPanelNavigation('https://example.test/', false)).toBe(false)
})
