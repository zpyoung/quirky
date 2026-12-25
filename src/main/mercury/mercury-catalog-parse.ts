// Model catalog entry normalization, CLIProxyAPI owner groups, pricing rates, and route cache.

import { randomUUID } from 'node:crypto'
import { asRecord } from './mercury-provider-wire'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  mercuryProvider,
  type MercuryCatalogModel,
  type MercuryProtocol,
  type MercuryProvider,
  type MercuryRates
} from '../../shared/mercury-connections'
import { MERCURY_PRICE_BOOK, mercuryModelPrice } from './mercury-spend-prices'
import { assertTrustedCommandCodeUrl, assertTrustedOpenCodeGoUrl } from './mercury-upstream'

const CATALOG_CACHE_FILE = 'mercury-catalog.json'
const MAX_CACHED_ROUTES = 1024

const cachedRouteSchema = z.strictObject({
  protocol: z.enum(['messages', 'chat', 'responses']),
  apiBaseUrl: z.string().optional(),
  updatedAt: z.number()
})
const catalogCacheSchema = z.strictObject({
  version: z.literal(1),
  routes: z.record(z.string(), cachedRouteSchema)
})
export type CachedDiscoveredRoute = z.infer<typeof cachedRouteSchema>

export function mapRawApiToProtocol(raw: string | null | undefined): MercuryProtocol | null {
  switch (raw?.trim().toLowerCase()) {
    case 'messages':
    case 'anthropic':
    case 'anthropic_messages':
      return 'messages'
    case 'responses':
    case 'codex_responses':
      return 'responses'
    case 'chat':
    case 'chat-completions':
    case 'chat_completions':
    case 'interactions':
    case 'generate-content':
      return 'chat'
    default:
      return null
  }
}

export function deriveSupportedApi(modelId: string, endpoints: readonly string[]): string | null {
  const hasChat = endpoints.includes('/chat/completions')
  const hasResponses = endpoints.includes('/responses')
  const hasMessages = endpoints.includes('/messages')
  const count = Number(hasChat) + Number(hasResponses) + Number(hasMessages)
  if (count === 0) {
    return null
  }
  if (count === 1) {
    return hasChat ? 'chat-completions' : hasResponses ? 'responses' : 'messages'
  }
  const lower = modelId.toLowerCase()
  if (hasMessages && lower.startsWith('claude-')) {
    return 'messages'
  }
  if (hasResponses && lower.startsWith('gpt-')) {
    return 'responses'
  }
  if (hasChat) {
    return 'chat-completions'
  }
  return hasResponses ? 'responses' : 'messages'
}

function normalizeProviderGroup(raw: string): string | null {
  const normalized = raw.trim().toLowerCase()
  let alias = normalized
  if (normalized === 'kimi-ai' || normalized === 'kimi.ai' || normalized === 'kimi.com') {
    alias = 'kimi'
  } else if (normalized === 'x-ai' || normalized === 'grok') {
    alias = 'xai'
  } else if (normalized === 'muse') {
    alias = 'meta'
  }
  const group = alias
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-')
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(group) ? group : null
}

export function cliProxyApiOwnerGroup(modelId: string, ownedBy?: string): string {
  const isDevin = (value: string): boolean => value.startsWith('devin/') && value.length > 6
  const slashIndex = modelId.indexOf('/')
  if (isDevin(modelId) || (slashIndex !== -1 && isDevin(modelId.slice(slashIndex + 1)))) {
    return 'devin'
  }
  const owner = (ownedBy ?? '').trim().toLowerCase()
  if (owner === 'anthropic') {
    return 'claude'
  }
  if (owner === 'openai') {
    return 'codex'
  }
  if (owner === 'google') {
    return 'gemini'
  }
  if (owner === 'moonshot') {
    return 'kimi'
  }
  return normalizeProviderGroup(owner) ?? 'other'
}

export function cliProxyApiNativeProtocol(group: string): MercuryProtocol {
  if (group === 'claude' || group === 'kimi' || group === 'kiro') {
    return 'messages'
  }
  if (group === 'codex' || group === 'xai' || group === 'meta') {
    return 'responses'
  }
  return 'chat'
}

