import type { Session } from 'electron'
import { z } from 'zod'
import {
  openCookieDebuggerSession,
  type CookieClearDebugger
} from '../../browser-cookie-debugger-session'
import { normalizeCookiePartitionSite } from '../../browser-cookie-source-partition'

const cdpCookie = z.object({
  domain: z.string().min(1),
  name: z.string(),
  value: z.string(),
  path: z.string().startsWith('/'),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  session: z.boolean(),
  expires: z.number(),
  sameSite: z.enum(['None', 'Lax', 'Strict']).optional(),
  sourceScheme: z.enum(['Unset', 'NonSecure', 'Secure']),
  sourcePort: z.number().int(),
  partitionKey: z
    .object({
      topLevelSite: z.string().refine((site) => normalizeCookiePartitionSite(site) === site),
      hasCrossSiteAncestor: z.boolean()
    })
    .optional()
})
const cdpCookieList = z.object({ cookies: z.array(z.unknown()) })
export type StoredCookie = z.infer<typeof cdpCookie>

export type CookieJar = {
  read(url?: URL, includePartitioned?: boolean): Promise<StoredCookie[]>
  set(details: Electron.CookiesSetDetails): Promise<void>
  remove(cookie: StoredCookie, url: URL): Promise<void>
}

export type WorkerCookieStore = <T>(
  current: () => boolean,
  run: (store: CookieJar) => Promise<T>
) => Promise<T>

// A delayed call must recheck its grant immediately before each jar operation.
export function createWorkerCookieStore(session: Session): WorkerCookieStore {
  let target:
    | { attach: () => Promise<{ debugger: CookieClearDebugger }>; dispose: () => void }
    | undefined
  let users = 0

  return async (current, run) => {
    if (users >= 8) {
      throw new Error('Too many pending cookie calls')
    }
    const connection = (target ??= openCookieDebuggerSession(session))
    users++
    try {
      const { debugger: debug } = await connection.attach()
      const check = () => {
        if (!current()) {
          throw new Error('Cookie caller is no longer admitted')
        }
      }
      const send: CookieClearDebugger['sendCommand'] = (method, params) => {
        check()
        return debug.sendCommand(method, params)
      }
      return await run({
        async read(url, includePartitioned = false) {
          const rows = cdpCookieList.parse(
            url
              ? await send('Network.getCookies', { urls: [url.href] })
              : await send('Network.getAllCookies')
          ).cookies
          const cookies: StoredCookie[] = []
          for (const row of rows) {
            if (!row || typeof row !== 'object') {
              continue
            }
            if ('partitionKey' in row || 'partitionKeyOpaque' in row) {
              if (
                !includePartitioned ||
                !('partitionKey' in row) ||
                ('partitionKeyOpaque' in row && row.partitionKeyOpaque !== false)
              ) {
                continue
              }
            }
            cookies.push(cdpCookie.parse(row))
          }
          return cookies
        },
        set(details) {
          check()
          return session.cookies.set(details)
        },
        async remove(cookie, url) {
          if (url.protocol === 'http:' && !cookie.secure) {
            // Keep Chromium's insecure-overwrite guard; CDP simulates an HTTPS source.
            check()
            await session.cookies.set({
              url: url.href,
              name: cookie.name,
              value: cookie.name ? '' : cookie.value,
              ...(cookie.domain.startsWith('.') ? { domain: cookie.domain } : {}),
              path: cookie.path,
              secure: false,
              httpOnly: cookie.httpOnly,
              expirationDate: 0
            })
            return
          }
          // An expired write targets the full unpartitioned key. Electron's remove() has no
          // partition selector; CDP deleteCookies cannot distinguish source scheme and port.
          const result = await send('Network.setCookie', {
            name: cookie.name,
            value: cookie.name ? '' : cookie.value,
            domain: cookie.domain,
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            sameSite: cookie.sameSite,
            sourceScheme: cookie.sourceScheme,
            sourcePort: cookie.sourcePort,
            expires: 0
          })
          if (
            !result ||
            typeof result !== 'object' ||
            !('success' in result) ||
            result.success !== true
          ) {
            throw new Error('Cookie removal failed')
          }
        }
      })
    } finally {
      if (--users === 0) {
        target = undefined
        connection.dispose()
      }
    }
  }
}
