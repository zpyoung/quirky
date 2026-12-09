import { createHash } from 'node:crypto'
import { net, session, type Session } from 'electron'
import type { MainHttpClient } from '../network/http-client'
import { hasElectronProxyCredentialsForSession } from '../network/electron-proxy-credentials'
import {
  applyProxySettingsToSession,
  getProxySessionApplicationReadiness
} from '../network/proxy-settings'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { fetchWithProxyLogin } from './electron-proxy-login-fetch'
import type { NetworkProxySettings } from '../../shared/network-proxy'

function isHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

async function hasConfiguredProxyCredentials(
  proxySession: Session,
  signal: AbortSignal | undefined
): Promise<boolean> {
  // Credentials are installed while a proxy policy applies; a cold request must wait for it.
  const readiness = getProxySessionApplicationReadiness(proxySession)
  if (readiness !== true && !(await waitForPromiseWithSignal(Promise.resolve(readiness), signal))) {
    return false
  }
  return hasElectronProxyCredentialsForSession(proxySession)
}

async function fetchFromDefaultSession(url: string, init?: RequestInit): Promise<Response> {
  const proxySession = session.defaultSession
  if (
    isHttpUrl(url) &&
    (await hasConfiguredProxyCredentials(proxySession, init?.signal ?? undefined))
  ) {
    return fetchWithProxyLogin(new Request(url, init), proxySession)
  }
  // Not ready falls through too: the default-session request guard cancels it.
  return net.fetch(url, init)
}

async function fetchThroughProxy(
  proxy: NetworkProxySettings,
  url: string,
  init?: RequestInit
): Promise<Response> {
  const key = createHash('sha256')
    .update(`${proxy.httpProxyUrl ?? ''}\0${proxy.httpProxyBypassRules ?? ''}`)
    .digest('hex')
  const isolated = session.fromPartition(`quirky-http-proxy-${key}`)
  const applied = await waitForPromiseWithSignal(
    applyProxySettingsToSession(isolated, proxy, { probeUrl: url }),
    init?.signal ?? undefined
  )
  if (applied.source !== 'settings') {
    throw new Error('Proxy settings are invalid')
  }
  return hasElectronProxyCredentialsForSession(isolated)
    ? fetchWithProxyLogin(new Request(url, init), isolated)
    : isolated.fetch(url, init)
}

/**
 * The desktop HTTP client: Chromium's network stack, which follows session and proxy
 * state and sends a Chrome user agent.
 *
 * `session.defaultSession` throws before the app is ready, so it is read per call
 * rather than captured at install time.
 */
export const electronHttpClient: MainHttpClient = {
  fetch: fetchFromDefaultSession,
  fetchThroughProxy,
  proxySession: () => session.defaultSession,
  partitionSession: (partition) => session.fromPartition(partition)
}
