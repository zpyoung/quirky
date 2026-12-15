// Public and authenticated model catalog discovery across all 12 Mercury providers.

import type {
  MercuryCatalogModel,
  MercuryDestination,
  MercuryProvider
} from '../../shared/mercury-connections'
import { type MercuryCatalogCache, parseCatalogEntries } from './mercury-catalog-parse'
import { asRecord } from './mercury-provider-wire'
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_BASE_URL,
  CODEX_BASE_URL,
  COMMANDCODE_BASE_URL,
  MINIMAX_BASE_URL,
  OPENAI_BASE_URL,
  OPENCODE_GO_BASE_URL,
  OPENROUTER_BASE_URL,
  QWEN_BASE_URL,
  XAI_BASE_URL,
  assertTrustedNousInferenceUrl,
  codexAccountHeaders,
  extractProviderErrorMessage,
  fetchBoundedText,
  redactSecrets,
  resolveCliProxyApiEndpoint,
  resolveCustomEndpoint,
  validateDestination,
  type MercuryFetch
} from './mercury-upstream'

export {
  MercuryCatalogCache,
  cliProxyApiNativeProtocol,
  cliProxyApiOwnerGroup,
  deriveSupportedApi
} from './mercury-catalog-parse'

const MAX_CATALOG_BYTES = 16 * 1024 * 1024
const MAX_CATALOG_MODELS = 20_000
const MAX_CATALOG_PAGES = 256

type CatalogRequestSpec = {
  url: string
  headers: Record<string, string>
  secrets: string[]
}

function buildCatalogRequests(params: {
  destination: MercuryDestination
  secret: string | null
  nousInferenceBaseUrl?: string
  codexAccountId?: string | null
}): CatalogRequestSpec[] {
  const { destination, secret, nousInferenceBaseUrl, codexAccountId } = params
  const trimmedKey = secret?.trim() ?? ''
  const requireKey = (label: string): string => {
    if (!trimmedKey) {
      throw new Error(`Enter your ${label} API key.`)
    }
    return trimmedKey
  }
  const byProvider: Record<MercuryProvider, () => CatalogRequestSpec[]> = {
    anthropic: () => {
      const key = requireKey('Anthropic')
      return [
        {
          url: `${ANTHROPIC_BASE_URL}/models`,
          headers: {
            accept: 'application/json',
            'anthropic-version': ANTHROPIC_API_VERSION,
            'x-api-key': key
          },
          secrets: [key]
        }
      ]
    },
    openai: () => {
      const key = requireKey('OpenAI')
      return [
        {
          url: `${OPENAI_BASE_URL}/models`,
          headers: { accept: 'application/json', authorization: `Bearer ${key}` },
          secrets: [key]
        }
      ]
    },
    openrouter: () => [
      {
        url: `${OPENROUTER_BASE_URL}/models`,
        headers: {
          accept: 'application/json',
          ...(trimmedKey ? { authorization: `Bearer ${trimmedKey}` } : {})
        },
        secrets: trimmedKey ? [trimmedKey] : []
      }
    ],
    opencode_go: () => {
      const key = requireKey('OpenCode Go')
      return [
        {
          url: `${OPENCODE_GO_BASE_URL}/v1/models`,
          headers: { accept: 'application/json', authorization: `Bearer ${key}` },
          secrets: [key]
        }
      ]
    },
    commandcode: () => [
      {
        url: `${COMMANDCODE_BASE_URL}/models`,
        headers: {
          accept: 'application/json',
          ...(trimmedKey ? { authorization: `Bearer ${trimmedKey}` } : {})
        },
        secrets: trimmedKey ? [trimmedKey] : []
      }
    ],
    'openai-codex': () => {
      const token = requireKey('ChatGPT / Codex')
      const baseHeaders = {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        originator: 'hermes-agent',
        'user-agent': 'Mercury/1.0',
        ...codexAccountHeaders(token, codexAccountId)
      }
      return [
        {
          url: `${CODEX_BASE_URL}/models?client_version=99.0.0`,
          headers: baseHeaders,
          secrets: [token]
        },
        {
          url: `${CODEX_BASE_URL}/models?client_version=0.0.0`,
          headers: baseHeaders,
          secrets: [token]
        }
      ]
    },
    nous: () => {
      const token = requireKey('Nous Portal')
      const base = assertTrustedNousInferenceUrl(nousInferenceBaseUrl ?? '')
      return [
        {
          url: `${base}/models`,
          headers: { accept: 'application/json', authorization: `Bearer ${token}` },
          secrets: [token]
        }
      ]
    },
    'minimax-oauth': () => {
      const token = requireKey('MiniMax')
      return [
        {
          url: `${MINIMAX_BASE_URL}/v1/models`,
          headers: {
            accept: 'application/json',
            'anthropic-version': ANTHROPIC_API_VERSION,
            'x-api-key': token,
            authorization: `Bearer ${token}`
          },
          secrets: [token]
        }
      ]
    },
    'qwen-oauth': () => {
      const token = requireKey('Qwen')
      return [
        {
          url: `${QWEN_BASE_URL}/models`,
          headers: { accept: 'application/json', authorization: `Bearer ${token}` },
          secrets: [token]
        }
      ]
    },
    'xai-oauth': () => {
      const token = requireKey('xAI')
      return [
        {
          url: `${XAI_BASE_URL}/models`,
          headers: { accept: 'application/json', authorization: `Bearer ${token}` },
          secrets: [token]
        }
      ]
    },
    custom: () => [
      {
        url: resolveCustomEndpoint(destination.endpoint ?? '', 'chat', 'catalog').toString(),
        headers: {
          accept: 'application/json',
          ...(trimmedKey ? { authorization: `Bearer ${trimmedKey}` } : {})
        },
        secrets: trimmedKey ? [trimmedKey] : []
      }
    ],
    cliproxyapi: () => [
      {
        url: resolveCliProxyApiEndpoint(destination.endpoint ?? '', 'chat', 'catalog').toString(),
        headers: {
          accept: 'application/json',
          ...(trimmedKey ? { authorization: `Bearer ${trimmedKey}` } : {})
        },
        secrets: trimmedKey ? [trimmedKey] : []
      }
    ]
  }
  return byProvider[destination.provider]()
}

