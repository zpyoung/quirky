import { z } from 'zod'

export const DEV_WEB_MAX_SESSION_MS = 15 * 60 * 1000
export const DEV_WEB_LOOPBACK_HOST = '127.0.0.1'

const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/

/** True only for `http://127.0.0.1:<port>`; hostnames such as localhost are rejected on purpose. */
export function isLoopbackOrigin(value: string): boolean {
  const match = LOOPBACK_ORIGIN.exec(value)
  if (!match) {
    return false
  }
  const port = Number(match[1])
  return port >= 1 && port <= 65535
}

export const DevWebOriginSchema = z.string().refine(isLoopbackOrigin, {
  message: 'origin must be http://127.0.0.1:<port>'
})

export const DevWebHostPairingSchema = z.object({
  hostId: z.string().min(1).max(128),
  capabilities: z.array(z.string().min(1).max(128)).max(256)
})

export const DevWebSessionSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    origin: DevWebOriginSchema,
    issuedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    hostPairing: DevWebHostPairingSchema,
    planId: z.string().min(1).max(128).optional()
  })
  .refine((session) => session.expiresAt > session.issuedAt, {
    message: 'expiresAt must be after issuedAt',
    path: ['expiresAt']
  })
  .refine((session) => session.expiresAt - session.issuedAt <= DEV_WEB_MAX_SESSION_MS, {
    message: 'a developer web session lasts at most 15 minutes',
    path: ['expiresAt']
  })

export type DevWebHostPairing = z.infer<typeof DevWebHostPairingSchema>
export type DevWebSession = z.infer<typeof DevWebSessionSchema>

/**
 * Content-Security-Policy for the developer web target. Scripts and styles come only from the
 * session origin; the page may talk only to itself and the one host endpoint the session was
 * paired with. `hostEndpoint` is an http(s)/ws(s) origin; anything else is rejected.
 */
export function devWebCsp(options: { origin: string; hostEndpoint?: string }): string {
  if (!isLoopbackOrigin(options.origin)) {
    throw new Error('Developer web CSP needs a loopback session origin.')
  }
  const connect = ["'self'", options.origin]
  if (options.hostEndpoint !== undefined) {
    const endpoint = new URL(options.hostEndpoint)
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol)) {
      throw new Error('Developer web host endpoint must be http(s) or ws(s).')
    }
    connect.push(endpoint.origin)
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'"
  ].join('; ')
}
