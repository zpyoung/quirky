// The only way a Mercury owner reaches a model. Each owner launch gets a loopback route and a
// random token in place of a provider credential; the relay checks that token, protocol, model,
// readiness, attribution and a spend reservation on every request, then proxies the native call
// upstream under the launch's resolved authorization. A route token is worthless upstream, and no
// attribution header ever leaves the host.

import { randomBytes } from 'node:crypto'
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import type { MercuryConnection, MercuryProtocol } from '../../shared/mercury-connections'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import { readMercuryAttribution } from './mercury-spend-attribution'
import type { MercuryObservedUsage, MercurySpendGate } from './mercury-spend-gate'
import { classifyProviderFault, formatSanitizedProviderError } from './mercury-provider-wire'
import {
  BODY_PARSERS,
  PROTOCOL_BY_SUFFIX,
  PROTOCOL_PATH_SUFFIX,
  USAGE_METERS,
  readBoundedStream,
  resolveRouteUpstream,
  refuseSpend,
  refuseUnauthorized,
  routeTokenMatches,
  writeProtocolError,
  type InflightCall,
  type ResolvedUpstream,
  type UpstreamAuthorization
} from './mercury-wire-dispatch'

/** The one upstream a legacy Anthropic relay forwards to. */
export const ANTHROPIC_MESSAGES_ENDPOINT = new URL('https://api.anthropic.com/v1/messages')
const MAX_REQUEST_BYTES = 8 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 64 * 1024
const UPSTREAM_IDLE_MS = 120_000
const ROUTE_PATH = /^\/r\/([0-9a-f]{32})\/v1\/(messages|chat\/completions|responses)$/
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

/** Why a route refuses a call before anything reaches a provider. */
export type MercuryRouteRefusal = { status: 403 | 409 | 429 | 503; message: string }

export type MercuryUpstreamAuthorization = UpstreamAuthorization

export type MercuryRouteGrant = {
  profileKey: string
  credentialRef: string
  /** Read per request, so a model change or a pause applies to the next call at once. */
  admit: () => { model: string } | MercuryRouteRefusal
  connection?: MercuryConnection
  authorizeUpstream?: () => Promise<MercuryUpstreamAuthorization>
}

export type MercuryProviderRoute = {
  /** The launch this route serves; grants are minted for exactly one. */
  launchId: string
  /** Loopback base ending in `/v1/messages`, `/v1/chat/completions`, or `/v1/responses`. */
  baseUrl: string
  /** The owner's route token: random, scoped to this route, worthless upstream. */
  token: string
  revoke: () => void
}

export type MercuryMessagesUpstream = {
  url: URL
  /** Tests point a relay at a loopback fake; production always uses the fixed endpoint. */
  request?: typeof httpsRequest
}

export type MercuryMessagesRelayDeps = {
  openCredential: (credentialRef: string) => string | null
  spend: MercurySpendGate
  onProviderFault: (profileKey: string, fault: MercuryProviderFault | null) => void
  /** A launch's route is gone, so every grant minted for that launch ends with it. */
  onRouteRevoked?: (launchId: string) => void
  upstream?: MercuryMessagesUpstream
  now?: () => number
}

type Route = {
  id: string
  token: Buffer
  revoked: boolean
  profileKey: string
  credentialRef: string
  admit: MercuryRouteGrant['admit']
  protocol: MercuryProtocol
  connection: MercuryConnection | undefined
  authorizeUpstream: MercuryRouteGrant['authorizeUpstream']
}

export class MercuryMessagesRelay {
  private server: Server | null = null
  private listening: Promise<number> | null = null
  private readonly routes = new Map<string, Route>()
  private readonly inflight = new Set<InflightCall>()
  private readonly upstream: MercuryMessagesUpstream

  constructor(private readonly deps: MercuryMessagesRelayDeps) {
    this.upstream = deps.upstream ?? { url: ANTHROPIC_MESSAGES_ENDPOINT }
  }

  /** A fresh route for one owner launch. Revoking it ends its calls in flight too. */
  async issue(grant: MercuryRouteGrant): Promise<MercuryProviderRoute> {
    if (grant.connection && !grant.authorizeUpstream) {
      throw new Error('A native connection requires its own upstream authorization.')
    }
    const connection = grant.connection ? structuredClone(grant.connection) : undefined
    const port = await this.listen()
    const id = randomBytes(16).toString('hex')
    const token = randomBytes(32).toString('base64url')
    const protocol: MercuryProtocol = connection?.protocol ?? 'messages'
    const route: Route = {
      id,
      token: Buffer.from(token),
      revoked: false,
      profileKey: grant.profileKey,
      credentialRef: grant.credentialRef,
      admit: grant.admit,
      protocol,
      connection,
      authorizeUpstream: grant.authorizeUpstream
    }
    this.routes.set(id, route)
    return {
      launchId: id,
      baseUrl: `http://127.0.0.1:${port}/r/${id}${PROTOCOL_PATH_SUFFIX[protocol]}`,
      token,
      revoke: () => this.revokeRoute(route)
    }
  }

