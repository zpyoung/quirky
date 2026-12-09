import { extensionObservableNetworkUrl } from './extension-network-url'
import { expect, it } from 'vitest'
import { compileExtensionUrlPattern } from './chromium-pattern'
import {
  compileWebRequestSubscription,
  extensionMayObserveRequest,
  webRequestDelivery,
  type WebRequestDetails
} from './web-request-filter'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const request: WebRequestDetails = {
  id: 15,
  url: 'https://api.example.test/v1/target?query=one',
  initiatorOrigin: 'https://workspace.example.test',
  method: 'GET',
  resourceType: 'xhr',
  webContentsId: 10,
  timestamp: 14,
  requestHeaders: { Accept: '*/*', Authorization: 'hidden', cookie: 'hidden' },
  responseHeaders: { 'X-Check': ['one', 'two'], 'Set-Cookie': ['hidden'] }
}

it('delivers only the listener’s URL/type/window/tab selection, with per-listener sanitized headers', () => {
  const filter = {
    urls: ['https://*.example.test/v1/*'],
    types: ['xmlhttprequest'] as const,
    tabId: 10,
    windowId: 20
  }
  const base = {
    id: 1,
    event: 'webRequest.onHeadersReceived' as const,
    filter: { ...filter, types: [...filter.types] }
  }
  const headers = compileWebRequestSubscription({
    ...base,
    extra: ['extraHeaders', 'requestHeaders', 'responseHeaders']
  })
  const metadata = compileWebRequestSubscription(base)
  const url = extensionObservableNetworkUrl(request.url)
  if (!headers || !metadata || !url) {
    throw new Error('Valid fixture listener was rejected')
  }
  const delivery = webRequestDelivery(request, url, 10, 20, headers)
  expect(delivery).toMatchObject({
    type: 'xmlhttprequest',
    requestHeaders: [{ name: 'Accept', value: '*/*' }],
    responseHeaders: [
      { name: 'X-Check', value: 'one' },
      { name: 'X-Check', value: 'two' }
    ]
  })
  expect(webRequestDelivery(request, url, 10, 20, metadata)).not.toHaveProperty('requestHeaders')
  expect(webRequestDelivery(request, url, 11, 20, headers)).toBeNull()
  expect(webRequestDelivery(request, url, 10, 21, headers)).toBeNull()
  expect(
    webRequestDelivery({ ...request, resourceType: 'script' }, url, 10, 20, headers)
  ).toBeNull()
  expect(
    webRequestDelivery(request, new URL('https://api.example.test/v2/no'), 10, 20, headers)
  ).toBeNull()
})

it('requires both destination and initiating host permission for page resources', () => {
  const matcher = compileExtensionUrlPattern('https://*.example.test/*', 'host')
  if (!matcher) {
    throw new Error('Invalid host permission in fixture')
  }
  const target = new URL(request.url)
  expect(extensionMayObserveRequest(id, [matcher], request, target)).toBe(true)
  expect(
    extensionMayObserveRequest(
      id,
      [matcher],
      { ...request, initiatorOrigin: 'https://foreign.test/' },
      target
    )
  ).toBe(false)
  expect(
    extensionMayObserveRequest(id, [matcher], { ...request, initiatorOrigin: 'null' }, target)
  ).toBe(false)
  expect(
    extensionMayObserveRequest(
      id,
      [matcher],
      { ...request, initiatorOrigin: `chrome-extension://${id}` },
      target
    )
  ).toBe(true)
  expect(
    extensionObservableNetworkUrl('https://chromewebstore.google.com/detail/sensitive')
  ).toBeNull()
  expect(
    extensionObservableNetworkUrl('https://guest@chromewebstore.google.com:444/detail/sensitive')
  ).toBeNull()
  expect(extensionObservableNetworkUrl('file:///private/data')).toBeNull()
})
