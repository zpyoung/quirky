// Bounded HTTP reads, redirect origin checking, and secret-safe upstream error formatting.

import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { asRecord } from './mercury-provider-wire'

const DEFAULT_FETCH_TIMEOUT_MS = 20_000
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_REDIRECTS = 3

export type MercuryFetch = (url: string, init?: RequestInit) => Promise<Response>

/** The network failed or timed out, as opposed to a response we refuse to accept. */
export class MercuryTransportError extends Error {}

function throwTransportError(error: unknown): never {
  throw new MercuryTransportError(error instanceof Error ? error.message : String(error), {
    cause: error
  })
}

export function assertTrustedHttpsOrigin(
  raw: string,
  allowedHostSuffix: string,
  allowQuery = false
): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error('Invalid verification URL.')
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    (!allowQuery && parsed.search)
  ) {
    throw new Error('Unexpected provider URL origin.')
  }
  const host = parsed.hostname.toLowerCase()
  const suffix = allowedHostSuffix.toLowerCase()
  if (host !== suffix && !host.endsWith(`.${suffix}`)) {
    throw new Error('Unexpected provider URL origin.')
  }
  return parsed.toString()
}

export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let clean = text
  const ordered = [
    ...new Set(secrets.map((secret) => secret.trim()).filter((secret) => secret.length >= 4))
  ].sort((left, right) => right.length - left.length)
  for (const secret of ordered) {
    clean = clean.replaceAll(secret, '[redacted]')
  }
  clean = clean
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|x-api-key:\s*\S+)/gi, '[redacted]')
  let printable = ''
  for (let index = 0; index < clean.length && printable.length < 480; index += 1) {
    const code = clean.charCodeAt(index)
    if ((code >= 32 && code !== 127) || code === 9 || code === 10) {
      printable += clean[index]
    }
  }
  return printable
}

export function extractProviderErrorMessage(
  status: number,
  bodyText: string,
  secrets: readonly string[] = []
): string {
  try {
    const record = asRecord(JSON.parse(bodyText))
    if (record) {
      const nested = asRecord(record.error)
      const candidate =
        (typeof nested?.message === 'string' && nested.message.trim()) ||
        (typeof record.message === 'string' && record.message.trim()) ||
        (typeof record.error_description === 'string' && record.error_description.trim()) ||
        (typeof record.error === 'string' && record.error.trim())
      if (candidate) {
        return redactSecrets(candidate, secrets)
      }
    }
  } catch {
    // non-JSON upstream body
  }
  return `Provider returned HTTP ${status}.`
}

export async function fetchBoundedText(
  fetchFn: MercuryFetch,
  initialUrl: string,
  init: RequestInit,
  options: {
    maxBytes?: number
    followHttpsSuffix?: string
    signal?: AbortSignal
    timeoutMs?: number
  } = {}
): Promise<{ status: number; headers: Headers; text: string }> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  let currentUrl = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort(options.signal?.reason)
    if (options.signal) {
      if (options.signal.aborted) {
        throw new Error('Request cancelled.')
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => controller.abort(new Error('Request timed out.')), timeoutMs)
    let response: Response
    try {
      response = await fetchFn(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal
      }).catch(throwTransportError)
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await cancelUnreadResponseBody(response)
        if (
          !options.followHttpsSuffix ||
          hop >= MAX_REDIRECTS ||
          !location ||
          ![301, 302, 303, 307, 308].includes(response.status)
        ) {
          throw new Error('Provider answered with an unexpected redirect.')
        }
        const next = new URL(location, currentUrl)
        assertTrustedHttpsOrigin(next.toString(), options.followHttpsSuffix, true)
        currentUrl = next.toString()
        continue
      }

      const text = await readBoundedBodyText(response, maxBytes)
      return { status: response.status, headers: response.headers, text }
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }
  throw new Error('Provider answered with too many redirects.')
}

async function readBoundedBodyText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Provider response exceeded the maximum size.')
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read().catch(throwTransportError)
      if (done) {
        break
      }
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('Provider response exceeded the maximum size.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}
