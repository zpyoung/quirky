import { PluginHostServiceError, type PluginServiceFetchInit } from './plugin-host-method-bindings'
import { serviceRequestHeaders, type ServiceEndpoint } from './plugin-service-readiness'

export const SERVICE_PROXY_DEADLINE_MS = 30_000
export const SERVICE_PROXY_MAX_BYTES = 1024 * 1024
const SERVICE_PATH_RE = /^\/(?!\/)\S*$/
const FORBIDDEN_REQUEST_HEADERS = new Set([
  'host',
  'cookie',
  'content-length',
  'transfer-encoding',
  'connection'
])

export type ServiceFetchResult = { status: number; headers: Record<string, string>; body: string }

function sanitizeRequestHeaders(
  headers: Record<string, string> | undefined
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase()
    if (!FORBIDDEN_REQUEST_HEADERS.has(lower) && !lower.startsWith('x-quirky-')) {
      result[name] = value
    }
  }
  return result
}

async function readCappedBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new PluginHostServiceError('payload_too_large', 'service response exceeds 1 MiB')
  }
  if (!response.body) {
    return ''
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new PluginHostServiceError('payload_too_large', 'service response exceeds 1 MiB')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Forwards one panel or worker request to a running service on loopback. Never follows
 * redirects, never forwards panel-set identity headers, and never returns `set-cookie`.
 */
export async function proxyServiceFetch(input: {
  endpoint: ServiceEndpoint
  path: string
  init?: PluginServiceFetchInit
  deadlineMs?: number
  maxBytes?: number
  fetchImpl?: typeof fetch
}): Promise<ServiceFetchResult> {
  const { endpoint, path, init } = input
  const maxBytes = input.maxBytes ?? SERVICE_PROXY_MAX_BYTES
  if (!SERVICE_PATH_RE.test(path)) {
    throw new PluginHostServiceError('invalid_request', 'path must start with a single "/"')
  }
  const method = init?.method ?? 'GET'
  const body = init?.body
  if (body !== undefined && (method === 'GET' || Buffer.byteLength(body) > maxBytes)) {
    throw new PluginHostServiceError(
      method === 'GET' ? 'invalid_request' : 'payload_too_large',
      method === 'GET' ? 'GET requests cannot carry a body' : 'request body exceeds 1 MiB'
    )
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.deadlineMs ?? SERVICE_PROXY_DEADLINE_MS)
  try {
    const response = await (input.fetchImpl ?? fetch)(`http://127.0.0.1:${endpoint.port}${path}`, {
      method,
      headers: { ...sanitizeRequestHeaders(init?.headers), ...serviceRequestHeaders(endpoint) },
      ...(body !== undefined ? { body } : {}),
      redirect: 'manual',
      signal: controller.signal
    })
    const text = await readCappedBody(response, maxBytes)
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      if (name.toLowerCase() !== 'set-cookie') {
        headers[name] = value
      }
    })
    return { status: response.status, headers, body: text }
  } catch (error) {
    if (error instanceof PluginHostServiceError) {
      throw error
    }
    if (controller.signal.aborted) {
      throw new PluginHostServiceError('service_timeout', 'service did not answer within 30 s')
    }
    throw new PluginHostServiceError('service_unavailable', 'service request failed')
  } finally {
    clearTimeout(timer)
  }
}
