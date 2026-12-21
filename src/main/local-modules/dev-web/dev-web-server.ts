import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import {
  DEV_WEB_LOOPBACK_HOST,
  DEV_WEB_MAX_SESSION_MS,
  DevWebSessionSchema,
  devWebCsp,
  type DevWebHostPairing,
  type DevWebSession
} from '../../../shared/local-modules/dev-web'

export const DEV_WEB_ENTER_PATH = '/__dev-web/enter'
const COOKIE_NAME = 'quirky_dev_web'
const DEFAULT_TOKEN_TTL_MS = 60_000

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

export type DevWebServerDeps = {
  /** Directory holding the built web bundle; nothing outside it is ever served. */
  bundleDir: string
  hostPairing: DevWebHostPairing
  /** The one host endpoint the page may connect to besides itself. */
  hostEndpoint?: string
  planId?: string
  /** Defaults to 15 minutes, the maximum. */
  sessionTtlMs?: number
  tokenTtlMs?: number
  now?: () => number
  /** Only loopback is accepted; the option exists so a bad bind is refused loudly. */
  bindHost?: string
}

export type DevWebServerHandle = {
  session: DevWebSession
  /** Open this once in a temporary browser profile; it is single use and short lived. */
  entryUrl: string
  stop: () => Promise<void>
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function matches(candidate: string, expectedDigest: Buffer): boolean {
  return timingSafeEqual(digest(candidate), expectedDigest)
}

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) {
      return rest.join('=')
    }
  }
  return undefined
}

/**
 * Serves one developer web bundle on 127.0.0.1 for a single short-lived session. Paired stock web
 * clients never reach this server: it is bound to loopback on an ephemeral port, gated by a
 * single-use token turned into an HttpOnly cookie, and stops with every session invalidated.
 *
 * Cookies ignore ports, so the cookie is host-scoped to 127.0.0.1; storage and origin checks are
 * isolated by the distinct port. Open the entry URL in a temporary browser profile so no state
 * outlives the session.
 */
export async function createDevWebServer(deps: DevWebServerDeps): Promise<DevWebServerHandle> {
  const bindHost = deps.bindHost ?? DEV_WEB_LOOPBACK_HOST
  if (bindHost !== DEV_WEB_LOOPBACK_HOST) {
    throw new Error('The developer web server only binds to 127.0.0.1.')
  }
  const now = deps.now ?? Date.now
  const sessionTtlMs = Math.min(deps.sessionTtlMs ?? DEV_WEB_MAX_SESSION_MS, DEV_WEB_MAX_SESSION_MS)
  const tokenTtlMs = deps.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS
  const bundleRoot = await realpath(resolve(deps.bundleDir))

  const token = randomBytes(32).toString('base64url')
  const cookieSecret = randomBytes(32).toString('base64url')
  const tokenDigest = digest(token)
  const cookieDigest = digest(cookieSecret)
  const issuedAt = now()
  const tokenExpiresAt = issuedAt + tokenTtlMs
  const sessionExpiresAt = issuedAt + sessionTtlMs
  let tokenSpent = false
  let stopped = false
  let origin = ''
  let csp = ''

  const send = (
    res: ServerResponse,
    status: number,
    body: string,
    extra: Record<string, string> = {}
  ) => {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': csp,
      'Referrer-Policy': 'no-referrer',
      ...extra
    })
    res.end(body)
  }

  const isLive = (): boolean => !stopped && now() < sessionExpiresAt

  const handleEnter = (url: URL, res: ServerResponse) => {
    const presented = url.searchParams.get('token') ?? ''
    const genuine = matches(presented, tokenDigest)
    const usable = genuine && !tokenSpent && now() < tokenExpiresAt && isLive()
    if (genuine) {
      tokenSpent = true
    }
    if (!usable) {
      send(res, 401, 'Unauthorized')
      return
    }
    const maxAge = Math.max(1, Math.floor((sessionExpiresAt - now()) / 1000))
    send(res, 302, '', {
      Location: '/',
      'Set-Cookie': `${COOKIE_NAME}=${cookieSecret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`
    })
  }

  const handleStatic = async (pathname: string, method: string, res: ServerResponse) => {
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      send(res, 400, 'Bad request')
      return
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      send(res, 400, 'Bad request')
      return
    }
    const relative = decoded === '/' ? '/index.html' : decoded
    const candidate = resolve(bundleRoot, `.${relative}`)
    if (candidate !== bundleRoot && !candidate.startsWith(bundleRoot + sep)) {
      send(res, 403, 'Forbidden')
      return
    }
    const target = extname(candidate) === '' ? resolve(bundleRoot, 'index.html') : candidate
    try {
      const real = await realpath(target)
      if (!real.startsWith(bundleRoot + sep)) {
        send(res, 403, 'Forbidden')
        return
      }
      const body = await readFile(real)
      res.writeHead(200, {
        'Content-Type': CONTENT_TYPES[extname(real)] ?? 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': csp,
        'Referrer-Policy': 'no-referrer'
      })
      res.end(method === 'HEAD' ? undefined : body)
    } catch {
      send(res, 404, 'Not found')
    }
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    // exact host match defends against DNS rebinding onto the loopback port
    if (req.headers.host !== new URL(origin).host) {
      send(res, 421, 'Misdirected request')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' })
      return
    }
    const url = new URL(req.url ?? '/', origin)
    if (url.pathname === DEV_WEB_ENTER_PATH) {
      handleEnter(url, res)
      return
    }
    const cookie = readCookie(req.headers.cookie, COOKIE_NAME)
    if (!isLive() || cookie === undefined || !matches(cookie, cookieDigest)) {
      send(res, 401, 'Unauthorized')
      return
    }
    void handleStatic(url.pathname, req.method, res)
  }

  const server: Server = createServer(onRequest)
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, DEV_WEB_LOOPBACK_HOST, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })
  const address = server.address() as AddressInfo // SAFETY: a TCP listen always yields an AddressInfo
  if (address.address !== DEV_WEB_LOOPBACK_HOST) {
    await new Promise<void>((done) => server.close(() => done()))
    throw new Error('The developer web server bound outside loopback and was closed.')
  }
  origin = `http://${DEV_WEB_LOOPBACK_HOST}:${address.port}`
  csp = devWebCsp({ origin, hostEndpoint: deps.hostEndpoint })

  const session = DevWebSessionSchema.parse({
    sessionId: randomUUID(),
    origin,
    issuedAt,
    expiresAt: sessionExpiresAt,
    hostPairing: deps.hostPairing,
    ...(deps.planId !== undefined ? { planId: deps.planId } : {})
  })

  return {
    session,
    entryUrl: `${origin}${DEV_WEB_ENTER_PATH}?token=${token}`,
    stop: async () => {
      stopped = true
      tokenSpent = true
      await new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
    }
  }
}
