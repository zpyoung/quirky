import { z } from 'zod'
import { CHROME_WEB_STORE_ORIGIN } from '../../../../shared/browser-extensions'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import { compileExtensionUrlPattern, type ExtensionUrlMatch } from './chromium-pattern'

export const WEB_REQUEST_EVENTS = [
  'webRequest.onBeforeRequest',
  'webRequest.onBeforeSendHeaders',
  'webRequest.onSendHeaders',
  'webRequest.onHeadersReceived',
  'webRequest.onResponseStarted',
  'webRequest.onBeforeRedirect',
  'webRequest.onCompleted',
  'webRequest.onErrorOccurred'
] as const

const resourceTypes = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other'
] as const

export type ExtensionWebRequestEvent = (typeof WEB_REQUEST_EVENTS)[number]
type ResourceType = (typeof resourceTypes)[number]
export const webRequestSubscription = z.strictObject({
  id: z.number().int().nonnegative(),
  event: z.enum(WEB_REQUEST_EVENTS),
  filter: z.object({
    urls: z.array(z.string().min(1).max(2048)).min(1).max(128),
    types: z.array(z.enum(resourceTypes)).max(resourceTypes.length).optional(),
    tabId: z.number().int().min(-1).optional(),
    windowId: z.number().int().min(-1).optional()
  }),
  extra: z
    .array(z.enum(['requestHeaders', 'responseHeaders', 'extraHeaders']))
    .max(3)
    .optional()
})

type Subscription = z.infer<typeof webRequestSubscription>
type Header = { name: string; value: string }
export type WebRequestDetails = {
  id: number
  url: string
  method: string
  resourceType: string
  timestamp: number
  webContentsId?: number
  frame?: Electron.WebFrameMain | null
  initiatorOrigin?: string
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string[]>
  statusCode?: number
  statusLine?: string
  fromCache?: boolean
  ip?: string
  redirectURL?: string
  error?: string
}

const chromeNames: Readonly<Partial<Record<string, ResourceType>>> = {
  mainFrame: 'main_frame',
  subFrame: 'sub_frame',
  xhr: 'xmlhttprequest',
  cspReport: 'csp_report',
  webSocket: 'websocket',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  ping: 'ping',
  media: 'media'
}
const protectedHeaders = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'referer',
  'www-authenticate',
  'proxy-authenticate',
  'accept-language',
  'accept-encoding',
  'location',
  'content-location'
])

const storeHost = new URL(CHROME_WEB_STORE_ORIGIN).hostname
export function webRequestNetworkUrl(raw: string): URL | null {
  const url = URL.parse(raw)
  if (!url || !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    return null
  }
  const host = url.hostname.replace(/\.+$/, '')
  return host === storeHost || host === 'chrome.google.com' ? null : url
}

export function extensionMayObserveRequest(
  id: string,
  hosts: readonly ExtensionUrlMatch[],
  request: WebRequestDetails,
  url: URL
): boolean {
  if (!hosts.some((match) => match(url))) {
    return false
  }
  const origin = request.initiatorOrigin
  if (request.resourceType === 'mainFrame' || !origin || origin === `chrome-extension://${id}`) {
    return true
  }
  const initiator = webRequestNetworkUrl(origin)
  return initiator !== null && hosts.some((match) => match(initiator))
}

export function compileWebRequestSubscription(subscription: Subscription) {
  const patterns: ExtensionUrlMatch[] = []
  for (const pattern of subscription.filter.urls) {
    const compiled = compileExtensionUrlPattern(pattern, 'query')
    if (!compiled) {
      return null
    }
    patterns.push(compiled)
  }
  return {
    id: subscription.id,
    event: subscription.event,
    type: subscription.filter.types && new Set(subscription.filter.types),
    tabId: subscription.filter.tabId ?? -1,
    windowId: subscription.filter.windowId ?? -1,
    matches: (url: URL) => patterns.some((pattern) => pattern(url)),
    requestHeaders: subscription.extra?.includes('requestHeaders') === true,
    responseHeaders: subscription.extra?.includes('responseHeaders') === true
  }
}
export type CompiledWebRequestSubscription = NonNullable<
  ReturnType<typeof compileWebRequestSubscription>
>

function safeNetworkString(url: URL): string {
  if (url.username || url.password) {
    url = new URL(url)
    url.username = ''
    url.password = ''
  }
  return redactKagiSessionToken(url.href)
}

function requestHeaders(headers: Record<string, string>): Header[] {
  return Object.entries(headers).flatMap(([name, value]) =>
    protectedHeaders.has(name.toLowerCase()) ? [] : [{ name, value }]
  )
}

function responseHeaders(headers: Record<string, string[]>): Header[] {
  return Object.entries(headers).flatMap(([name, values]) =>
    protectedHeaders.has(name.toLowerCase()) ? [] : values.map((value) => ({ name, value }))
  )
}

export function webRequestDelivery(
  request: WebRequestDetails,
  url: URL,
  tabId: number,
  windowId: number,
  subscription: CompiledWebRequestSubscription
) {
  const type = chromeNames[request.resourceType] ?? 'other'
  if (
    (subscription.tabId !== -1 && subscription.tabId !== tabId) ||
    (subscription.windowId !== -1 && subscription.windowId !== windowId) ||
    (subscription.type && !subscription.type.has(type)) ||
    !subscription.matches(url)
  ) {
    return null
  }
  const frame = request.frame && !request.frame.isDestroyed() ? request.frame : null
  const parent = frame?.parent
  const redirect = request.redirectURL ? webRequestNetworkUrl(request.redirectURL) : null
  return {
    requestId: String(request.id),
    url: safeNetworkString(url),
    method: request.method,
    tabId,
    windowId,
    type,
    timeStamp: request.timestamp,
    frameId: parent && frame ? frame.frameTreeNodeId : 0,
    parentFrameId: parent ? (parent.parent ? parent.frameTreeNodeId : 0) : -1,
    ...(request.statusCode === undefined ? {} : { statusCode: request.statusCode }),
    ...(request.statusLine === undefined ? {} : { statusLine: request.statusLine }),
    ...(request.error === undefined ? {} : { error: request.error }),
    ...(request.fromCache === undefined ? {} : { fromCache: request.fromCache }),
    ...(request.ip === undefined ? {} : { ip: request.ip }),
    ...(redirect ? { redirectUrl: safeNetworkString(redirect) } : {}),
    ...(subscription.requestHeaders && request.requestHeaders
      ? { requestHeaders: requestHeaders(request.requestHeaders) }
      : {}),
    ...(subscription.responseHeaders && request.responseHeaders
      ? { responseHeaders: responseHeaders(request.responseHeaders) }
      : {})
  }
}
