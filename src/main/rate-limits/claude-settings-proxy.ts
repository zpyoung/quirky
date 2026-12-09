import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  buildConfiguredProxyEnv,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network-proxy'

const PROXY_KEYS = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'] as const
const ENV_KEYS = [...PROXY_KEYS, 'no_proxy', 'NO_PROXY'] as const
const settingsSchema = z.object({ env: z.record(z.string(), z.unknown()).optional() })
const MANAGED_SETTINGS_FILE = '/Library/Application Support/ClaudeCode/managed-settings.json'

type ProxyEnv = Partial<Record<(typeof ENV_KEYS)[number], string>>
type ClaudeProxy = { httpProxyUrl: string; httpProxyBypassRules: string }

async function readProxyEnv(path: string): Promise<ProxyEnv> {
  const overrides: ProxyEnv = {}
  try {
    const env = settingsSchema.safeParse(JSON.parse(await readFile(path, 'utf8'))).data?.env
    for (const key of ENV_KEYS) {
      const value = env?.[key]
      if (typeof value === 'string') {
        overrides[key] = value
      }
    }
  } catch {
    // A missing or unreadable optional settings file supplies no overrides.
  }
  return overrides
}

function resolveProxy(env: ProxyEnv): ClaudeProxy {
  const key = PROXY_KEYS.find((candidate) => env[candidate])
  const bypass = [env.no_proxy, env.NO_PROXY === env.no_proxy ? undefined : env.NO_PROXY]
    .filter(Boolean)
    .join(',')
    .replace(/\s+/g, ',')
  return {
    httpProxyUrl: normalizeProxyUrl(key ? env[key] : undefined).value,
    httpProxyBypassRules: normalizeProxyBypassRules(bypass)
  }
}

export async function readClaudeSettingsProxy(
  configDir: string,
  appProxy?: NetworkProxySettings
): Promise<ClaudeProxy | null> {
  const [account, managed] = await Promise.all([
    readProxyEnv(join(configDir, 'settings.json')),
    readProxyEnv(MANAGED_SETTINGS_FILE)
  ])
  if (!ENV_KEYS.some((key) => account[key] !== undefined || managed[key] !== undefined)) {
    return null
  }
  const inherited: ProxyEnv = {}
  for (const key of ENV_KEYS) {
    inherited[key] = process.env[key]
  }
  const launch = { ...inherited, ...buildConfiguredProxyEnv(appProxy) }
  const original = resolveProxy(launch)
  const effective = resolveProxy({ ...launch, ...account, ...managed })
  return effective.httpProxyUrl &&
    (effective.httpProxyUrl !== original.httpProxyUrl ||
      effective.httpProxyBypassRules !== original.httpProxyBypassRules)
    ? effective
    : null
}
