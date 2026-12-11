import {
  buildConfiguredProxyEnv,
  normalizeProxyUrl,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../shared/network-proxy'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { defaultProxySession, type ProxySession } from '../network/electron-default-proxy-session'

const USAGE_ORIGINS = [
  'https://daily-cloudcode-pa.googleapis.com/',
  'https://oauth2.googleapis.com/'
]
const PAC_TIMEOUT_MS = 1000

function systemRoute(value: string): string | null {
  const end = value.indexOf(';')
  const first = (end === -1 ? value : value.slice(0, end)).trim()
  if (first === 'DIRECT') {
    return ''
  }
  const match = /^(PROXY|HTTPS) (\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{1,5})$/i.exec(first)
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65_535) {
    return null
  }
  const protocol = match[1].toUpperCase() === 'PROXY' ? 'http:' : 'https:'
  try {
    return new URL(`${protocol}//${match[2]}:${match[3]}`).origin
  } catch {
    return null
  }
}

/** A CLI environment can encode one proxy, not a PAC fallback chain or per-origin proxy map. */
export async function resolveAntigravityUsageEnv(
  env: NodeJS.ProcessEnv,
  settings?: NetworkProxySettings,
  {
    platform = process.platform,
    proxySession = defaultProxySession
  }: {
    platform?: NodeJS.Platform
    proxySession?: () => Pick<ProxySession, 'resolveProxy'> | null
  } = {}
): Promise<NodeJS.ProcessEnv | null> {
  if (!normalizeProxyUrl(settings?.httpProxyUrl).ok) {
    return null
  }
  const configured = buildConfiguredProxyEnv(settings)
  if (configured.HTTPS_PROXY) {
    return { ...env, ...configured }
  }
  try {
    const session = proxySession()
    if (!session) {
      // Without a macOS resolver, inherited proxy variables do not establish the system route.
      return platform === 'darwin' ? null : env
    }
    if (PROXY_ENVIRONMENT_KEYS.some((key) => env[key]?.trim())) {
      return env
    }
    const routes = await withTimeout(
      Promise.all(USAGE_ORIGINS.map((origin) => session.resolveProxy(origin))),
      PAC_TIMEOUT_MS,
      null
    )
    if (!routes) {
      return null
    }
    const route = systemRoute(routes[0])
    if (route === null || systemRoute(routes[1]) !== route) {
      return null
    }
    return route ? { ...env, ...buildConfiguredProxyEnv({ httpProxyUrl: route }) } : env
  } catch {
    return null
  }
}