async function readCatalogPages(
  spec: CatalogRequestSpec,
  fetchFn: MercuryFetch
): Promise<Record<string, unknown>[]> {
  const entries: Record<string, unknown>[] = []
  let totalBytes = 0
  let cursor: string | null = null
  const seenCursors = new Set<string>()
  for (let page = 0; page < MAX_CATALOG_PAGES; page += 1) {
    const pageUrl = new URL(spec.url)
    if (cursor !== null) {
      pageUrl.searchParams.set('after_id', cursor)
    }
    const res = await fetchBoundedText(
      fetchFn,
      pageUrl.toString(),
      { method: 'GET', headers: spec.headers },
      { maxBytes: MAX_CATALOG_BYTES }
    )
    if (res.status < 200 || res.status >= 300) {
      throw new Error(extractProviderErrorMessage(res.status, res.text, spec.secrets))
    }
    totalBytes += Buffer.byteLength(res.text, 'utf8')
    if (totalBytes > MAX_CATALOG_BYTES) {
      throw new Error('Model catalog exceeded the maximum size.')
    }
    let body: Record<string, unknown> | null = null
    try {
      body = asRecord(JSON.parse(res.text))
    } catch {
      body = null
    }
    const rawList = Array.isArray(body?.data)
      ? body.data
      : Array.isArray(body?.models)
        ? body.models
        : null
    if (!rawList) {
      throw new Error(redactSecrets('Provider returned no model list.', spec.secrets))
    }
    for (const item of rawList) {
      const record = asRecord(item)
      if (record) {
        entries.push(record)
        if (entries.length > MAX_CATALOG_MODELS) {
          throw new Error('Model catalog exceeded the model limit.')
        }
      }
    }
    if (body?.has_more !== true) {
      break
    }
    const next = typeof body.last_id === 'string' ? body.last_id : ''
    if (!next || seenCursors.has(next)) {
      throw new Error('Invalid model catalog pagination.')
    }
    seenCursors.add(next)
    cursor = next
  }
  return entries
}

export async function discoverCatalogModels(params: {
  destination: MercuryDestination
  secret: string | null
  nousInferenceBaseUrl?: string
  codexAccountId?: string | null
  fetchFn: MercuryFetch
  cache: MercuryCatalogCache
  nowMs: number
}): Promise<MercuryCatalogModel[]> {
  validateDestination(params.destination)
  const specs = buildCatalogRequests(params)
  let rawEntries: Record<string, unknown>[] = []
  for (let index = 0; index < specs.length; index += 1) {
    rawEntries = await readCatalogPages(specs[index], params.fetchFn)
    if (rawEntries.length > 0 || index === specs.length - 1) {
      break
    }
  }
  const { models, routes } = parseCatalogEntries(
    params.destination.provider,
    rawEntries,
    params.destination.group
  )
  params.cache.saveRoutes(params.destination.provider, routes, params.nowMs)
  return models
}
