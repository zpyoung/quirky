import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { verifyCrx3, type VerifiedCrx } from './crx3'

const MAX_CRX_BYTES = 256 * 1024 * 1024
const MAX_REDIRECTS = 20
const STALL_TIMEOUT_MS = 30_000
const TOTAL_TIMEOUT_MS = 5 * 60_000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const CRX_HOSTS = {
  'clients2.google.com': true,
  'clients2.googleusercontent.com': true,
  'downloads.googleusercontent.com': true,
  'update.googleapis.com': true,
  'download.googleapis.com': true,
  'chrome.google.com': true,
  'chromewebstore.google.com': true
}

function isAllowedLocation(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    (Object.hasOwn(CRX_HOSTS, url.hostname) || url.hostname.endsWith('.gvt1.com'))
  )
}

function webStoreUrl(id: string): URL {
  const url = new URL('https://clients2.google.com/service/update2/crx')
  url.searchParams.set('response', 'redirect')
  url.searchParams.set('acceptformat', 'crx3')
  if (process.versions.chrome) {
    url.searchParams.set('prodversion', process.versions.chrome)
  }
  url.searchParams.set(
    'x',
    new URLSearchParams({ id, installsource: 'ondemand', uc: '' }).toString()
  )
  return url
}

async function readBody(
  response: Response,
  signal: AbortSignal,
  progress: () => void
): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > MAX_CRX_BYTES) {
    await cancelUnreadResponseBody(response)
    throw new Error('Extension download is too large')
  }
  if (!response.body) {
    throw new Error('Extension download has no body')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value.byteLength === 0) {
        continue
      }
      bytes += value.byteLength
      if (bytes > MAX_CRX_BYTES) {
        throw new Error('Extension download is too large')
      }
      progress()
      chunks.push(value)
    }
  } catch (error) {
    reader.releaseLock()
    await cancelUnreadResponseBody(response)
    throw error
  }
  reader.releaseLock()
  if (chunks.length === 1) {
    const chunk = chunks[0]
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  }
  return Buffer.concat(chunks, bytes)
}

export async function downloadWebStoreCrx(
  id: string,
  callerSignal?: AbortSignal
): Promise<VerifiedCrx> {
  if (id.length !== 32 || !/^[a-p]{32}$/.test(id)) {
    throw new Error('Invalid Chrome extension ID')
  }
  const request = new AbortController()
  const timeout = AbortSignal.timeout(TOTAL_TIMEOUT_MS)
  const signal = AbortSignal.any(
    callerSignal ? [request.signal, timeout, callerSignal] : [request.signal, timeout]
  )
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  const progress = (): void => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(
      () => request.abort(new Error('Extension download timed out')),
      STALL_TIMEOUT_MS
    )
    stallTimer.unref()
  }
  let url = webStoreUrl(id)
  progress()
  try {
    for (let redirects = 0; ; redirects++) {
      signal.throwIfAborted()
      const response = await fetch(url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'manual',
        signal
      })
      progress()
      if (REDIRECT_STATUSES.has(response.status)) {
        try {
          if (redirects >= MAX_REDIRECTS) {
            throw new Error('Extension download has too many redirects')
          }
          const location = response.headers.get('location')
          const next = location ? URL.parse(location, url) : null
          if (!next || !isAllowedLocation(next)) {
            throw new Error('Extension download was redirected to an untrusted address')
          }
          url = next
        } finally {
          await cancelUnreadResponseBody(response)
        }
        continue
      }
      if (response.status !== 200 || response.redirected) {
        await cancelUnreadResponseBody(response)
        throw new Error(`Chrome Web Store download failed (${response.status})`)
      }
      const bytes = await readBody(response, signal, progress)
      signal.throwIfAborted()
      return verifyCrx3(bytes, id)
    }
  } finally {
    clearTimeout(stallTimer)
    request.abort()
  }
}
