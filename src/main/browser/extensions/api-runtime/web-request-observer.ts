import { setBrowserExtensionHeaderDemand } from '../../browser-session-ua-demand'
import type { ExtensionWebRequestEvent, WebRequestDetails } from './web-request-filter'

export type ExtensionResponseHooks = Pick<
  Electron.WebRequest,
  'onHeadersReceived' | 'onCompleted' | 'onErrorOccurred'
>
export type ExtensionWebRequestNative = ExtensionResponseHooks &
  Pick<Electron.WebRequest, 'onResponseStarted' | 'onBeforeRedirect'>
type Observe = (event: ExtensionWebRequestEvent, request: WebRequestDetails) => void

type Hooks = {
  observe?: Observe
  decideHeaders?: (
    details: Electron.OnHeadersReceivedListenerDetails
  ) => Electron.HeadersReceivedResponse
  finished?: (id: number) => void
  observing: boolean
  ownsResponseHooks: boolean
}
const owners = new WeakMap<object, Hooks>()
const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }

export function reportExtensionWebRequest(
  session: object,
  event: ExtensionWebRequestEvent,
  request: WebRequestDetails
): void {
  const observe = owners.get(session)?.observe
  if (observe) {
    try {
      observe(event, request)
    } catch {
      // A destroyed guest or a subscriber failure must not leave a native network callback open.
    }
  }
}

function hooksFor(session: object): Hooks {
  const current = owners.get(session)
  if (current) {
    return current
  }
  const hooks = { observing: false, ownsResponseHooks: false }
  owners.set(session, hooks)
  return hooks
}

function updateResponseHooks(session: object, request: ExtensionResponseHooks, hooks: Hooks): void {
  const needed = Boolean(hooks.observe || hooks.decideHeaders || hooks.finished)
  if (needed === hooks.ownsResponseHooks) {
    return
  }
  hooks.ownsResponseHooks = needed
  if (!needed) {
    request.onHeadersReceived(null)
    request.onCompleted(null)
    request.onErrorOccurred(null)
    return
  }
  request.onHeadersReceived(filter, (details, callback) => {
    reportExtensionWebRequest(session, 'webRequest.onHeadersReceived', details)
    let response: Electron.HeadersReceivedResponse
    try {
      response = hooks.decideHeaders?.(details) ?? {}
    } catch {
      response = { cancel: true }
    }
    callback(response)
  })
  request.onCompleted(filter, (details) => {
    hooks.finished?.(details.id)
    reportExtensionWebRequest(session, 'webRequest.onCompleted', details)
  })
  request.onErrorOccurred(filter, (details) => {
    hooks.finished?.(details.id)
    reportExtensionWebRequest(session, 'webRequest.onErrorOccurred', details)
  })
}

export function observeBrowserExtensionRequests(
  session: object,
  request: ExtensionWebRequestNative,
  observer: Observe
): () => void {
  const hooks = hooksFor(session)
  hooks.observe = observer
  setBrowserExtensionHeaderDemand(session, 'observer', true)
  updateResponseHooks(session, request, hooks)
  if (!hooks.observing) {
    hooks.observing = true
    request.onBeforeRedirect(filter, (details) =>
      reportExtensionWebRequest(session, 'webRequest.onBeforeRedirect', details)
    )
    request.onResponseStarted(filter, (details) =>
      reportExtensionWebRequest(session, 'webRequest.onResponseStarted', details)
    )
  }
  return () => {
    if (hooks.observe !== observer) {
      return
    }
    hooks.observe = undefined
    hooks.observing = false
    setBrowserExtensionHeaderDemand(session, 'observer', false)
    request.onBeforeRedirect(null)
    request.onResponseStarted(null)
    updateResponseHooks(session, request, hooks)
  }
}

export function decideBrowserExtensionResponses(
  session: object,
  request: ExtensionResponseHooks,
  decideHeaders: NonNullable<Hooks['decideHeaders']>,
  finished: NonNullable<Hooks['finished']>
): () => void {
  const hooks = hooksFor(session)
  hooks.decideHeaders = decideHeaders
  hooks.finished = finished
  updateResponseHooks(session, request, hooks)
  return () => {
    if (hooks.decideHeaders === decideHeaders) {
      hooks.decideHeaders = undefined
      hooks.finished = undefined
      updateResponseHooks(session, request, hooks)
    }
  }
}
