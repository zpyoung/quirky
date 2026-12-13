// The only way a Mercury owner reaches a model. Each owner launch gets a loopback route and a
// random token in place of an API key; the relay checks that token, the profile's readiness, its
// model, the call's attribution and a spend reservation on every request, then forwards just that
// Messages call to the fixed Anthropic endpoint under the profile's own key. A token is never a
// credential anywhere else, and no attribution header ever goes upstream.

import { randomBytes, timingSafeEqual } from 'node:crypto'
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
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import { mercurySpendRefusalText, type MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercuryObservedUsage, MercurySpendGate } from './mercury-spend-gate'
import {
  parseMessagesBody,
  providerFault,
  sanitizedProviderError,
  usageMeter
} from './mercury-messages-wire'
import { readMercuryAttribution } from './mercury-spend-attribution'

/** The one upstream a production relay forwards to. */
export const ANTHROPIC_MESSAGES_ENDPOINT = new URL('https://api.anthropic.com/v1/messages')
const ANTHROPIC_VERSION = '2023-06-01'
const MAX_REQUEST_BYTES = 8 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 64 * 1024
const UPSTREAM_IDLE_MS = 120_000
const ROUTE_PATH = /^\/r\/([0-9a-f]{32})\/v1\/messages$/
const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'request-id',
  'retry-after',
  'anthropic-ratelimit-requests-remaining',
  'anthropic-ratelimit-tokens-remaining'
]

/** Why a route refuses a call before anything reaches Anthropic. */
export type MercuryRouteRefusal = { status: 403 | 409 | 429 | 503; message: string }

export type MercuryRouteGrant = {
  profileKey: string
  credentialRef: string
  /** Read per request, so a model change or a pause applies to the next call at once. */
  admit: () => { model: string } | MercuryRouteRefusal
}

