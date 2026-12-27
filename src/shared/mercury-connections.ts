import { z } from 'zod'

export const MERCURY_NATIVE_PROVIDERS = 'quirky-native-providers-v1'

export const MercuryProtocolSchema = z.enum(['messages', 'chat', 'responses'])
export type MercuryProtocol = z.infer<typeof MercuryProtocolSchema>

const providers = {
  anthropic: { label: 'Anthropic', kind: 'key', billing: 'token', protocol: 'messages' },
  openai: { label: 'OpenAI', kind: 'key', billing: 'token', protocol: 'chat' },
  openrouter: { label: 'OpenRouter', kind: 'key', billing: 'token', protocol: 'chat' },
  opencode_go: { label: 'OpenCode Go', kind: 'key', billing: 'flat', protocol: 'chat' },
  commandcode: { label: 'Command Code', kind: 'key', billing: 'token', protocol: 'chat' },
  'openai-codex': {
    label: 'ChatGPT / Codex',
    kind: 'account',
    billing: 'flat',
    protocol: 'responses'
  },
  nous: { label: 'Nous Portal', kind: 'account', billing: 'token', protocol: 'chat' },
  'minimax-oauth': { label: 'MiniMax', kind: 'account', billing: 'flat', protocol: 'messages' },
  'qwen-oauth': { label: 'Qwen', kind: 'account', billing: 'flat', protocol: 'chat' },
  'xai-oauth': { label: 'xAI', kind: 'account', billing: 'flat', protocol: 'chat' },
  custom: { label: 'Local / custom', kind: 'endpoint', billing: 'choose', protocol: 'chat' },
  cliproxyapi: { label: 'CLIProxyAPI', kind: 'endpoint', billing: 'choose', protocol: 'chat' }
} as const
export type MercuryProvider = keyof typeof providers
export const MercuryProviderSchema = z.enum(
  Object.keys(providers).filter((id): id is MercuryProvider => Object.hasOwn(providers, id))
)
export const MERCURY_PROVIDERS = MercuryProviderSchema.options.map((id) => ({
  id,
  ...providers[id]
}))

/** The host and the picker must agree on the connection's billing and sign-in method. */
export function mercuryProvider(id: MercuryProvider) {
  return providers[id]
}

const Rate = z.number().nonnegative().max(100_000)
export const MercuryRatesSchema = z.strictObject({
  input: Rate,
  output: Rate,
  cacheRead: Rate,
  cacheWrite: Rate
})
export type MercuryRates = z.infer<typeof MercuryRatesSchema>
const Billing = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('flat') }),
  z.strictObject({ kind: z.literal('token'), rates: MercuryRatesSchema.optional() })
])
export type MercuryBilling = z.infer<typeof Billing>

export const MercuryIdentifier = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\p{Cc}]+$/u)

const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]']

/** Only loopback may use cleartext. A URL never supplies the provider credential. */
export function mercuryEndpointUrl(raw: string): URL | null {
  const url = raw.length <= 2048 ? URL.parse(raw) : null
  if (!url || url.username || url.password || url.search || url.hash) {
    return null
  }
  if (url.protocol === 'https:') {
    return url
  }
  return url.protocol === 'http:' && LOOPBACK_HOSTNAMES.includes(url.hostname) ? url : null
}

/** Whether a validated endpoint names this computer itself, under the loopback transport policy above. */
export function mercuryEndpointIsLocal(raw: string): boolean {
  const url = mercuryEndpointUrl(raw)
  return url !== null && LOOPBACK_HOSTNAMES.includes(url.hostname)
}

const Endpoint = z
  .string()
  .trim()
  .transform((raw, ctx) => {
    const url = mercuryEndpointUrl(raw)
    if (!url) {
      ctx.addIssue({
        code: 'custom',
        message: 'Use HTTPS or a loopback HTTP URL without credentials, query or fragment.'
      })
      return z.NEVER
    }
    return url.href.replace(/\/+$/, '')
  })
const destinationFields = {
  provider: MercuryProviderSchema,
  accountId: MercuryIdentifier.optional(),
  endpoint: Endpoint.optional(),
  group: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .optional()
}
export type MercuryDestination = z.infer<typeof Destination>
function matchesDestination(value: {
  provider: MercuryProvider
  accountId?: string
  endpoint?: string
  group?: string
}): boolean {
  const { kind } = providers[value.provider]
  return (
    (kind === 'account') === !!value.accountId &&
    (kind === 'endpoint') === !!value.endpoint &&
    (!value.group || value.provider === 'cliproxyapi')
  )
}
const Destination = z.strictObject(destinationFields).refine(matchesDestination)
export const MercuryConnectionSchema = z
  .strictObject({
    ...destinationFields,
    model: MercuryIdentifier,
    protocol: MercuryProtocolSchema,
    billing: Billing
  })
  .refine(matchesDestination)
  .refine((connection) => {
    const config = providers[connection.provider]
    if (config.billing !== 'choose' && config.billing !== connection.billing.kind) {
      return false
    }
    return (
      config.kind === 'endpoint' ||
      connection.provider === 'commandcode' ||
      connection.provider === 'opencode_go' ||
      connection.protocol === config.protocol
    )
  })
export type MercuryConnection = z.infer<typeof MercuryConnectionSchema>
export type MercuryAccount = { id: string; label: string }
export type MercuryCatalogModel = {
  id: string
  protocol: MercuryProtocol
  rates?: MercuryRates
  group?: string
}
export type MercuryLogin = { id: string; url: string; code: string }
export type MercuryConnectionSettings = {
  active: MercuryConnection
  saved: MercuryConnection[]
  revision: number
  supported: boolean
  local: boolean
  limitApplies: boolean
}

export const MercuryApiKey = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/)
const ApiKey = MercuryApiKey.optional()
const Revision = z.number().int().nonnegative()
export const MercuryAccountsParams = z.strictObject({
  provider: MercuryProviderSchema.refine((id) => providers[id].kind === 'account')
})
export const MercuryLoginParams = z.strictObject({ id: MercuryIdentifier })
export const MercuryModelsParams = z.strictObject({ destination: Destination, apiKey: ApiKey })
export const MercuryConnectParams = z.strictObject({
  connection: MercuryConnectionSchema,
  revision: Revision,
  consent: z.literal(true),
  shareHistory: z.boolean(),
  apiKey: ApiKey
})
export type MercuryConnect = z.infer<typeof MercuryConnectParams>
export const MercuryDisconnectParams = z.strictObject({
  destination: Destination,
  revision: Revision
})