  revokeProfile(profileKey: string): void {
    for (const route of this.routes.values()) {
      if (route.profileKey === profileKey) {
        this.revokeRoute(route)
      }
    }
  }

  revokeCredential(credentialRef: string): void {
    for (const route of this.routes.values()) {
      if (route.credentialRef === credentialRef) {
        this.revokeRoute(route)
      }
    }
  }

  async close(): Promise<void> {
    for (const route of this.routes.values()) {
      this.revokeRoute(route)
    }
    const server = this.server
    this.server = null
    this.listening = null
    if (server) {
      server.closeAllConnections()
      const { promise, resolve } = Promise.withResolvers<void>()
      server.close(() => resolve())
      await promise
    }
  }

  private revokeRoute(route: Route): void {
    if (!route.revoked) {
      this.deps.onRouteRevoked?.(route.id)
    }
    route.revoked = true
    this.routes.delete(route.id)
    for (const call of this.inflight) {
      if (call.routeId === route.id) {
        call.abort()
      }
    }
  }

  private listen(): Promise<number> {
    if (!this.listening) {
      const { promise, resolve, reject } = Promise.withResolvers<number>()
      const server = createServer((request, response) => {
        void this.handle(request, response).catch(() => {
          writeProtocolError(
            response,
            502,
            'api_error',
            'The Mercury relay failed this request.',
            'messages'
          )
        })
      })
      server.headersTimeout = 10_000
      server.requestTimeout = 60_000
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address === null || typeof address === 'string') {
          reject(new Error('The Mercury relay did not bind a loopback port.'))
          return
        }
        this.server = server
        resolve(address.port)
      })
      this.listening = promise
    }
    return this.listening
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const match = request.method === 'POST' ? ROUTE_PATH.exec(request.url ?? '') : null
    if (!match) {
      request.resume()
      writeProtocolError(response, 404, 'not_found_error', 'Not found.', 'messages')
      return
    }
    const [, id, suffix] = match
    const pathProtocol = PROTOCOL_BY_SUFFIX[suffix]
    const route = this.routes.get(id)
    // a revoked route or another launch's route reads as an auth failure, so the owner fails closed
    if (!route || route.revoked) {
      request.resume()
      refuseUnauthorized(response, pathProtocol)
      return
    }
    if (route.protocol !== pathProtocol) {
      request.resume()
      writeProtocolError(response, 404, 'not_found_error', 'Not found.', pathProtocol)
      return
    }
    if (!routeTokenMatches(request.headers, route.protocol, route.token)) {
      request.resume()
      refuseUnauthorized(response, route.protocol)
      return
    }
    const admitted = route.admit()
    if ('status' in admitted) {
      request.resume()
      writeProtocolError(
        response,
        admitted.status,
        'permission_error',
        admitted.message,
        route.protocol
      )
      return
    }
    const raw = await readBoundedStream(request, MAX_REQUEST_BYTES)
    if (raw === null) {
      writeProtocolError(
        response,
        413,
        'request_too_large',
        'The request is larger than Mercury may send.',
        route.protocol
      )
      return
    }
    if (route.revoked || response.destroyed) {
      refuseUnauthorized(response, route.protocol)
      return
    }
    const body = BODY_PARSERS[route.protocol](raw, admitted.model, route.connection)
    if (typeof body === 'string') {
      writeProtocolError(response, 400, 'invalid_request_error', body, route.protocol)
      return
    }
    if (route.connection && (body.unsafeTools || body.shape === null)) {
      writeProtocolError(
        response,
        400,
        'invalid_request_error',
        'Mercury may use only safe client tools and bounded inputs.',
        route.protocol
      )
      return
    }
    const attribution = readMercuryAttribution(request.headers)
    if ('refused' in attribution) {
      refuseSpend(response, attribution.refused, route.protocol)
      return
    }
    const decision = this.deps.spend.reserve({
      ...attribution,
      profileKey: route.profileKey,
      launchId: route.id,
      model: admitted.model,
      shape: body.shape
    })
    if (!decision.ok) {
      refuseSpend(response, decision.reason, route.protocol)
      return
    }
    let settled = false
    const usage: MercuryObservedUsage = {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null
    }
    const settle = (observed: boolean): void => {
      if (!settled) {
        settled = true
        this.deps.spend.settle(decision.attemptId, observed ? usage : null)
      }
    }
    const resolved = await resolveRouteUpstream({
      route,
      defaultUrl: this.upstream.url,
      openCredential: (ref) => this.deps.openCredential(ref),
      inflight: this.inflight,
      response,
      onUnbilled: () => {
        unbilled(usage)
        settle(true)
      }
    })
    if (!resolved) {
      return
    }
    await this.forward(route, response, body.text, body.stream, resolved, usage, settle)
  }

  /**
   * Sends one reserved call and settles it exactly once: as unbilled when the provider refused it
   * with a 4xx or it never left, with its usage when it completed, and as uncertain when a 5xx,
   * a cut connection or a revocation leaves what was billed unknown. Never throws.
   */
  private forward(
    route: Route,
    response: ServerResponse,
    text: string,
    stream: boolean,
    resolved: ResolvedUpstream,
    usage: MercuryObservedUsage,
    settle: (observed: boolean) => void
  ): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    let call: InflightCall | null = null
    let finished = false
    const done = (): void => {
      if (!finished) {
        finished = true
        if (call) {
          this.inflight.delete(call)
        }
        resolve()
      }
    }
    if (route.revoked || response.destroyed) {
      unbilled(usage)
      settle(true)
      refuseUnauthorized(response, route.protocol)
      done()
      return promise
    }
    let upstream: ReturnType<typeof httpsRequest>
    try {
      const send =
        this.upstream.request ?? (resolved.url.protocol === 'https:' ? httpsRequest : httpRequest)
      upstream = send(resolved.url, {
        method: 'POST',
        headers: {
          ...resolved.headers,
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
          'content-length': Buffer.byteLength(text)
        },
        timeout: UPSTREAM_IDLE_MS
      })
    } catch {
      unbilled(usage)
      settle(true)
      writeProtocolError(
        response,
        502,
        'api_error',
        'The Mercury relay could not send this request.',
        route.protocol
      )
      done()
      return promise
    }
    const active: InflightCall = {
      routeId: route.id,
      abort: () => {
        upstream.destroy(new Error('route revoked'))
        response.destroy()
      }
    }
    call = active
    this.inflight.add(active)
    // a caller that goes away cancels the upstream call it started, which leaves its usage unknown
    response.once('close', () => {
      if (!response.writableFinished) {
        upstream.destroy()
        settle(false)
        done()
      }
    })
    upstream.once('timeout', () => upstream.destroy(new Error('upstream idle')))
    upstream.once('error', () => {
      settle(false)
      const target =
        route.protocol === 'messages' &&
        (!route.connection || route.connection.provider === 'anthropic')
          ? 'Anthropic'
          : 'The provider'
      writeProtocolError(
        response,
        502,
        'api_error',
        `${target} could not be reached.`,
        route.protocol
      )
      done()
    })
    upstream.once('response', (answer) =>
      this.answer(route, response, answer, stream, resolved.secrets, usage, settle, done)
    )
    upstream.end(text)
    return promise
  }

  private answer(
    route: Route,
    response: ServerResponse,
    answer: IncomingMessage,
    stream: boolean,
    secrets: readonly string[],
    usage: MercuryObservedUsage,
    settle: (observed: boolean) => void,
    done: () => void
  ): void {
    const status = answer.statusCode ?? 502
    const isAnthropic =
      route.protocol === 'messages' &&
      (!route.connection || route.connection.provider === 'anthropic')
    if (status >= 300 && status < 400) {
      answer.resume()
      unbilled(usage)
      settle(true)
      const target = isAnthropic ? 'Anthropic' : 'The provider'
      writeProtocolError(
        response,
        502,
        'api_error',
        `${target} answered with a redirect, which Mercury never follows.`,
        route.protocol
      )
      done()
      return
    }
    const forwarded: OutgoingHttpHeaders = {}
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = answer.headers[name]
      if (value !== undefined) {
        forwarded[name] = value
      }
    }
    if (status >= 400) {
      void readBoundedStream(answer, MAX_ERROR_BODY_BYTES).then((error) => {
        if (status < 500) {
          if (!route.revoked) {
            this.deps.onProviderFault(
              route.profileKey,
              classifyProviderFault(status, error, answer.headers['retry-after'], this.now())
            )
          }
          unbilled(usage)
          settle(true)
        } else {
          // a server error may follow work the provider already billed
          settle(false)
        }
        const label = isAnthropic ? 'Anthropic' : 'Provider'
        const body = formatSanitizedProviderError(route.protocol, status, error, secrets, label)
        if (!response.headersSent && !response.destroyed) {
          response.writeHead(status, {
            ...forwarded,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body)
          })
          response.end(body)
        }
        done()
      })
      return
    }
    this.deps.onProviderFault(route.profileKey, null)
    response.writeHead(status, forwarded)
    const contentType =
      typeof answer.headers['content-type'] === 'string'
        ? answer.headers['content-type'].toLowerCase()
        : ''
    const meterStream = stream && !contentType.includes('application/json')
    pipeline(answer, USAGE_METERS[route.protocol](usage, meterStream), response, (error) => {
      settle(!error)
      done()
    })
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** A provider bills nothing for a refused request. */
function unbilled(usage: MercuryObservedUsage): void {
  usage.inputTokens = 0
  usage.outputTokens = 0
}
