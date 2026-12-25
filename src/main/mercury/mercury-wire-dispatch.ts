// Protocol dispatch, route token verification, upstream URL/header sanitization, and bounded
// stream reading for MercuryMessagesRelay.

import { mercurySpendRefusalText, type MercurySpendRefusal } from '../../shared/mercury-spend'
import { timingSafeEqual } from 'node:crypto'
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse
} from 'node:http'
import type { Transform } from 'node:stream'
import type { MercuryConnection, MercuryProtocol } from '../../shared/mercury-connections'
import { chatUsageMeter, parseChatBody } from './mercury-chat-wire'
import { parseMessagesBody, usageMeter } from './mercury-messages-wire'
import { parseResponsesBody, responsesUsageMeter } from './mercury-responses-wire'
import type { MercuryObservedUsage } from './mercury-spend-gate'
import { formatWireError, type ParsedWireBody } from './mercury-provider-wire'

export const PROTOCOL_BY_SUFFIX: Record<string, MercuryProtocol> = {
  messages: 'messages',
  'chat/completions': 'chat',
  responses: 'responses'
}

export const PROTOCOL_PATH_SUFFIX: Record<MercuryProtocol, string> = {
  messages: '/v1/messages',
  chat: '/v1/chat/completions',
  responses: '/v1/responses'
}

export const BODY_PARSERS: Record<
  MercuryProtocol,
  (raw: Buffer, model: string, connection?: MercuryConnection) => ParsedWireBody | string
> = {
  messages: parseMessagesBody,
  chat: parseChatBody,
  responses: parseResponsesBody
}

export const USAGE_METERS: Record<
  MercuryProtocol,
  (usage: MercuryObservedUsage, stream: boolean) => Transform
> = {
  messages: usageMeter,
  chat: chatUsageMeter,
  responses: responsesUsageMeter
}

const BLOCKED_UPSTREAM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'content-type',
  'accept'
])

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'request-id',
  'x-request-id',
  'openai-processing-ms',
  'openai-version',
  'retry-after',
  'retry-after-ms',
  'anthropic-ratelimit-requests-remaining',
  'anthropic-ratelimit-tokens-remaining',
  'x-ratelimit-limit-requests',
  'x-ratelimit-limit-tokens',
  'x-ratelimit-remaining-requests',
  'x-ratelimit-remaining-tokens',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens'
]

const NON_SECRET_REQUEST_HEADERS = new Set([
  'user-agent',
  'anthropic-version',
  'openai-beta',
  'openai-organization',
  'openai-project',
  'http-referer',
  'x-title'
])

export function isAllowedUpstreamUrl(url: URL): boolean {
  if (!(url instanceof URL) || url.username !== '' || url.password !== '') {
    return false
  }
  if (url.protocol === 'https:') {
    return true
  }
  if (url.protocol === 'http:') {
    return (
      url.hostname === '127.0.0.1' ||
      url.hostname === 'localhost' ||
      url.hostname === '[::1]' ||
      url.hostname === '::1'
    )
  }
  return false
}

export function sanitizeUpstreamHeaders(raw: Record<string, string>): {
  headers: OutgoingHttpHeaders
  secrets: string[]
} {
  const headers: OutgoingHttpHeaders = { 'user-agent': 'quirky-mercury-relay' }
  const secrets: string[] = []
  for (const [name, value] of Object.entries(raw)) {
    const lower = name.toLowerCase()
    if (BLOCKED_UPSTREAM_HEADERS.has(lower) || lower.startsWith('x-quirky-')) {
      continue
    }
    headers[lower] = value
    if (!NON_SECRET_REQUEST_HEADERS.has(lower) && value.length >= 4) {
      secrets.push(value)
      const bearer = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)
      if (bearer && bearer[1].trim().length >= 4) {
        secrets.push(bearer[1].trim())
      }
    }
  }
  return { headers, secrets }
}

export function forwardedResponseHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const forwarded: OutgoingHttpHeaders = {}
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = headers[name]
    if (value !== undefined) {
      forwarded[name] = value
    }
  }
  return forwarded
}

export function routeTokenMatches(
  headers: IncomingHttpHeaders,
  protocol: MercuryProtocol,
  token: Buffer
): boolean {
  let presented: string | undefined
  if (protocol === 'messages') {
    if (typeof headers['x-api-key'] !== 'string') {
      return false
    }
    presented = headers['x-api-key']
  } else {
    if (typeof headers.authorization !== 'string') {
      return false
    }
    const match = /^Bearer ([^\s]+)$/i.exec(headers.authorization)
    if (!match) {
      return false
    }
    presented = match[1]
  }
  const bytes = Buffer.from(presented)
  return bytes.length === token.length && timingSafeEqual(bytes, token)
}

