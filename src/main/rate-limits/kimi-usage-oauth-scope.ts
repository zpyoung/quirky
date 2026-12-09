import { createHash } from 'node:crypto'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'

const DEFAULT_OAUTH_HOST = 'https://auth.kimi.com'
const DEFAULT_BASE_URL = 'https://api.kimi.com/coding/v1'

const configSchema = z.object({
  providers: z
    .object({
      'managed:kimi-code': z
        .object({
          base_url: z.string().optional(),
          oauth: z.object({ oauth_host: z.string().optional() }).optional()
        })
        .optional()
    })
    .optional()
})

export function resolveKimiUsageOAuthScope(config: string | null): {
  tokenName: string
  usageUrl: string
} {
  let provider: z.infer<typeof configSchema>['providers']
  try {
    provider = config ? configSchema.parse(parseToml(config)).providers : undefined
  } catch {
    throw new Error('Kimi Code config.toml could not be parsed')
  }
  const managed = provider?.['managed:kimi-code']
  const envBaseUrl = process.env.KIMI_CODE_BASE_URL
  const envOAuthHost = process.env.KIMI_CODE_OAUTH_HOST ?? process.env.KIMI_OAUTH_HOST
  const oauthHost = (
    (envBaseUrl !== undefined || envOAuthHost !== undefined
      ? envOAuthHost
      : managed?.oauth?.oauth_host) ?? DEFAULT_OAUTH_HOST
  )
    .trim()
    .replace(/\/+$/, '')
  const baseUrl = (envBaseUrl ?? managed?.base_url ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const shared = oauthHost === DEFAULT_OAUTH_HOST && baseUrl === DEFAULT_BASE_URL
  // Match the CLI's key order and never send the shared token to a scoped endpoint.
  const tokenName = shared
    ? 'kimi-code'
    : `kimi-code-env-${createHash('sha256').update(JSON.stringify({ oauthHost, baseUrl })).digest('hex').slice(0, 16)}`
  return { tokenName, usageUrl: `${baseUrl}/usages` }
}
