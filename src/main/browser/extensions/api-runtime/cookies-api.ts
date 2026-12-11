import { z } from 'zod'
import type { ExtensionTabSnapshot } from './tabs-api'
import type { WorkerGrant } from './worker-load'
import type { CookieJar, StoredCookie, WorkerCookieStore } from './worker-cookie-store'

const STORE_ID = '0'
const storeId = z.literal(STORE_ID).optional()
const scoped = z.strictObject({ url: z.string(), name: z.string(), storeId })
const query = z.strictObject({
  url: z.string().optional(),
  name: z.string().optional(),
  domain: z.string().optional(),
  path: z.string().optional(),
  secure: z.boolean().optional(),
  session: z.boolean().optional(),
  storeId
})
const write = z.strictObject({
  url: z.string(),
  name: z.string().optional(),
  value: z.string().optional(),
  domain: z.string().optional(),
  path: z.string().optional(),
  secure: z.boolean().optional(),
  httpOnly: z.boolean().optional(),
  sameSite: z.enum(['no_restriction', 'lax', 'strict', 'unspecified']).optional(),
  expirationDate: z.number().optional(),
  storeId
})
// No call accepts partitionKey: accepting and then dropping it would change cookie identity.
const invocation = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('cookies.get'), args: z.tuple([scoped]) }),
  z.strictObject({ method: z.literal('cookies.getAll'), args: z.tuple([query]) }),
  z.strictObject({ method: z.literal('cookies.set'), args: z.tuple([write]) }),
  z.strictObject({ method: z.literal('cookies.remove'), args: z.tuple([scoped]) }),
  z.strictObject({ method: z.literal('cookies.getAllCookieStores'), args: z.tuple([]) })
])

const sameSiteNames = { None: 'no_restriction', Lax: 'lax', Strict: 'strict' } as const

function chromeCookie(cookie: StoredCookie) {
  const { domain, name, value, path, secure, httpOnly, session, sameSite, expires } = cookie
  return {
    domain,
    hostOnly: !domain.startsWith('.'),
    name,
    value,
    path,
    secure,
    httpOnly,
    session,
    sameSite: sameSite ? sameSiteNames[sameSite] : 'unspecified',
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
    ...(session ? {} : { expirationDate: expires }),
    storeId: STORE_ID
  }
}

export function cookieKey(cookie: StoredCookie): string {
  return JSON.stringify([
    cookie.name,
    cookie.domain,
    cookie.path,
    cookie.sourceScheme,
    cookie.sourcePort,
    cookie.partitionKey?.topLevelSite,
    cookie.partitionKey?.hasCrossSiteAncestor
  ])
}

async function orderUrlCookies(store: CookieJar, cookies: StoredCookie[]) {
  if (cookies.length < 2) {
    return cookies
  }
  // GetAllCookies preserves Chromium's path-length/creation order; Network.getCookies
  // returns a hash-map traversal. Only consult the full order for ambiguous path lengths.
  const lengths = new Set<number>()
  let tied = false
  for (const cookie of cookies) {
    const length = Buffer.byteLength(cookie.path)
    tied ||= lengths.has(length)
    lengths.add(length)
  }
  if (!tied) {
    return cookies.sort((a, b) => Buffer.byteLength(b.path) - Buffer.byteLength(a.path))
  }
  const matches = new Map(cookies.map((cookie) => [cookieKey(cookie), cookie]))
  const ordered: StoredCookie[] = []
  for (const row of await store.read()) {
    const key = cookieKey(row)
    const match = matches.get(key)
    if (match) {
      ordered.push(match)
      matches.delete(key)
    }
  }
  return ordered
}

function cookieUrl(raw: string): URL | null {
  const url = URL.parse(raw)
  return url &&
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    !url.username &&
    !url.password
    ? url
    : null
}

