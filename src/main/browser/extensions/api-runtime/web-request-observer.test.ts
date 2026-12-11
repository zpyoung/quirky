import { expect, it, vi } from 'vitest'
import {
  decideBrowserExtensionResponses,
  observeBrowserExtensionRequests,
  reportExtensionWebRequest
} from './web-request-observer'

it('keeps the network rule callback installed after the API observer leaves', () => {
  const session = {}
  const observe = vi.fn()
  const decide = vi.fn(() => ({ cancel: true }))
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
  const callback = vi.fn()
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
  expect(callback).toHaveBeenLastCalledWith({ cancel: true })
  stopObserving()
  reportExtensionWebRequest({}, 'webRequest.onBeforeRequest', details)
  registered(details, callback)
  expect(observe).toHaveBeenCalledTimes(1)
  expect(callback).toHaveBeenLastCalledWith({ cancel: true })
  expect(requests.onHeadersReceived).not.toHaveBeenCalledWith(null)
  decide.mockImplementationOnce(() => {
    throw new Error('Response rule could not be decided')
  })
  callback.mockClear()
  registered(details, callback)
  expect(callback.mock.calls).toEqual([[{ cancel: true }]])
  stopDeciding()
  expect(requests.onHeadersReceived).toHaveBeenLastCalledWith(null)
})