function parseFiniteNonNegative(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function roundPerMillion(perToken: number): number {
  return Math.round(perToken * 1_000_000 * 1_000_000) / 1_000_000
}

function validRate(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 100_000
}

export function extractModelRates(
  provider: MercuryProvider,
  modelId: string,
  entry: Record<string, unknown>
): MercuryRates | undefined {
  if (mercuryProvider(provider).billing === 'flat') {
    return undefined
  }
  const directRates = asRecord(entry.rates)
  if (directRates) {
    const input = parseFiniteNonNegative(directRates.input)
    const output = parseFiniteNonNegative(directRates.output)
    const cacheRead = parseFiniteNonNegative(directRates.cacheRead) ?? input
    const cacheWrite = parseFiniteNonNegative(directRates.cacheWrite) ?? input
    if (
      input !== null &&
      output !== null &&
      cacheRead !== null &&
      cacheWrite !== null &&
      validRate(input) &&
      validRate(output) &&
      validRate(cacheRead) &&
      validRate(cacheWrite)
    ) {
      return { input, output, cacheRead, cacheWrite }
    }
  }
  const pricing = asRecord(entry.pricing)
  if (pricing) {
    const prompt = parseFiniteNonNegative(pricing.prompt)
    const completion = parseFiniteNonNegative(pricing.completion)
    if (prompt !== null && completion !== null) {
      const input = roundPerMillion(prompt)
      const output = roundPerMillion(completion)
      const cacheRead = roundPerMillion(parseFiniteNonNegative(pricing.input_cache_read) ?? prompt)
      const cacheWrite = roundPerMillion(
        parseFiniteNonNegative(pricing.input_cache_write) ?? prompt
      )
      if (validRate(input) && validRate(output) && validRate(cacheRead) && validRate(cacheWrite)) {
        return { input, output, cacheRead, cacheWrite }
      }
    }
  }
  if (provider === 'anthropic') {
    return mercuryModelPrice(MERCURY_PRICE_BOOK, modelId) ?? undefined
  }
  return undefined
}

export function extractTrustedApiBaseUrl(
  provider: MercuryProvider,
  entry: Record<string, unknown>,
  rawApiKey: string | null
): string | undefined {
  if ((provider !== 'opencode_go' && provider !== 'commandcode') || !rawApiKey) {
    return undefined
  }
  const apiMap = asRecord(entry.api)
  const apiEntry = asRecord(apiMap?.[rawApiKey])
  const candidate = typeof apiEntry?.base_url === 'string' ? apiEntry.base_url.trim() : ''
  if (!candidate) {
    return undefined
  }
  const trusted =
    provider === 'opencode_go'
      ? assertTrustedOpenCodeGoUrl(candidate)
      : assertTrustedCommandCodeUrl(candidate)
  return trusted ? trusted.toString().replace(/\/+$/, '') : undefined
}

export function parseCatalogEntries(
  provider: MercuryProvider,
  rawEntries: readonly Record<string, unknown>[],
  groupFilter?: string
): {
  models: MercuryCatalogModel[]
  routes: { model: string; protocol: MercuryProtocol; apiBaseUrl?: string }[]
} {
  const seenIds = new Set<string>()
  const models: MercuryCatalogModel[] = []
  const routes: { model: string; protocol: MercuryProtocol; apiBaseUrl?: string }[] = []
  const defaultProtocol = mercuryProvider(provider).protocol

  for (const entry of rawEntries) {
    const rawId =
      (typeof entry.id === 'string' && entry.id) ||
      (typeof entry.slug === 'string' && entry.slug) ||
      (typeof entry.name === 'string' && entry.name) ||
      ''
    const id = rawId.trim()
    if (!id || id.length > 512 || seenIds.has(id)) {
      continue
    }
    const visibility = typeof entry.visibility === 'string' ? entry.visibility.toLowerCase() : ''
    if (visibility === 'hide' || visibility === 'hidden') {
      continue
    }
    const modelType = typeof entry.type === 'string' ? entry.type.trim() : ''
    // Anthropic-style lists label every entry with the generic object type 'model'.
    if (modelType && modelType !== 'chat' && modelType !== 'model') {
      continue
    }

    const endpoints = Array.isArray(entry.supported_endpoints)
      ? entry.supported_endpoints.filter((item): item is string => typeof item === 'string')
      : []
    const rawRecommended =
      typeof entry.recommended_api === 'string' && entry.recommended_api.length < 64
        ? entry.recommended_api
        : deriveSupportedApi(id, endpoints)

    let group: string | undefined
    if (provider === 'cliproxyapi') {
      const ownedBy = typeof entry.owned_by === 'string' ? entry.owned_by : undefined
      group = cliProxyApiOwnerGroup(id, ownedBy)
      if (groupFilter && group !== groupFilter) {
        continue
      }
    }

    seenIds.add(id)
    let protocol: MercuryProtocol
    if (provider === 'opencode_go' || provider === 'commandcode' || provider === 'custom') {
      protocol = mapRawApiToProtocol(rawRecommended) ?? defaultProtocol
    } else if (provider === 'cliproxyapi') {
      protocol = mapRawApiToProtocol(rawRecommended) ?? cliProxyApiNativeProtocol(group ?? 'other')
    } else {
      protocol = defaultProtocol
    }

    const apiBaseUrl = extractTrustedApiBaseUrl(provider, entry, rawRecommended)
    if (provider === 'opencode_go' || provider === 'commandcode') {
      routes.push({ model: id, protocol, apiBaseUrl })
    }
    const rates = extractModelRates(provider, id, entry)
    models.push({ id, protocol, ...(rates ? { rates } : {}), ...(group ? { group } : {}) })
  }

  models.sort((left, right) => {
    const a = left.id.toLowerCase()
    const b = right.id.toLowerCase()
    if (a !== b) {
      return a < b ? -1 : 1
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  })
  return { models, routes }
}

export class MercuryCatalogCache {
  private loaded: { routes: Record<string, CachedDiscoveredRoute> } | null = null

  constructor(private readonly root: string) {}

  getRoute(provider: MercuryProvider, model: string): CachedDiscoveredRoute | null {
    return this.read().routes[`${provider}\0${model.trim()}`] ?? null
  }

  saveRoutes(
    provider: MercuryProvider,
    entries: readonly { model: string; protocol: MercuryProtocol; apiBaseUrl?: string }[],
    nowMs: number
  ): void {
    if (entries.length === 0) {
      return
    }
    const routes: Record<string, CachedDiscoveredRoute> = { ...this.read().routes }
    for (const item of entries) {
      routes[`${provider}\0${item.model}`] = {
        protocol: item.protocol,
        ...(item.apiBaseUrl ? { apiBaseUrl: item.apiBaseUrl } : {}),
        updatedAt: nowMs
      }
    }
    const keys = Object.keys(routes)
    if (keys.length > MAX_CACHED_ROUTES) {
      keys.sort((left, right) => routes[left].updatedAt - routes[right].updatedAt)
      for (const stale of keys.slice(0, keys.length - MAX_CACHED_ROUTES)) {
        delete routes[stale]
      }
    }
    this.write(routes)
  }

  private read(): { routes: Record<string, CachedDiscoveredRoute> } {
    if (this.loaded) {
      return this.loaded
    }
    try {
      const text = readFileSync(join(this.root, CATALOG_CACHE_FILE), 'utf8')
      const parsed = catalogCacheSchema.safeParse(JSON.parse(text))
      if (parsed.success) {
        this.loaded = { routes: parsed.data.routes }
        return this.loaded
      }
    } catch {
      // missing or unreadable cache starts fresh; catalog is non-secret advisory data
    }
    this.loaded = { routes: {} }
    return this.loaded
  }

  private write(routes: Record<string, CachedDiscoveredRoute>): void {
    try {
      mkdirSync(this.root, { recursive: true, mode: 0o700 })
      const temporary = join(this.root, `.${CATALOG_CACHE_FILE}.${randomUUID()}`)
      writeFileSync(temporary, JSON.stringify({ version: 1, routes }), { mode: 0o600 })
      renameSync(temporary, join(this.root, CATALOG_CACHE_FILE))
      this.loaded = { routes }
    } catch {
      // non-fatal if directory is read-only
    }
  }
}