export function readBoundedStream(stream: IncomingMessage, limit: number): Promise<Buffer | null> {
  const { promise, resolve } = Promise.withResolvers<Buffer | null>()
  const chunks: Buffer[] = []
  let size = 0
  let over = false
  stream.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > limit) {
      over = true
      chunks.length = 0
      return
    }
    chunks.push(chunk)
  })
  stream.once('end', () => resolve(over ? null : Buffer.concat(chunks)))
  stream.once('error', () => resolve(null))
  stream.once('aborted', () => resolve(null))
  return promise
}

export type UpstreamAuthorization = { url: URL; headers: Record<string, string> }
export type ResolvedUpstream = { url: URL; headers: OutgoingHttpHeaders; secrets: string[] }
export type InflightCall = { routeId: string; abort: () => void }

const ANTHROPIC_VERSION = '2023-06-01'

export function writeProtocolError(
  response: ServerResponse,
  status: number,
  type: string,
  message: string,
  protocol: MercuryProtocol,
  spendRefusal?: string
): void {
  if (response.destroyed || response.writableFinished) {
    return
  }
  if (response.headersSent) {
    response.destroy()
    return
  }
  const body = formatWireError(protocol, type, message, spendRefusal)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body)
  })
  response.end(body)
}

export async function resolveRouteUpstream(params: {
  route: {
    id: string
    revoked: boolean
    credentialRef: string
    protocol: MercuryProtocol
    authorizeUpstream?: () => Promise<UpstreamAuthorization>
  }
  defaultUrl: URL
  openCredential: (credentialRef: string) => string | null
  inflight: Set<InflightCall>
  response: ServerResponse
  onUnbilled: () => void
}): Promise<ResolvedUpstream | null> {
  const { route, defaultUrl, openCredential, inflight, response, onUnbilled } = params
  const refuseAuth = (message: string): null => {
    onUnbilled()
    writeProtocolError(response, 401, 'authentication_error', message, route.protocol)
    return null
  }
  if (!route.authorizeUpstream) {
    let apiKey: string | null
    try {
      apiKey = route.revoked ? null : openCredential(route.credentialRef)
    } catch {
      apiKey = null
    }
    if (apiKey === null) {
      return refuseAuth('This profile has no usable API key.')
    }
    const headers: OutgoingHttpHeaders =
      route.protocol === 'messages'
        ? {
            'anthropic-version': ANTHROPIC_VERSION,
            'x-api-key': apiKey,
            'user-agent': 'quirky-mercury-relay'
          }
        : { authorization: `Bearer ${apiKey}`, 'user-agent': 'quirky-mercury-relay' }
    return { url: defaultUrl, headers, secrets: [apiKey] }
  }

  let abortedByRevoke = false
  let closedByClient = false
  const pendingAuth: InflightCall = {
    routeId: route.id,
    abort: () => {
      abortedByRevoke = true
      refuseAuth('This Mercury route is not authorized.')
    }
  }
  inflight.add(pendingAuth)
  const onClose = (): void => {
    if (!response.writableFinished) {
      closedByClient = true
      onUnbilled()
    }
  }
  response.once('close', onClose)
  let authorized: UpstreamAuthorization | null = null
  try {
    if (!route.revoked && !response.destroyed) {
      authorized = await route.authorizeUpstream()
    }
  } catch {
    authorized = null
  } finally {
    inflight.delete(pendingAuth)
    response.off('close', onClose)
  }

  if (abortedByRevoke) {
    return null
  }
  if (closedByClient || route.revoked || response.destroyed || response.writableFinished) {
    return refuseAuth('This Mercury route is not authorized.')
  }
  if (!authorized || typeof authorized.headers !== 'object' || authorized.headers === null) {
    return refuseAuth('This profile has no usable API key.')
  }
  if (!isAllowedUpstreamUrl(authorized.url)) {
    onUnbilled()
    writeProtocolError(
      response,
      502,
      'api_error',
      'The Mercury relay could not send this request.',
      route.protocol
    )
    return null
  }
  const { headers, secrets } = sanitizeUpstreamHeaders(authorized.headers)
  return { url: authorized.url, headers, secrets }
}

/** A spending refusal the owner must treat as final for that call: no retry and no other route. */
export function refuseSpend(
  response: ServerResponse,
  reason: MercurySpendRefusal,
  protocol: MercuryProtocol
): void {
  writeProtocolError(
    response,
    403,
    'permission_error',
    mercurySpendRefusalText(reason),
    protocol,
    reason
  )
}

export function refuseUnauthorized(response: ServerResponse, protocol: MercuryProtocol): void {
  writeProtocolError(
    response,
    401,
    'authentication_error',
    'This Mercury route is not authorized.',
    protocol
  )
}
