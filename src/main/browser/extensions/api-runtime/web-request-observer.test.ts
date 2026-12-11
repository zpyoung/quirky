import { expect, it, vi } from 'vitest'
import {
  decideBrowserExtensionResponses,
  observeBrowserExtensionRequests
} from './web-request-observer'

it('settles response decisions once across observer and rule-owner handoffs', () => {
  const session = {}
  const order: string[] = []
  const observe = vi.fn(() => {
    order.push('observe')
    throw new Error('Synthetic observer failure')
  })
  const decide = vi.fn(() => {
    order.push('decide')
    return { cancel: true }
  })
  const finish = vi.fn()
  const requests = {
    onHeadersReceived: vi.fn(),
    onCompleted: vi.fn(),
    onErrorOccurred: vi.fn(),
    onResponseStarted: vi.fn(),
    onBeforeRedirect: vi.fn()
  }
  const stopObserving = observeBrowserExtensionRequests(session, requests, observe)
  const stopDeciding = decideBrowserExtensionResponses(session, requests, decide, finish)
  const callback = vi.fn(() => {
    order.push('callback')
  })
  const details: Electron.OnHeadersReceivedListenerDetails = {
    id: 1,
    url: 'https://site.test',
    method: 'GET',
    resourceType: 'xhr',
    referrer: '',
    timestamp: 10,
    statusCode: 200,
    statusLine: 'HTTP/1.1 200 OK'
  }
  const registered = requests.onHeadersReceived.mock.calls[0][1]
  registered(details, callback)
  expect(observe).toHaveBeenCalledWith('webRequest.onHeadersReceived', details)
  expect(order).toEqual(['observe', 'decide', 'callback'])
  expect(callback.mock.calls).toEqual([[{ cancel: true }]])
  stopObserving()
  callback.mockClear()
  registered(details, callback)
  expect(observe).toHaveBeenCalledTimes(1)
  expect(callback.mock.calls).toEqual([[{ cancel: true }]])
  expect(requests.onHeadersReceived).not.toHaveBeenCalledWith(null)

  const responseHeaders = { 'x-fixture': ['admitted'] }
  const replacement = vi
    .fn(() => ({ responseHeaders }))
    .mockImplementationOnce(() => {
      throw new Error('Synthetic response decision failure')
    })
  const stopReplacement = decideBrowserExtensionResponses(session, requests, replacement, finish)
  stopDeciding()

  callback.mockClear()
  registered(details, callback)
  expect(callback.mock.calls).toEqual([[{ cancel: true }]])

  callback.mockClear()
  registered(details, callback)
  expect(callback.mock.calls).toEqual([[{ responseHeaders }]])
  expect(requests.onHeadersReceived).toHaveBeenCalledTimes(1)

  stopReplacement()
  expect(requests.onHeadersReceived).toHaveBeenLastCalledWith(null)
})
