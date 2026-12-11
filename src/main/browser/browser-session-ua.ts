import type { Session } from 'electron'
import type { BrowserTabIdentity, UserAgentMetadata } from './browser-tab-identity'
export { cleanElectronUserAgent } from './browser-process-user-agent'
import { getBrowserProcessUserAgentIdentity } from './browser-process-user-agent'
import {
  hasBrowserExtensionHeaderDemand,
  hasBrowserSessionUserAgentDemand,
  watchBrowserSessionHeaderDemand
} from './browser-session-ua-demand'

import {
  currentUserAgent,
  setUserAgentHeader,
  stripClientHints
} from './browser-user-agent-request-headers'
import {
  googleAuthUserAgent,
  shouldUseGoogleAuthIdentity,
  teamsRequestUserAgent
} from './browser-site-user-agent'
import { reportExtensionWebRequest } from './extensions/api-runtime/web-request-observer'
import { extensionNetworkSessions } from './extensions/declarative-net-request/network-hooks'

export type BrowserSessionRequestUserAgentResolver = (args: {
  session: Session
  url: string
  referrer?: string
  resourceType?: string
  webContentsId?: number
  currentUserAgent?: string
  effectiveUserAgent?: string
}) => BrowserTabIdentity | undefined

function quoteClientHint(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`
}

function formatClientHintBrands(brands: { brand: string; version: string }[]): string {
  return brands
    .map(({ brand, version }) => `${quoteClientHint(brand)};v=${quoteClientHint(version)}`)
    .join(', ')
}

function applyUserAgentMetadataHeaders(
  headers: Record<string, string>,
  metadata: UserAgentMetadata
): void {
  const values: Record<string, string> = {
    'sec-ch-ua': formatClientHintBrands(metadata.brands),
    'sec-ch-ua-full-version-list': formatClientHintBrands(metadata.fullVersionList),
    'sec-ch-ua-full-version': quoteClientHint(metadata.fullVersion),
    'sec-ch-ua-platform': quoteClientHint(metadata.platform),
    'sec-ch-ua-platform-version': quoteClientHint(metadata.platformVersion),
    'sec-ch-ua-arch': quoteClientHint(metadata.architecture),
    'sec-ch-ua-model': quoteClientHint(metadata.model),
    'sec-ch-ua-mobile': metadata.mobile ? '?1' : '?0'
  }
  for (const key of Object.keys(headers)) {
    const lowerKey = key.toLowerCase()
    if (!lowerKey.startsWith('sec-ch-ua')) {
      continue
    }
    const value = values[lowerKey]
    if (value === undefined) {
      delete headers[key]
    } else {
      headers[key] = value
    }
  }
}

// Desktop client hints remain browser-owned. Mobile overrides carry the same metadata CDP used,
// so worker requests replace only hints Chromium already chose to emit without inventing them.
export function installBrowserSessionUserAgentPolicy(
  sess: Session,
  resolveRequestUserAgent?: BrowserSessionRequestUserAgentResolver
): () => void {
  const googleAuthUa = googleAuthUserAgent()
  const { mode, userAgent: processUa } = getBrowserProcessUserAgentIdentity()
  let rewriteUserAgent = false
  const requestHeaders = (
    details: Electron.OnBeforeSendHeadersListenerDetails
  ): Record<string, string> => {
    const googleAuth = shouldUseGoogleAuthIdentity(
      details.url,
      details.referrer ?? '',
      details.resourceType ?? ''
    )
    const headers = googleAuth
      ? details.requestHeaders
      : (extensionNetworkSessions.get(sess)?.requestHeaders(details) ?? details.requestHeaders)
    if (!rewriteUserAgent) {
      return headers
    }
    const requestUserAgent = currentUserAgent(headers)
    let effectiveUserAgent: string | undefined
    try {
      effectiveUserAgent = details.webContents?.getUserAgent()
    } catch {
      // The request can race guest teardown; the header and manager state still provide a fallback.
    }
    if (googleAuth) {
      // Chromium's own hints match the Electron UA; hints under any other UA came from an override.
      if (requestUserAgent !== googleAuthUa && requestUserAgent !== processUa) {
        stripClientHints(headers)
      }
      setUserAgentHeader(headers, googleAuthUa)
      return headers
    }
    const identity = resolveRequestUserAgent?.({
      session: sess,
      url: details.url,
      referrer: details.referrer,
      resourceType: details.resourceType,
      webContentsId: details.webContentsId,
      currentUserAgent: requestUserAgent,
      effectiveUserAgent
    })
    if (identity) {
      setUserAgentHeader(headers, identity.userAgent)
      if (identity.kind === 'mobile') {
        applyUserAgentMetadataHeaders(headers, identity.userAgentMetadata)
      }
    }
    const outgoingUserAgent = currentUserAgent(headers)
    if (outgoingUserAgent) {
      setUserAgentHeader(headers, teamsRequestUserAgent(details.url, outgoingUserAgent))
    }
    return headers
  }
  const listen = (): void =>
    sess.webRequest.onBeforeSendHeaders(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, callback) => {
        reportExtensionWebRequest(sess, 'webRequest.onBeforeSendHeaders', details)
        let response: Electron.BeforeSendResponse
        try {
          response = { requestHeaders: requestHeaders(details) }
        } catch {
          response = { cancel: true }
        }
        callback(response)
      }
    )
  let listening = false
  const refresh = (): void => {
    rewriteUserAgent = mode === 'clean' || hasBrowserSessionUserAgentDemand(sess)
    const needed = rewriteUserAgent || hasBrowserExtensionHeaderDemand(sess)
    if (needed === listening) {
      return
    }
    listening = needed
    if (needed) {
      listen()
    } else {
      sess.webRequest.onBeforeSendHeaders(null)
    }
  }
  const stopWatching = watchBrowserSessionHeaderDemand(sess, refresh)
  refresh()
  return (): void => {
    stopWatching()
    if (listening) {
      listening = false
      sess.webRequest.onBeforeSendHeaders(null)
    }
  }
}
