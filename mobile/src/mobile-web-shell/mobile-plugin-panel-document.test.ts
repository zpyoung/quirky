import { Window } from 'happy-dom'
import { expect, it, vi } from 'vitest'
import {
  PANEL_ACTION_REQUEST_TYPE,
  PANEL_PUSH_TYPE
} from '../../../src/shared/plugins/plugin-panel-bridge'
import {
  allowsMobilePluginPanelNavigation,
  buildMobilePluginPanelDocument
} from './mobile-plugin-panel-document'

function documentScript(...args: Parameters<typeof buildMobilePluginPanelDocument>): string {
  const document = buildMobilePluginPanelDocument(...args)
  return document.slice(
    document.indexOf('<script>') + '<script>'.length,
    document.lastIndexOf('</script>')
  )
}

it('keeps plugin HTML in the opaque child and forwards only its panel requests', () => {
  const script = documentScript('<h1>Planner</h1>', 'phone-token', 'Planner')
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

it('tells the panel once where to go, after it loaded', async () => {
  const place = {
    slotId: 'explorer-workspace',
    projectKey: 'project:app',
    resourceId: 'context:1'
  }
  const window = new Window()
  Object.defineProperty(window, 'ReactNativeWebView', { value: { postMessage: vi.fn() } })
  try {
    window.eval(documentScript('<h1>Explorer</h1>', 'phone-token', 'Explorer', place))
    const child = window.document.querySelector('iframe')!.contentWindow!
    const told = vi.spyOn(child, 'postMessage').mockImplementation(() => {})
    expect(told).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce())
    expect(JSON.parse(JSON.stringify(told.mock.calls[0]))).toEqual([
      { type: PANEL_PUSH_TYPE, pushes: [{ kind: 'panel-slot', ...place }] },
      '*'
    ])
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
