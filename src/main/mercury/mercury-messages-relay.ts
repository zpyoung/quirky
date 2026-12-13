// The only way a Mercury owner reaches a model. Each owner launch gets a loopback route and a
// random token in place of an API key; the relay checks that token, the profile's readiness, its
// model and a spend reservation on every request, then forwards just that Messages call to the
// fixed Anthropic endpoint under the profile's own key. A token is never a credential anywhere else.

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
import { Transform, pipeline } from 'node:stream'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import {
  MERCURY_MAX_OUTPUT_TOKENS,
  type MercuryObservedUsage,
  type MercurySpendGate,
  type MercurySpendRefusal
} from './mercury-spend-gate'

/** The one upstream a production relay forwards to. */
export const ANTHROPIC_MESSAGES_ENDPOINT = new URL('https://api.anthropic.com/v1/messages')
const ANTHROPIC_VERSION = '2023-06-01'
const MAX_REQUEST_BYTES = 8 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 64 * 1024
const MAX_SSE_LINE_BYTES = 256 * 1024
const UPSTREAM_IDLE_MS = 120_000
const ROUTE_PATH = /^\/r\/([0-9a-f]{32})\/v1\/messages$/
/** Top-level Messages fields the pinned gateway sends; any other field is refused. */
const ALLOWED_FIELDS = new Set([
  'model',
  'system',
  'messages',
  'max_tokens',
  'stream',
  'tools',
  'tool_choice',
  'temperature',
  'top_p',
  'top_k',
  'stop_sequences',
  'thinking',
  'output_config',
  'metadata'
])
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
    for (const route of [...this.routes.values()]) {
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
    route.revoked = true
    this.routes.delete(route.id)
    for (const call of [...this.inflight]) {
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
    if (!match || !route) {
      request.resume()
      refuse(response, 404, 'not_found_error', 'Not found.')
      return
    }
    if (!tokenMatches(request.headers['x-api-key'], route.token) || route.revoked) {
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
    const decision = this.deps.spend.reserve({
      profileKey: route.profileKey,
      model: admitted.model,
      maxOutputTokens: body.maxTokens,
      requestBytes: raw.length
    })
    if (!decision.ok) {
      refuse(response, 403, 'permission_error', spendRefusalText(decision.reason))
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
        this.deps.spend.settle(decision.reservation, observed ? usage : null)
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
      const send =
        this.upstream.request ??
        (this.upstream.url.protocol === 'https:' ? httpsRequest : httpRequest)
      const headers: OutgoingHttpHeaders = {
        'content-type': 'application/json',
        accept: stream ? 'text/event-stream' : 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        'x-api-key': apiKey,
        'user-agent': 'quirky-mercury-relay',
        'content-length': Buffer.byteLength(text)
      }
      const upstream = send(this.upstream.url, {
        method: 'POST',
        headers,
        timeout: UPSTREAM_IDLE_MS
      })
      const call = {
        routeId: route.id,
        abort: () => {
          upstream.destroy(new Error('route revoked'))
          response.destroy()
        }
      }
      this.inflight.add(call)
      const done = (): void => {
        this.inflight.delete(call)
        resolve()
      }
      // a caller that goes away cancels the upstream call it started
      response.once('close', () => {
        if (!response.writableFinished) {
          upstream.destroy()
        }
      })
      upstream.once('timeout', () => upstream.destroy(new Error('upstream idle')))
      upstream.once('error', () => {
        settle(false)
        if (!response.headersSent) {
          refuse(response, 502, 'api_error', 'Anthropic could not be reached.')
        } else {
          response.destroy()
        }
        done()
      })
      upstream.once('response', (answer) => {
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
            const fault = providerFault(status, error, answer.headers['retry-after'], this.now())
            this.deps.onProviderFault(route.profileKey, fault)
            unbilled(usage)
            settle(true)
            response.writeHead(status, forwarded)
            response.end(error ?? Buffer.alloc(0))
            done()
          })
          return
        }
        this.deps.onProviderFault(route.profileKey, null)
        response.writeHead(status, forwarded)
        const meter = usageMeter(usage, stream)
        pipeline(answer, meter, response, (error) => {
          settle(!error)
          done()
        })
      })
      upstream.end(text)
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

function refuse(response: ServerResponse, status: number, type: string, message: string): void {
  if (response.headersSent) {
    response.destroy()
    return
  }
  const body = JSON.stringify({ type: 'error', error: { type, message } })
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

type MessagesBody = { text: string; stream: boolean; maxTokens: number }

/** The request re-serialized from exactly the fields it may carry, or why it was refused. */
export function parseMessagesBody(raw: Buffer, model: string): MessagesBody | string {
  let value: unknown
  try {
    value = JSON.parse(raw.toString('utf8'))
  } catch {
    return 'The request body is not JSON.'
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'The request body must be a JSON object.'
  }
  const fields = Object.entries(value)
  const unknown = fields.find(([key]) => !ALLOWED_FIELDS.has(key))
  if (unknown) {
    return `Mercury may not send the ${unknown[0]} field.`
  }
  const body = Object.fromEntries(fields)
  if (body.model !== model) {
    return 'This profile may call only the model you chose for it.'
  }
  const maxTokens = body.max_tokens
  if (
    typeof maxTokens !== 'number' ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    maxTokens > MERCURY_MAX_OUTPUT_TOKENS
  ) {
    return `max_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
  }
  if (!Array.isArray(body.messages)) {
    return 'messages must be a list.'
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    return 'stream must be true or false.'
  }
  return { text: JSON.stringify(body), stream: body.stream === true, maxTokens }
}

/** A provider answer that changes what the profile may do next; null for any other failure. */
export function providerFault(
  status: number,
  body: Buffer | null,
  retryAfter: string | string[] | undefined,
  now: number
): MercuryProviderFault | null {
  const error = readErrorBody(body)
  if (status === 401 || error.type === 'authentication_error') {
    return { kind: 'credential-rejected', at: now, retryAt: null }
  }
  if (status === 402 || error.type === 'billing_error' || /credit balance/i.test(error.message)) {
    return { kind: 'credit-exhausted', at: now, retryAt: null }
  }
  if (status === 429 || error.type === 'rate_limit_error') {
    const seconds = typeof retryAfter === 'string' ? Number(retryAfter) : NaN
    return {
      kind: 'rate-limited',
      at: now,
      retryAt: Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : now + 60_000
    }
  }
  return null
}

function readErrorBody(body: Buffer | null): { type: string; message: string } {
  try {
    const parsed: unknown = body ? JSON.parse(body.toString('utf8')) : null
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = parsed.error
      if (typeof error === 'object' && error !== null) {
        const type = 'type' in error && typeof error.type === 'string' ? error.type : ''
        const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
        return { type, message }
      }
    }
  } catch {
    // an unreadable error body classifies by status alone
  }
  return { type: '', message: '' }
}

function spendRefusalText(reason: MercurySpendRefusal): string {
  switch (reason) {
    case 'unattended-unmetered':
      return 'Mercury runs only turns you send yourself until spending limits are available.'
    case 'turn-call-limit':
      return 'This turn reached the number of model calls one turn may make.'
    case 'output-limit':
      return 'This request asked for more output than one call may produce.'
  }
}

/** Passes the answer through unchanged and notes the usage Anthropic reports in it. */
function usageMeter(usage: MercuryObservedUsage, stream: boolean): Transform {
  let pending = ''
  let whole = ''
  const note = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) {
      return
    }
    const read = (key: string): number | null => {
      const field: unknown = key in value ? Reflect.get(value, key) : undefined
      return typeof field === 'number' ? field : null
    }
    usage.inputTokens = read('input_tokens') ?? usage.inputTokens
    usage.outputTokens = read('output_tokens') ?? usage.outputTokens
    usage.cacheReadTokens = read('cache_read_input_tokens') ?? usage.cacheReadTokens
    usage.cacheWriteTokens = read('cache_creation_input_tokens') ?? usage.cacheWriteTokens
  }
  const event = (line: string): void => {
    if (!line.startsWith('data:')) {
      return
    }
    try {
      const data: unknown = JSON.parse(line.slice(5))
      if (typeof data !== 'object' || data === null) {
        return
      }
      note('usage' in data ? data.usage : undefined)
      const message = 'message' in data ? data.message : undefined
      if (typeof message === 'object' && message !== null && 'usage' in message) {
        note(message.usage)
      }
    } catch {
      // a frame that isn't JSON carries no usage
    }
  }
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const text = chunk.toString('utf8')
      if (stream) {
        pending += text
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        if (pending.length > MAX_SSE_LINE_BYTES) {
          pending = ''
        }
        lines.forEach(event)
      } else if (whole.length < MAX_REQUEST_BYTES) {
        whole += text
      }
      callback(null, chunk)
    },
    flush(callback) {
      if (!stream && whole) {
        try {
          const parsed: unknown = JSON.parse(whole)
          if (typeof parsed === 'object' && parsed !== null && 'usage' in parsed) {
            note(parsed.usage)
          }
        } catch {
          // no usage in an unreadable body
        }
      }
      callback()
    }
  })
}
