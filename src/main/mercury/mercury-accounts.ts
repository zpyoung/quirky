// Host-side account discovery, OAuth device login, model catalog discovery, and upstream
// authorization for Avatar's 12 native Mercury providers.

import {
  mercuryProvider,
  type MercuryAccount,
  type MercuryCatalogModel,
  type MercuryConnection,
  type MercuryDestination,
  type MercuryLogin,
  type MercuryProvider
} from '../../shared/mercury-connections'
import { getMainHttpClient } from '../network/http-client'
import type { GrokAuthReadResult } from '../rate-limits/grok-auth'
import { MercuryCatalogCache, discoverCatalogModels } from './mercury-catalog'
import { MercuryOAuthManager } from './mercury-oauth'
import {
  disconnectHostAccountBinding,
  discoverHostAccounts,
  resolveHostAccountCredential,
  type HostAccountCredential,
  type HostSourcesContext
} from './mercury-oauth-sources'
import type { MercuryProviderCredentials } from './mercury-provider-credentials'
import {
  buildUpstreamHeadersAndUrl,
  validateConnection,
  validateDestination,
  type MercuryAuthorizedUpstream,
  type MercuryFetch
} from './mercury-upstream'

export type MercuryAccountsDeps = {
  fetch?: MercuryFetch
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  env?: Record<string, string | undefined>
  codexManagedHomes?: () => string[]
  systemCodexHome?: () => string | null
  readGrokAuth?: () => GrokAuthReadResult
  qwenCredsPath?: () => string | null
  hermesAuthPath?: () => string | null
}

export class MercuryAccounts {
  private readonly fetchFn: MercuryFetch
  private readonly nowMs: () => number
  private readonly env: Record<string, string | undefined>
  private readonly oauth: MercuryOAuthManager
  private readonly catalogCache: MercuryCatalogCache
  private readonly hostContext: HostSourcesContext

  constructor(
    credentials: MercuryProviderCredentials,
    root: string,
    deps: MercuryAccountsDeps = {}
  ) {
    this.fetchFn = deps.fetch ?? ((url, init) => getMainHttpClient().fetch(url, init))
    this.nowMs = deps.now ?? Date.now
    this.env = deps.env ?? process.env
    this.oauth = new MercuryOAuthManager(credentials, root, this.fetchFn, this.nowMs, deps.sleep)
    this.catalogCache = new MercuryCatalogCache(root)
    this.hostContext = {
      root,
      fetch: this.fetchFn,
      nowMs: this.nowMs,
      env: this.env,
      codexManagedHomes: deps.codexManagedHomes,
      systemCodexHome: deps.systemCodexHome,
      readGrokAuth: deps.readGrokAuth,
      qwenCredsPath: deps.qwenCredsPath,
      hermesAuthPath: deps.hermesAuthPath
    }
  }

  async accounts(provider: MercuryProvider): Promise<MercuryAccount[]> {
    if (mercuryProvider(provider).kind !== 'account') {
      return []
    }
    const hostAccounts = discoverHostAccounts(provider, this.hostContext)
    const avatarAccounts = this.oauth.listAccounts(provider)
    const seen = new Set<string>()
    const combined: MercuryAccount[] = []
    for (const account of [...hostAccounts, ...avatarAccounts]) {
      if (!seen.has(account.id)) {
        seen.add(account.id)
        combined.push(account)
      }
    }
    return combined
  }

  beginLogin(provider: MercuryProvider): Promise<MercuryLogin> {
    return this.oauth.beginLogin(provider)
  }

  finishLogin(id: string): Promise<MercuryAccount> {
    return this.oauth.finishLogin(id)
  }

  async cancelLogin(id: string): Promise<void> {
    this.oauth.cancelLogin(id)
  }

  async models(
    destination: MercuryDestination,
    apiKey: string | null
  ): Promise<MercuryCatalogModel[]> {
    validateDestination(destination)
    const meta = mercuryProvider(destination.provider)
    if (meta.kind === 'account') {
      const accountId = destination.accountId?.trim() ?? ''
      const resolved = await this.resolveAccountCredential(destination.provider, accountId)
      return discoverCatalogModels({
        destination,
        secret: resolved.accessToken,
        nousInferenceBaseUrl: resolved.inferenceBaseUrl,
        codexAccountId: resolved.codexAccountId,
        fetchFn: this.fetchFn,
        cache: this.catalogCache,
        nowMs: this.nowMs()
      })
    }
    return discoverCatalogModels({
      destination,
      secret: apiKey,
      fetchFn: this.fetchFn,
      cache: this.catalogCache,
      nowMs: this.nowMs()
    })
  }

  async authorize(
    connection: MercuryConnection,
    apiKey: string | null
  ): Promise<MercuryAuthorizedUpstream> {
    validateConnection(connection)
    const meta = mercuryProvider(connection.provider)
    if (meta.kind === 'account') {
      const accountId = connection.accountId?.trim() ?? ''
      const resolved = await this.resolveAccountCredential(connection.provider, accountId)
      return buildUpstreamHeadersAndUrl({
        connection,
        secret: resolved.accessToken,
        nousInferenceBaseUrl: resolved.inferenceBaseUrl,
        codexAccountId: resolved.codexAccountId,
        env: this.env
      })
    }
    const cached = this.catalogCache.getRoute(connection.provider, connection.model)
    const discoveredBaseUrl =
      cached && cached.protocol === connection.protocol ? cached.apiBaseUrl : undefined
    return buildUpstreamHeadersAndUrl({
      connection,
      secret: apiKey,
      discoveredBaseUrl,
      env: this.env
    })
  }

  async disconnect(provider: MercuryProvider, accountId: string): Promise<void> {
    this.oauth.disconnect(provider, accountId)
    disconnectHostAccountBinding(provider, accountId, this.hostContext)
  }

  private async resolveAccountCredential(
    provider: MercuryProvider,
    accountId: string
  ): Promise<HostAccountCredential> {
    const avatar = await this.oauth.resolveAvatarCredential(provider, accountId)
    if (avatar) {
      return avatar
    }
    const host = await resolveHostAccountCredential(provider, accountId, this.hostContext)
    if (host) {
      return host
    }
    throw new Error(`Sign in to ${mercuryProvider(provider).label} first.`)
  }
}
