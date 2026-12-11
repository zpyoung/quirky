import {
  auth,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  type OAuthDiscoveryState
} from '@modelcontextprotocol/sdk/client/auth.js'
import {
  OAuthClientInformationSchema,
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  OAuthTokensSchema,
  OpenIdProviderDiscoveryMetadataSchema,
  type OAuthClientInformationMixed,
  type OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { z } from 'zod'
import { getMainHttpClient } from '../network/http-client'

const MAX_PROVIDER_BYTES = 512 * 1024
const PROVIDER_REQUEST_MS = 10_000

const discoverySchema = z.object({
  authorizationServerUrl: z.string(),
  resourceMetadataUrl: z.string().optional(),
  authorizationServerMetadata: z
    .union([OAuthMetadataSchema, OpenIdProviderDiscoveryMetadataSchema])
    .optional(),
  resourceMetadata: OAuthProtectedResourceMetadataSchema.optional()
})

export const mcpOAuthGrantSchema = z.object({
  version: z.literal(1),
  url: z.string(),
  issuerOrigin: z.string(),
  callback: z.string(),
  client: OAuthClientInformationSchema,
  discovery: discoverySchema,
  tokens: OAuthTokensSchema,
  expiresAt: z.number().nullable()
})
export type McpOAuthGrant = z.infer<typeof mcpOAuthGrantSchema>

export function oauthEndpoint(raw: string): URL {
  const url = new URL(raw)
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.hash) {
    throw new Error('OAuth needs an HTTPS endpoint without user info or a fragment.')
  }
  return url
}

function providerFetch(resource: URL, issuerOrigin: string, signal?: AbortSignal): typeof fetch {
  return async (request, init) => {
    const target = oauthEndpoint(request instanceof Request ? request.url : String(request))
    if (target.origin !== resource.origin && target.origin !== issuerOrigin) {
      throw new Error('The OAuth endpoint is outside the origins approved for this server.')
    }
    if (init?.method === 'POST' && target.origin !== issuerOrigin) {
      throw new Error('OAuth credentials can only be posted to the approved issuer.')
    }
    const deadline = AbortSignal.timeout(PROVIDER_REQUEST_MS)
    const response = await getMainHttpClient().fetch(target.href, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([
        deadline,
        ...(signal ? [signal] : []),
        ...(init?.signal ? [init.signal] : [])
      ])
    })
    if (!response.body) {
      return response
    }
    const reader = response.body.getReader()
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) {
        return new Response(Buffer.concat(parts, size), {
          status: response.status,
          headers: response.headers
        })
      }
      size += chunk.value.byteLength
      if (size > MAX_PROVIDER_BYTES) {
        await reader.cancel()
        throw new Error('The MCP OAuth endpoint returned too much data.')
      }
      parts.push(chunk.value)
    }
  }
}

export function createMcpOAuthExchange(input: {
  url: URL
  issuerOrigin: string
  callback: string
  state?: string
  saved?: McpOAuthGrant
  signal?: AbortSignal
}) {
  let client: OAuthClientInformationMixed | undefined = input.saved?.client
  let discovery: OAuthDiscoveryState | undefined = input.saved?.discovery
  let tokens = input.saved?.tokens
  let expiresAt = input.saved?.expiresAt ?? null
  let verifier: string | undefined
  let authorizationUrl: string | undefined
  const fetchFn = providerFetch(input.url, input.issuerOrigin, input.signal)
  const provider: OAuthClientProvider = {
    redirectUrl: input.callback,
    clientMetadata: {
      redirect_uris: [input.callback],
      client_name: 'Quirky',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    },
    state: () => input.state ?? '',
    clientInformation: () => client,
    saveClientInformation(value) {
      client = value
    },
    discoveryState: () => discovery,
    saveDiscoveryState(value) {
      if (oauthEndpoint(value.authorizationServerUrl).origin !== input.issuerOrigin) {
        throw new Error('The resource named a different OAuth issuer.')
      }
      discovery = value
    },
    tokens: () => tokens,
    saveTokens(value) {
      if (
        value.token_type.toLowerCase() !== 'bearer' ||
        !/^[\x21-\x7e]+$/.test(value.access_token)
      ) {
        throw new Error('The provider did not return a usable bearer token.')
      }
      tokens = { ...value, refresh_token: value.refresh_token ?? tokens?.refresh_token }
      expiresAt = value.expires_in === undefined ? null : Date.now() + value.expires_in * 1000
    },
    redirectToAuthorization(url) {
      if (input.saved || oauthEndpoint(url.href).origin !== input.issuerOrigin) {
        throw new Error('The provider needs a new sign-in.')
      }
      authorizationUrl = url.href
    },
    saveCodeVerifier(value) {
      verifier = value
    },
    codeVerifier() {
      if (!verifier) {
        throw new Error('The authorization verifier is no longer available.')
      }
      return verifier
    }
  }
  return {
    async begin(): Promise<string> {
      const first = await fetchFn(input.url.href, {
        headers: { accept: 'application/json, text/event-stream' },
        method: 'HEAD'
      })
      await first.body?.cancel()
      const { scope, resourceMetadataUrl } = extractWWWAuthenticateParams(first)
      const outcome = await auth(provider, {
        serverUrl: input.url,
        scope,
        resourceMetadataUrl,
        fetchFn
      })
      if (outcome !== 'REDIRECT' || !authorizationUrl) {
        throw new Error('The MCP server did not offer browser sign-in.')
      }
      return authorizationUrl
    },
    async finish(authorizationCode?: string): Promise<McpOAuthGrant> {
      const outcome = await auth(provider, { serverUrl: input.url, authorizationCode, fetchFn })
      if (outcome !== 'AUTHORIZED' || !client || !discovery || !tokens) {
        throw new Error('The MCP OAuth exchange did not complete.')
      }
      return {
        version: 1,
        url: input.url.href,
        issuerOrigin: input.issuerOrigin,
        callback: input.callback,
        client,
        discovery,
        tokens,
        expiresAt
      }
    }
  }
}

export function mcpOAuthAccessHeader(tokens: OAuthTokens): string {
  return `Bearer ${tokens.access_token}`
}