function cookieHost(domain: string): string | null {
  const host = domain.replace(/^\./, '')
  // A cookie domain is a host, not a URL or authority with a port.
  if (
    !host ||
    host.startsWith('.') ||
    /[%/@\\?#\s]/u.test(host) ||
    (host.includes(':') && !/^\[[\da-f:.]+\]$/i.test(host))
  ) {
    return null
  }
  return URL.parse(`http://${host}/`)?.hostname ?? null
}

function domainWithin(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

function allowed(grant: WorkerGrant, url: URL): boolean {
  return grant.hosts.some((matches) => matches(url))
}

function allowedScope(grant: WorkerGrant, host: string, secure: boolean, url?: URL): boolean {
  const scope = URL.parse(`${secure || url?.protocol === 'https:' ? 'https' : 'http'}://${host}/`)
  if (!scope) {
    return false
  }
  if (url) {
    scope.port = url.port
  }
  return allowed(grant, scope)
}

function visible(grant: WorkerGrant, cookie: StoredCookie, url?: URL): boolean {
  const host = cookieHost(cookie.domain)
  return host !== null && allowedScope(grant, host, cookie.secure, url)
}

export function projectCookieForWorker(grant: WorkerGrant, cookie: StoredCookie) {
  const host = cookieHost(cookie.domain)
  const url = host ? URL.parse(`${cookie.secure ? 'https' : 'http'}://${host}/`) : null
  if (url && cookie.sourcePort > 0) {
    url.port = String(cookie.sourcePort)
  }
  const topLevelSite = cookie.partitionKey ? URL.parse(cookie.partitionKey.topLevelSite) : null
  return url &&
    grant.permissions.has('cookies') &&
    allowed(grant, url) &&
    (!cookie.partitionKey || (topLevelSite && allowed(grant, topLevelSite)))
    ? chromeCookie(cookie)
    : null
}

function defaultPath(url: URL): string {
  return url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/'
}

export async function dispatchCookieCall(
  grant: WorkerGrant,
  raw: unknown,
  tabs: () => ExtensionTabSnapshot,
  withStore: WorkerCookieStore | undefined,
  current: () => boolean
) {
  if (!grant.permissions.has('cookies')) {
    return { ok: false, error: 'The cookies permission is required' }
  }
  const call = invocation.safeParse(raw)
  if (!call.success || !withStore) {
    return { ok: false, error: 'Unsupported cookies API method or invalid arguments' }
  }
  const { method, args } = call.data
  if (method === 'cookies.getAllCookieStores') {
    return { ok: true, value: [{ id: STORE_ID, tabIds: tabs().tabs.map(({ id }) => id) }] }
  }
  const rawUrl = args[0].url
  const url = rawUrl === undefined ? undefined : cookieUrl(rawUrl)
  if (url === null || (url && !allowed(grant, url))) {
    return { ok: false, error: 'No host permission for the cookie URL' }
  }
  if (method === 'cookies.getAll') {
    const { domain, name, path, secure, session } = args[0]
    const filterHost = domain === undefined ? undefined : cookieHost(domain)
    if (filterHost === null) {
      return { ok: false, error: 'Invalid cookie domain' }
    }
    if (!grant.hosts.length) {
      return { ok: true, value: [] }
    }
    return withStore(current, async (store) => {
      const cookies = (await store.read(url)).filter((cookie) => {
        const host = cookieHost(cookie.domain)
        return (
          host !== null &&
          (filterHost === undefined || domainWithin(host, filterHost)) &&
          (name === undefined || cookie.name === name) &&
          (path === undefined || cookie.path === path) &&
          (secure === undefined || cookie.secure === secure) &&
          (session === undefined || cookie.session === session) &&
          allowedScope(grant, host, cookie.secure, url)
        )
      })
      return {
        ok: true,
        value: (url ? await orderUrlCookies(store, cookies) : cookies).map(chromeCookie)
      }
    })
  }
  if (!url) {
    return { ok: false, error: 'Invalid cookie URL' }
  }
  // Chromium grants loopback HTTP origins the ability to overwrite Secure cookies.
  const local = url.hostname.replace(/\.$/, '')
  const mayOverwriteSecure =
    local === 'localhost' ||
    local.endsWith('.localhost') ||
    /^127\.(?:\d+\.){2}\d+$/.test(local) ||
    local === '[::1]'
  if (method === 'cookies.set') {
    const {
      domain,
      name = '',
      value = '',
      path,
      secure = false,
      httpOnly = false,
      sameSite = 'unspecified',
      expirationDate
    } = args[0]
    const host = domain ? cookieHost(domain) : url.hostname
    if (
      !host ||
      !domainWithin(url.hostname, host) ||
      !allowedScope(grant, host, secure || mayOverwriteSecure, url)
    ) {
      return { ok: false, error: 'No host permission for the cookie domain' }
    }
    return withStore(current, async (store) => {
      const targetPath = path?.startsWith('/') ? path : defaultPath(url)
      await store.set({
        url: url.href,
        name,
        value,
        secure,
        httpOnly,
        sameSite,
        ...(domain ? { domain: host } : {}),
        ...(path === undefined ? {} : { path }),
        ...(expirationDate === undefined ? {} : { expirationDate })
      })
      // Read the written scope, not a same-name cookie on a longer path or parent domain.
      const matches = (entry: StoredCookie) =>
        entry.name === name &&
        entry.value === value &&
        entry.path === targetPath &&
        entry.secure === secure &&
        entry.httpOnly === httpOnly &&
        (entry.sameSite ? sameSiteNames[entry.sameSite] : 'unspecified') === sameSite &&
        entry.session === (expirationDate === undefined) &&
        visible(grant, entry, url)
      const cookies = await store.read()
      const cookie =
        (domain
          ? cookies.find((entry) => entry.domain === `.${host}` && matches(entry))
          : undefined) ?? cookies.find((entry) => entry.domain === host && matches(entry))
      return { ok: true, value: cookie ? chromeCookie(cookie) : null }
    })
  }
  const { name } = args[0]
  return withStore(current, async (store) => {
    const cookies = (await store.read(url)).filter(
      (cookie) => cookie.name === name && visible(grant, cookie, url)
    )
    if (method === 'cookies.get') {
      const [cookie] = await orderUrlCookies(store, cookies)
      return { ok: true, value: cookie ? chromeCookie(cookie) : null }
    }
    for (const cookie of cookies) {
      const host = cookieHost(cookie.domain)
      if (host && allowedScope(grant, host, cookie.secure || mayOverwriteSecure, url)) {
        await store.remove(cookie, url)
      }
    }
    return { ok: true, value: { url: url.href, name, storeId: STORE_ID } }
  })
}
