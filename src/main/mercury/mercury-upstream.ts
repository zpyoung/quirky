// Trusted provider URLs, protocol suffixes, header builders, bounded HTTP reads and secret
// redaction for Mercury's 12 native provider choices.

import { createHash } from 'node:crypto'
import { asRecord } from './mercury-provider-wire'
import {
  mercuryEndpointUrl,
  mercuryProvider,
  type MercuryConnection,
  type MercuryDestination,
  type MercuryProtocol
} from '../../shared/mercury-connections'

export {
  assertTrustedHttpsOrigin,
  extractProviderErrorMessage,
  fetchBoundedText,
  MercuryTransportError,
  redactSecrets,
  type MercuryFetch
} from './mercury-upstream-http'

export const NOUS_PORTAL_ORIGIN = 'https://portal.nousresearch.com'
export const NOUS_INFERENCE_URL = 'https://inference-api.nousresearch.com/v1'
export const NOUS_WELCOME_URL = 'https://welcome-api.nousresearch.com/v1'
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go'
export const COMMANDCODE_BASE_URL = 'https://api.commandcode.ai/provider/v1'
export const CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex'
export const MINIMAX_BASE_URL = 'https://api.minimax.io/anthropic'
export const QWEN_BASE_URL = 'https://portal.qwen.ai/v1'
export const XAI_BASE_URL = 'https://api.x.ai/v1'
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1'
export const OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const ANTHROPIC_API_VERSION = '2023-06-01'

const VALID_GROUP_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const KNOWN_PROTOCOL_SUFFIXES = ['/chat/completions', '/messages', '/responses'] as const

function hasHeaderControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0 || code === 10 || code === 13) {
      return true
    }
  }
  return false
}

export type MercuryAuthorizedUpstream = {
  url: URL
  headers: Record<string, string>
}

export function protocolSuffix(
  protocol: MercuryProtocol
): '/messages' | '/chat/completions' | '/responses' {
  switch (protocol) {
    case 'messages':
      return '/messages'
    case 'chat':
      return '/chat/completions'
    case 'responses':
      return '/responses'
  }
}

export function parseTrustedEndpointUrl(raw: string): URL {
  const parsed = mercuryEndpointUrl(raw.trim())
  if (!parsed) {
    throw new Error('Use HTTPS or a loopback HTTP URL without credentials, query, or fragment.')
  }
  return parsed
}

export function assertTrustedNousPortalUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error('Invalid Nous verification URL.')
  }
  if (parsed.origin !== NOUS_PORTAL_ORIGIN || parsed.username || parsed.password || parsed.hash) {
    throw new Error('Unexpected Nous verification origin.')
  }
  return parsed.toString()
}

export function assertTrustedNousInferenceUrl(raw: string): string {
  const normalized = raw.trim().replace(/\/+$/, '')
  if (normalized !== NOUS_INFERENCE_URL && normalized !== NOUS_WELCOME_URL) {
    throw new Error('Unrecognized Nous inference endpoint.')
  }
  return normalized
}