export type MercuryProviderRoute = {
  /** The launch this route serves; grants are minted for exactly one. */
  launchId: string
  /** What the owner's provider settings name: a loopback base ending in `/v1/messages`. */
  baseUrl: string
  /** The owner's `HERMES_RUST_API_KEY`: random, scoped to this route, worthless upstream. */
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

type Route = MercuryRouteGrant & { id: string; token: Buffer; revoked: boolean }

export class MercuryMessagesRelay {
  private server: Server | null = null
  private listening: Promise<number> | null = null
  private readonly routes = new Map<string, Route>()
  private readonly inflight = new Set<{ routeId: string; abort: () => void }>()
  private readonly upstream: MercuryMessagesUpstream

  constructor(private readonly deps: MercuryMessagesRelayDeps) {
    this.upstream = deps.upstream ?? { url: ANTHROPIC_MESSAGES_ENDPOINT }
  }

  /** A fresh route for one owner launch. Revoking it ends its calls in flight too. */
  async issue(grant: MercuryRouteGrant): Promise<MercuryProviderRoute> {
    const port = await this.listen()
    const id = randomBytes(16).toString('hex')
    const token = randomBytes(32).toString('base64url')
    const route: Route = { ...grant, id, token: Buffer.from(token), revoked: false }
    this.routes.set(id, route)
    return {
      launchId: id,
      baseUrl: `http://127.0.0.1:${port}/r/${id}/v1/messages`,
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
      await new Promise<void>((resolve) => server.close(() => resolve()))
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
    this.listening ??= new Promise<number>((resolve, reject) => {
      const server = createServer((request, response) => {
        void this.handle(request, response).catch(() => {
          refuse(response, 502, 'api_error', 'The Mercury relay failed this request.')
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
    })
    return this.listening
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const match = request.method === 'POST' ? ROUTE_PATH.exec(request.url ?? '') : null
    const route = match ? this.routes.get(match[1]) : undefined
    if (!match) {
      request.resume()
      refuse(response, 404, 'not_found_error', 'Not found.')
      return
    }
    // a revoked route or another launch's route reads as an auth failure, so the owner fails closed
    if (!route || route.revoked || !tokenMatches(request.headers['x-api-key'], route.token)) {
      request.resume()
      refuse(response, 401, 'authentication_error', 'This Mercury route is not authorized.')
      return
    }
    const admitted = route.admit()
    if ('status' in admitted) {
      request.resume()
      refuse(response, admitted.status, 'permission_error', admitted.message)
      return
    }
    const raw = await readBounded(request, MAX_REQUEST_BYTES)
    if (raw === null) {
      refuse(response, 413, 'request_too_large', 'The request is larger than Mercury may send.')
      return
    }
    const body = parseMessagesBody(raw, admitted.model)
    if (typeof body === 'string') {
      refuse(response, 400, 'invalid_request_error', body)
      return
    }
    const attribution = readMercuryAttribution(request.headers)
    if ('refused' in attribution) {
      refuseSpend(response, attribution.refused)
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
      refuseSpend(response, decision.reason)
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
    let apiKey: string | null
    try {
      apiKey = route.revoked ? null : this.deps.openCredential(route.credentialRef)
    } catch {
      apiKey = null
    }
    if (apiKey === null) {
      unbilled(usage)
      settle(true)
      refuse(response, 401, 'authentication_error', 'This profile has no usable API key.')
      return
    }
    await this.forward(route, response, body.text, body.stream, apiKey, usage, settle)
  }

  /**
   * Sends one reserved call and settles it exactly once: as unbilled when Anthropic refused it with
   * a 4xx or it never left, with its usage when it completed, and as uncertain when a 5xx, a cut
   * connection or a revocation leaves what was billed unknown. Never throws.
   */
  private forward(
    route: Route,
    response: ServerResponse,
    text: string,
    stream: boolean,
    apiKey: string,
    usage: MercuryObservedUsage,
    settle: (observed: boolean) => void
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      let call: { routeId: string; abort: () => void } | null = null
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
      const unsent = (): void => {
        unbilled(usage)
        settle(true)
        refuse(response, 502, 'api_error', 'The Mercury relay could not send this request.')
        done()
      }
      let upstream: ReturnType<typeof httpsRequest>
      try {
        const send =
          this.upstream.request ??
          (this.upstream.url.protocol === 'https:' ? httpsRequest : httpRequest)
        upstream = send(this.upstream.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: stream ? 'text/event-stream' : 'application/json',
            'anthropic-version': ANTHROPIC_VERSION,
            'x-api-key': apiKey,
            'user-agent': 'quirky-mercury-relay',
            'content-length': Buffer.byteLength(text)
          },
          timeout: UPSTREAM_IDLE_MS
        })
      } catch {
        unsent()
        return
      }
      const active = {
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
        refuse(response, 502, 'api_error', 'Anthropic could not be reached.')
        done()
      })
      upstream.once('response', (answer) =>
        this.answer(route, response, answer, stream, usage, settle, done)
      )
      upstream.end(text)
    })
  }

  private answer(
    route: Route,
    response: ServerResponse,
    answer: IncomingMessage,
    stream: boolean,
    usage: MercuryObservedUsage,
    settle: (observed: boolean) => void,
    done: () => void
  ): void {
    const status = answer.statusCode ?? 502
    if (status >= 300 && status < 400) {
      answer.resume()
      unbilled(usage)
      settle(true)
      refuse(
        response,
        502,
        'api_error',
        'Anthropic answered with a redirect, which Mercury never follows.'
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
      void readBounded(answer, MAX_ERROR_BODY_BYTES).then((error) => {
        if (status < 500) {
          this.deps.onProviderFault(
            route.profileKey,
            providerFault(status, error, answer.headers['retry-after'], this.now())
          )
          unbilled(usage)
          settle(true)
        } else {
          // a server error may follow work Anthropic already billed
          settle(false)
        }
        const body = sanitizedProviderError(status, error)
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
    pipeline(answer, usageMeter(usage, stream), response, (error) => {
      settle(!error)
      done()
    })
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** Anthropic bills nothing for a refused request. */
function unbilled(usage: MercuryObservedUsage): void {
  usage.inputTokens = 0
  usage.outputTokens = 0
}

function tokenMatches(header: string | string[] | undefined, token: Buffer): boolean {
  if (typeof header !== 'string') {
    return false
  }
  const presented = Buffer.from(header)
  return presented.length === token.length && timingSafeEqual(presented, token)
}

/** A spending refusal the owner must treat as final for that call: no retry and no other route. */
function refuseSpend(response: ServerResponse, reason: MercurySpendRefusal): void {
  refuse(response, 403, 'permission_error', mercurySpendRefusalText(reason), reason)
}

function refuse(
  response: ServerResponse,
  status: number,
  type: string,
  message: string,
  spendRefusal?: MercurySpendRefusal
): void {
  if (response.destroyed) {
    return
  }
  if (response.headersSent) {
    response.destroy()
    return
  }
  const error = spendRefusal
    ? { type, message, quirky_spend_refusal: spendRefusal }
    : { type, message }
  const body = JSON.stringify({ type: 'error', error })
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body)
  })
  response.end(body)
}

function readBounded(stream: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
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
  })
}
