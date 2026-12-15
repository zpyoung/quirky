// Shared wire helpers across Anthropic Messages, OpenAI Chat Completions, and OpenAI Responses:
// request parsing shapes, provider fault classification, error redaction, and SSE/JSON metering.

import type { IncomingHttpHeaders } from 'node:http'
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { MercuryProtocol } from '../../shared/mercury-connections'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import type { MercuryCallShape } from './mercury-spend-prices'

export const MAX_BODY_SCAN_BYTES = 8 * 1024 * 1024
export const MAX_SSE_LINE_BYTES = 8 * 1024 * 1024

const MAX_ERROR_MESSAGE_CHARS = 500
const KNOWN_ERROR_TYPES = new Set([
  'invalid_request_error',
  'authentication_error',
  'billing_error',
  'permission_error',
  'not_found_error',
  'request_too_large',
  'rate_limit_error',
  'api_error',
  'overloaded_error',
  'server_error',
  'insufficient_quota',
  'tokens',
  'requests'
])
const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /sk-(?:proj-|svcacct-|or-v1-|or-)?[A-Za-z0-9_-]{12,}/g,
  /xai-[A-Za-z0-9_-]{12,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{6,})?/g
]
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
const QUOTED_SECRET_PATTERN =
  /(["']?(?:refresh_token|access_token|client_secret|api_key)["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{8,}/gi

/** `shape` is null when nothing bounds what the request could bill. */
export type ParsedWireBody = {
  text: string
  stream: boolean
  maxTokens: number
  shape: MercuryCallShape | null
  unsafeTools: boolean
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null
}

export function parseJsonObject(
  raw: Buffer
): { value: Record<string, unknown> } | { error: string } {
  let value: unknown
  try {
    value = JSON.parse(raw.toString('utf8'))
  } catch {
    return { error: 'The request body is not JSON.' }
  }
  if (!isPlainObject(value)) {
    return { error: 'The request body must be a JSON object.' }
  }
  return { value }
}

/** Recursively collects `type` strings from arrays of content blocks up to depth 4. */
export function collectBlockTypes(content: unknown, out: string[], depth = 0): void {
  if (!Array.isArray(content) || depth > 4) {
    return
  }
  for (const block of content) {
    if (!isPlainObject(block)) {
      continue
    }
    const type = block.type
    out.push(typeof type === 'string' ? type : '')
    collectBlockTypes(block.content, out, depth + 1)
  }
}

export function readPositiveNumber(container: unknown, key: string): number | null {
  if (!isPlainObject(container) || !Object.hasOwn(container, key)) {
    return null
  }
  const value = container[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

type ErrorInfo = { type: string; code: string; message: string }

function readErrorInfo(body: Buffer | null): ErrorInfo {
  try {
    const parsed: unknown = body ? JSON.parse(body.toString('utf8')) : null
    if (!isPlainObject(parsed)) {
      return { type: '', code: '', message: '' }
    }
    const nested = parsed.error
    if (isPlainObject(nested)) {
      const type = typeof nested.type === 'string' ? nested.type : ''
      const code = typeof nested.code === 'string' ? nested.code : ''
      const message = typeof nested.message === 'string' ? nested.message : ''
      return { type, code, message }
    }
    const message =
      typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.detail === 'string'
          ? parsed.detail
          : ''
    return { type: '', code: '', message }
  } catch {
    // an unreadable error body classifies by status alone
  }
  return { type: '', code: '', message: '' }
}

function retryTime(headers: IncomingHttpHeaders, now: number): number | null {
  const retryAfter = headers['retry-after']
  const raw = typeof retryAfter === 'string' ? retryAfter.trim() : ''
  if (raw !== '') {
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds >= 0 && seconds * 1000 + now < 8.64e15) {
      return now + seconds * 1000
    }
    const dateMs = Date.parse(raw)
    if (Number.isFinite(dateMs)) {
      return Math.max(now, dateMs)
    }
  }
  const milliseconds = Number(headers['retry-after-ms'])
  if (milliseconds >= 0 && milliseconds + now < 8.64e15) {
    return now + milliseconds
  }
  let reset: number | null = null
  for (const key of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
    const value = headers[key]
    if (!value || typeof value !== 'string') {
      continue
    }
    const duration =
      /^(?:(\d{1,5})h)?(?:(\d{1,6})m)?(?:(\d{1,8}(?:\.\d+)?)s)?(?:(\d{1,9})ms)?$/.exec(value)
    if (duration) {
      const [, hours = '0', minutes = '0', seconds = '0', ms = '0'] = duration
      const delay = (+hours * 3600 + +minutes * 60 + +seconds) * 1000 + +ms
      reset = Math.max(reset ?? now, now + Math.ceil(delay))
    }
  }
  return reset
}

/** A provider answer that changes what the profile may do next; null for any other failure. */
export function classifyProviderFault(
  status: number,
  body: Buffer | null,
  headers: IncomingHttpHeaders,
  now: number
): MercuryProviderFault | null {
  const error = readErrorInfo(body)
  if (
    status === 401 ||
    error.type === 'authentication_error' ||
    error.code === 'invalid_api_key' ||
    error.code === 'expired_token' ||
    error.code === 'token_expired' ||
    error.code === 'authentication_error'
  ) {
    return { kind: 'credential-rejected', at: now, retryAt: null }
  }
  if (
    status === 402 ||
    error.type === 'billing_error' ||
    error.type === 'insufficient_quota' ||
    error.code === 'insufficient_quota' ||
    error.code === 'billing_hard_limit_reached' ||
    error.code === 'quota_exceeded' ||
    error.code === 'credit_exhausted' ||
    /credit balance|insufficient[_ ]quota|exceeded your current quota|billing hard limit|out of credits|insufficient credits/i.test(
      error.message
    )
  ) {
    return { kind: 'credit-exhausted', at: now, retryAt: retryTime(headers, now) }
  }
  if (
    status === 429 ||
    error.type === 'rate_limit_error' ||
    error.type === 'rate_limit_exceeded' ||
    error.type === 'too_many_requests' ||
    error.code === 'rate_limit_exceeded' ||
    error.code === 'rate_limit'
  ) {
    return {
      kind: 'rate-limited',
      at: now,
      retryAt: retryTime(headers, now) ?? now + 60_000
    }
  }
  return null
}

export function redactSecretText(text: string, secrets: readonly string[] = []): string {
  let out = text
  if (secrets.length > 0) {
    const ordered = [...new Set(secrets)]
      .filter((secret) => secret.length >= 4)
      .sort((a, b) => b.length - a.length)
    for (const secret of ordered) {
      out = out.split(secret).join('[redacted]')
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[redacted]')
  }
  out = out.replace(BEARER_PATTERN, 'Bearer [redacted]')
  out = out.replace(QUOTED_SECRET_PATTERN, '$1[redacted]')
  return out
}

/**
 * The error the owner sees for an upstream failure: a known error type, and a bounded message
 * with anything key-shaped or secret-bearing removed. Nothing else from the body, its headers
 * or its request is passed on.
 */
export function formatSanitizedProviderError(
  protocol: MercuryProtocol,
  status: number,
  body: Buffer | null,
  secrets: readonly string[] = [],
  providerLabel?: string
): string {
  const error = readErrorInfo(body)
  const type = KNOWN_ERROR_TYPES.has(error.type)
    ? error.type
    : status === 401
      ? 'authentication_error'
      : status === 429
        ? 'rate_limit_error'
        : status >= 500
          ? 'api_error'
          : 'invalid_request_error'
  const fallback =
    protocol === 'messages' && (!providerLabel || providerLabel === 'Anthropic')
      ? `Anthropic answered ${status}.`
      : `Provider answered ${status}.`
  const message =
    redactSecretText(error.message, secrets).slice(0, MAX_ERROR_MESSAGE_CHARS) || fallback
  return formatWireError(protocol, type, message)
}

export function formatWireError(
  protocol: MercuryProtocol,
  type: string,
  message: string,
  spendRefusal?: string
): string {
  const error = spendRefusal
    ? { type, message, quirky_spend_refusal: spendRefusal }
    : { type, message }
  return protocol === 'messages'
    ? JSON.stringify({ type: 'error', error })
    : JSON.stringify({ error })
}

export function createUsageMeter(stream: boolean, onJson: (parsed: unknown) => void): Transform {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let whole = ''

  const handleLine = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.startsWith('data:')) {
      return
    }
    const payload = line.slice(5).trim()
    if (payload === '' || payload === '[DONE]') {
      return
    }
    try {
      onJson(JSON.parse(payload))
    } catch {
      // a frame that isn't JSON carries no usage
    }
  }

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const text = decoder.write(chunk)
      if (stream) {
        pending += text
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        if (pending.length > MAX_SSE_LINE_BYTES) {
          pending = ''
        }
        for (const line of lines) {
          handleLine(line)
        }
      } else if (whole.length < MAX_BODY_SCAN_BYTES) {
        whole += text
      }
      callback(null, chunk)
    },
    flush(callback) {
      const tail = decoder.end()
      if (stream) {
        pending += tail
        if (pending.length > 0 && pending.length <= MAX_SSE_LINE_BYTES) {
          handleLine(pending)
        }
      } else {
        if (whole.length < MAX_BODY_SCAN_BYTES) {
          whole += tail
        }
        if (whole) {
          try {
            onJson(JSON.parse(whole))
          } catch {
            // no usage in an unreadable body
          }
        }
      }
      callback()
    }
  })
}