export function assertTrustedOpenCodeGoUrl(raw: string): URL | null {
  try {
    const parsed = parseTrustedEndpointUrl(raw)
    if (parsed.origin !== 'https://opencode.ai') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function assertTrustedCommandCodeUrl(raw: string): URL | null {
  try {
    const parsed = parseTrustedEndpointUrl(raw)
    if (parsed.origin !== 'https://api.commandcode.ai') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function validateDestination(destination: MercuryDestination): void {
  const meta = mercuryProvider(destination.provider)
  if (meta.kind === 'account') {
    if (!destination.accountId?.trim() || destination.endpoint !== undefined) {
      throw new Error(`Provider ${destination.provider} requires an accountId without an endpoint.`)
    }
  } else if (meta.kind === 'endpoint') {
    if (!destination.endpoint?.trim() || destination.accountId !== undefined) {
      throw new Error(`Provider ${destination.provider} requires an endpoint without an accountId.`)
    }
    parseTrustedEndpointUrl(destination.endpoint)
  } else if (destination.accountId !== undefined || destination.endpoint !== undefined) {
    throw new Error(`Provider ${destination.provider} does not accept an accountId or endpoint.`)
  }
  if (destination.group !== undefined) {
    if (destination.provider !== 'cliproxyapi') {
      throw new Error(`Provider ${destination.provider} does not support groups.`)
    }
    if (!VALID_GROUP_RE.test(destination.group)) {
      throw new Error('Invalid CLIProxyAPI group name.')
    }
  }
}

export function validateConnection(connection: MercuryConnection): void {
  validateDestination(connection)
  if (!connection.model.trim()) {
    throw new Error('Select or enter a model ID.')
  }
  const meta = mercuryProvider(connection.provider)
  if (meta.billing !== 'choose' && meta.billing !== connection.billing.kind) {
    throw new Error(`Provider ${connection.provider} requires ${meta.billing} billing.`)
  }
  const allowsMultiProtocol =
    meta.kind === 'endpoint' ||
    connection.provider === 'commandcode' ||
    connection.provider === 'opencode_go'
  if (!allowsMultiProtocol && connection.protocol !== meta.protocol) {
    throw new Error(`Provider ${connection.provider} requires ${meta.protocol} protocol.`)
  }
}

export function resolveCustomEndpoint(
  endpoint: string,
  protocol: MercuryProtocol,
  mode: 'catalog' | 'inference'
): URL {
  const url = parseTrustedEndpointUrl(endpoint)
  let basePath = url.pathname.replace(/\/+$/, '')
  for (const suffix of [...KNOWN_PROTOCOL_SUFFIXES, '/models']) {
    if (basePath.endsWith(suffix)) {
      basePath = basePath.slice(0, -suffix.length)
      break
    }
  }
  basePath = basePath.replace(/\/+$/, '') || '/v1'
  url.pathname =
    mode === 'catalog' ? `${basePath}/models` : `${basePath}${protocolSuffix(protocol)}`
  return url
}

export function resolveCliProxyApiRoot(endpoint: string): URL {
  const url = parseTrustedEndpointUrl(endpoint)
  let path = url.pathname.replace(/\/+$/, '')
  for (const suffix of [...KNOWN_PROTOCOL_SUFFIXES, '/models']) {
    if (path.endsWith(suffix)) {
      const prefix = path.slice(0, -suffix.length)
      if (prefix.endsWith('/v1')) {
        path = prefix
      }
      break
    }
  }
  if (path.endsWith('/v1')) {
    path = path.slice(0, -3)
  }
  url.pathname = path || '/'
  return url
}

export function resolveCliProxyApiEndpoint(
  endpoint: string,
  protocol: MercuryProtocol,
  mode: 'catalog' | 'inference'
): URL {
  const root = resolveCliProxyApiRoot(endpoint)
  const prefix = root.pathname.replace(/\/+$/, '')
  root.pathname =
    mode === 'catalog' ? `${prefix}/v1/models` : `${prefix}/v1${protocolSuffix(protocol)}`
  return root
}

export function resolveOpenCodeGoEndpoint(
  protocol: MercuryProtocol,
  discoveredBaseUrl?: string
): URL {
  const suffix = protocolSuffix(protocol)
  if (discoveredBaseUrl) {
    const trusted = assertTrustedOpenCodeGoUrl(discoveredBaseUrl)
    if (trusted) {
      const path = trusted.pathname.replace(/\/+$/, '')
      trusted.pathname = path.endsWith(suffix) ? path : `${path}${suffix}`
      return trusted
    }
  }
  const prefix = protocol === 'messages' ? '/anthropic/v1' : '/openai/v1'
  return new URL(`${OPENCODE_GO_BASE_URL}${prefix}${suffix}`)
}

export function resolveCommandCodeEndpoint(
  protocol: MercuryProtocol,
  discoveredBaseUrl?: string
): URL {
  const suffix = protocolSuffix(protocol)
  if (discoveredBaseUrl) {
    const trusted = assertTrustedCommandCodeUrl(discoveredBaseUrl)
    if (trusted) {
      const path = trusted.pathname.replace(/\/+$/, '')
      trusted.pathname = path.endsWith(suffix) ? path : `${path}${suffix}`
      return trusted
    }
  }
  return new URL(`${COMMANDCODE_BASE_URL}${suffix}`)
}

export function commandCodeZdrEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const parse = (raw: string | undefined): boolean | null => {
    const normalized = raw?.trim().toLowerCase()
    if (normalized === '1' || normalized === 'true' || normalized === 'on') {
      return true
    }
    if (normalized === '0' || normalized === 'false' || normalized === 'off') {
      return false
    }
    return null
  }
  return parse(env.HERMES_RUST_COMMANDCODE_ZDR) ?? parse(env.CMD_ZDR) ?? true
}

export function parseJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) {
    return null
  }
  try {
    const decoded = Buffer.from(parts[1], 'base64url').toString('utf8')
    return asRecord(JSON.parse(decoded))
  } catch {
    return null
  }
}

export function jwtExpiryUnix(token: string): number | null {
  const payload = parseJwtPayload(token)
  const exp = payload?.exp
  return typeof exp === 'number' && Number.isFinite(exp) ? exp : null
}

export function codexAccountHeaders(
  accessToken: string,
  fallbackAccountId?: string | null
): Record<string, string> {
  const headers: Record<string, string> = {}
  const payload = parseJwtPayload(accessToken)
  const auth = payload?.['https://api.openai.com/auth']
  const authRecord = asRecord(auth)
  const jwtAccountId =
    typeof authRecord?.chatgpt_account_id === 'string' && authRecord.chatgpt_account_id.trim()
      ? authRecord.chatgpt_account_id.trim()
      : null
  const accountId = jwtAccountId ?? (fallbackAccountId?.trim() || null)
  if (accountId && !hasHeaderControlChars(accountId)) {
    headers['ChatGPT-Account-ID'] = accountId
  }
  const residency =
    (typeof authRecord?.chatgpt_data_residency === 'string' &&
      authRecord.chatgpt_data_residency.trim()) ||
    (typeof authRecord?.chatgpt_compute_residency === 'string' &&
      authRecord.chatgpt_compute_residency.trim()) ||
    null
  if (residency && !hasHeaderControlChars(residency)) {
    headers['x-openai-internal-codex-residency'] = residency
  }
  return headers
}

export function opencodeGoSessionId(model: string, apiKey: string): string {
  const digest = createHash('sha256')
    .update(OPENCODE_GO_BASE_URL)
    .update('\0')
    .update(model.trim())
    .update('\0')
    .update(apiKey.trim())
    .digest('hex')
  return `ses_${digest}`
}

function assertCleanSecret(secret: string | null | undefined, message: string): string {
  const trimmed = secret?.trim() ?? ''
  if (!trimmed) {
    throw new Error(message)
  }
  if (hasHeaderControlChars(trimmed)) {
    throw new Error('The provider credential contains invalid characters.')
  }
  return trimmed
}

function cleanOptionalSecret(secret: string | null | undefined): string | null {
  const trimmed = secret?.trim() ?? ''
  if (!trimmed) {
    return null
  }
  if (hasHeaderControlChars(trimmed)) {
    throw new Error('The provider credential contains invalid characters.')
  }
  return trimmed
}

export function buildUpstreamHeadersAndUrl(params: {
  connection: MercuryConnection
  secret: string | null
  discoveredBaseUrl?: string
  nousInferenceBaseUrl?: string
  codexAccountId?: string | null
  env?: Record<string, string | undefined>
}): MercuryAuthorizedUpstream {
  const { connection, secret, discoveredBaseUrl, nousInferenceBaseUrl, codexAccountId, env } =
    params
  validateConnection(connection)
  switch (connection.provider) {
    case 'anthropic': {
      const key = assertCleanSecret(secret, 'Enter your Anthropic API key.')
      return {
        url: new URL(`${ANTHROPIC_BASE_URL}/messages`),
        headers: {
          'anthropic-version': ANTHROPIC_API_VERSION,
          'x-api-key': key
        }
      }
    }
    case 'openai': {
      const key = assertCleanSecret(secret, 'Enter your OpenAI API key.')
      return {
        url: new URL(`${OPENAI_BASE_URL}/chat/completions`),
        headers: { authorization: `Bearer ${key}` }
      }
    }
    case 'openrouter': {
      const key = assertCleanSecret(secret, 'Enter your OpenRouter API key.')
      return {
        url: new URL(`${OPENROUTER_BASE_URL}/chat/completions`),
        headers: { authorization: `Bearer ${key}` }
      }
    }
    case 'opencode_go': {
      const key = assertCleanSecret(secret, 'Enter your OpenCode Go API key.')
      const headers: Record<string, string> = {
        authorization: `Bearer ${key}`,
        'x-title': 'Mercury',
        'x-opencode-session': opencodeGoSessionId(connection.model, key)
      }
      if (connection.protocol === 'messages') {
        headers['anthropic-version'] = ANTHROPIC_API_VERSION
      }
      return {
        url: resolveOpenCodeGoEndpoint(connection.protocol, discoveredBaseUrl),
        headers
      }
    }
    case 'commandcode': {
      const key = assertCleanSecret(secret, 'Enter your Command Code API key.')
      const headers: Record<string, string> = {
        authorization: `Bearer ${key}`
      }
      if (connection.protocol === 'messages') {
        headers['anthropic-version'] = ANTHROPIC_API_VERSION
      }
      if (commandCodeZdrEnabled(env)) {
        headers['x-cmd-zdr'] = '1'
      }
      return {
        url: resolveCommandCodeEndpoint(connection.protocol, discoveredBaseUrl),
        headers
      }
    }
    case 'openai-codex': {
      const token = assertCleanSecret(secret, 'Sign in to ChatGPT / Codex first.')
      return {
        url: new URL(`${CODEX_BASE_URL}/responses`),
        headers: {
          authorization: `Bearer ${token}`,
          originator: 'hermes-agent',
          'user-agent': 'Mercury/1.0',
          ...codexAccountHeaders(token, codexAccountId)
        }
      }
    }
    case 'nous': {
      const token = assertCleanSecret(secret, 'Sign in to Nous Portal first.')
      const base = assertTrustedNousInferenceUrl(nousInferenceBaseUrl ?? NOUS_INFERENCE_URL)
      return {
        url: new URL(`${base}/chat/completions`),
        headers: { authorization: `Bearer ${token}` }
      }
    }
    case 'minimax-oauth': {
      const token = assertCleanSecret(secret, 'Sign in to MiniMax first.')
      return {
        url: new URL(`${MINIMAX_BASE_URL}/v1/messages`),
        headers: {
          'anthropic-version': ANTHROPIC_API_VERSION,
          'x-api-key': token,
          authorization: `Bearer ${token}`
        }
      }
    }
    case 'qwen-oauth': {
      const token = assertCleanSecret(secret, 'Sign in with the Qwen CLI first.')
      return {
        url: new URL(`${QWEN_BASE_URL}/chat/completions`),
        headers: { authorization: `Bearer ${token}` }
      }
    }
    case 'xai-oauth': {
      const token = assertCleanSecret(secret, 'Sign in to xAI first.')
      return {
        url: new URL(`${XAI_BASE_URL}/chat/completions`),
        headers: { authorization: `Bearer ${token}` }
      }
    }
    case 'custom': {
      const key = cleanOptionalSecret(secret)
      const headers: Record<string, string> =
        connection.protocol === 'messages'
          ? { 'anthropic-version': ANTHROPIC_API_VERSION, ...(key ? { 'x-api-key': key } : {}) }
          : key
            ? { authorization: `Bearer ${key}` }
            : {}
      return {
        url: resolveCustomEndpoint(connection.endpoint ?? '', connection.protocol, 'inference'),
        headers
      }
    }
    case 'cliproxyapi': {
      const key = cleanOptionalSecret(secret)
      const headers: Record<string, string> =
        connection.protocol === 'messages'
          ? {
              'anthropic-version': ANTHROPIC_API_VERSION,
              ...(key ? { 'x-api-key': key, authorization: `Bearer ${key}` } : {})
            }
          : key
            ? { authorization: `Bearer ${key}` }
            : {}
      return {
        url: resolveCliProxyApiEndpoint(
          connection.endpoint ?? '',
          connection.protocol,
          'inference'
        ),
        headers
      }
    }
  }
}
