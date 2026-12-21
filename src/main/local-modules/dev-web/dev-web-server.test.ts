import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DevWebSessionSchema,
  devWebCsp,
  isLoopbackOrigin
} from '../../../shared/local-modules/dev-web'
import { createDevWebServer, type DevWebServerHandle } from './dev-web-server'
import { createDevWebSession } from './dev-web-session'

type Reply = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function get(url: string, headers: Record<string, string> = {}, path?: string): Promise<Reply> {
  const target = new URL(url)
  return new Promise((resolveReply, reject) => {
    const req = request(
      {
        host: target.hostname,
        port: target.port,
        // raw path so traversal sequences reach the server unnormalised
        path: path ?? `${target.pathname}${target.search}`,
        headers
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () =>
          resolveReply({ status: res.statusCode ?? 0, headers: res.headers, body })
        )
      }
    )
    req.on('error', reject)
    req.end()
  })
}

describe('developer web server', () => {
  let dir: string
  let handle: DevWebServerHandle | undefined
  let clock: number

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dev-web-'))
    await mkdir(join(dir, 'bundle', 'assets'), { recursive: true })
    await writeFile(join(dir, 'bundle', 'index.html'), '<html>dev web</html>')
    await writeFile(join(dir, 'bundle', 'assets', 'app.js'), 'console.log(1)')
    await writeFile(join(dir, 'secret.txt'), 'outside bundle')
    clock = 1_000_000
    handle = undefined
  })

  afterEach(async () => {
    await handle?.stop()
    await rm(dir, { recursive: true, force: true })
  })

  const start = async (extra: Record<string, unknown> = {}) => {
    handle = await createDevWebServer({
      bundleDir: join(dir, 'bundle'),
      hostPairing: { hostId: 'host-1', capabilities: ['web.dev'] },
      hostEndpoint: 'wss://host.example:6768',
      now: () => clock,
      ...extra
    })
    return handle
  }

  const signIn = async (h: DevWebServerHandle): Promise<string> => {
    const reply = await get(h.entryUrl)
    expect(reply.status).toBe(302)
    const cookie = String(reply.headers['set-cookie']).split(';')[0]
    return cookie
  }

  it('binds only to 127.0.0.1 and refuses any other bind host', async () => {
    const h = await start()
    expect(isLoopbackOrigin(h.session.origin)).toBe(true)
    expect(h.session.origin.startsWith('http://127.0.0.1:')).toBe(true)
    await expect(
      createDevWebServer({
        bundleDir: join(dir, 'bundle'),
        hostPairing: { hostId: 'h', capabilities: [] },
        bindHost: '0.0.0.0'
      })
    ).rejects.toThrow(/127\.0\.0\.1/)
  })

  it('exchanges the token for a cookie exactly once', async () => {
    const h = await start()
    const cookie = await signIn(h)
    expect((await get(h.entryUrl)).status).toBe(401)
    const page = await get(`${h.session.origin}/`, { Cookie: cookie })
    expect(page.status).toBe(200)
    expect(page.body).toContain('dev web')
  })

  it('rejects a wrong token, a missing cookie and a forged cookie', async () => {
    const h = await start()
    expect((await get(`${h.session.origin}/__dev-web/enter?token=nope`)).status).toBe(401)
    expect((await get(`${h.session.origin}/`)).status).toBe(401)
    expect((await get(`${h.session.origin}/`, { Cookie: 'quirky_dev_web=forged' })).status).toBe(
      401
    )
    // a wrong guess must not burn the real token
    expect((await get(h.entryUrl)).status).toBe(302)
  })

  it('refuses an expired token and an expired session', async () => {
    const h = await start({ tokenTtlMs: 1000 })
    clock += 1001
    expect((await get(h.entryUrl)).status).toBe(401)
    await h.stop()

    const second = await start({ tokenTtlMs: 60_000, sessionTtlMs: 5000 })
    const cookie = await signIn(second)
    clock += 5001
    expect((await get(`${second.session.origin}/`, { Cookie: cookie })).status).toBe(401)
  })

  it('sets restrictive headers and an HttpOnly SameSite=Strict cookie', async () => {
    const h = await start()
    const entry = await get(h.entryUrl)
    const cookieHeader = String(entry.headers['set-cookie'])
    expect(cookieHeader).toContain('HttpOnly')
    expect(cookieHeader).toContain('SameSite=Strict')
    expect(cookieHeader).not.toContain('Domain')
    const page = await get(`${h.session.origin}/`, { Cookie: cookieHeader.split(';')[0] })
    expect(page.headers['content-security-policy']).toBe(
      devWebCsp({ origin: h.session.origin, hostEndpoint: 'wss://host.example:6768' })
    )
    expect(page.headers['x-content-type-options']).toBe('nosniff')
    expect(page.headers['cache-control']).toBe('no-store')
  })

  it('rejects path traversal and foreign host headers', async () => {
    const h = await start()
    const cookie = await signIn(h)
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const reply = await get(h.session.origin, { Cookie: cookie }, path)
      expect([400, 403, 404]).toContain(reply.status)
      expect(reply.body).not.toContain('outside bundle')
    }
    const rebound = await get(h.session.origin, { Cookie: cookie, Host: 'evil.example' }, '/')
    expect(rebound.status).toBe(421)
  })

  it('stop invalidates the session and closes the port', async () => {
    const h = await start()
    const cookie = await signIn(h)
    await h.stop()
    await expect(get(`${h.session.origin}/`, { Cookie: cookie })).rejects.toThrow()
  })
})

describe('developer web session', () => {
  it('refuses a host that lacks a required capability, naming it', () => {
    const decision = createDevWebSession({
      hostId: 'old-host',
      hostCapabilities: ['pairing.ticket-exchange.v1'],
      requiredCapabilities: ['pairing.ticket-exchange.v1', 'web.dev']
    })
    expect(decision).toMatchObject({ ok: false, missing: ['web.dev'] })
    if (!decision.ok) {
      expect(decision.reason).toContain('web.dev')
    }
  })

  it('accepts a host that offers every required capability', () => {
    expect(
      createDevWebSession({
        hostId: 'h',
        hostCapabilities: ['a', 'b'],
        requiredCapabilities: ['a']
      })
    ).toEqual({ ok: true, hostPairing: { hostId: 'h', capabilities: ['a', 'b'] } })
  })
})

describe('dev web schema', () => {
  const base = {
    sessionId: 's',
    origin: 'http://127.0.0.1:5000',
    issuedAt: 0,
    expiresAt: 60_000,
    hostPairing: { hostId: 'h', capabilities: [] }
  }

  it('rejects non-loopback origins and sessions longer than 15 minutes', () => {
    expect(DevWebSessionSchema.safeParse(base).success).toBe(true)
    expect(
      DevWebSessionSchema.safeParse({ ...base, origin: 'http://localhost:5000' }).success
    ).toBe(false)
    expect(DevWebSessionSchema.safeParse({ ...base, origin: 'http://0.0.0.0:5000' }).success).toBe(
      false
    )
    expect(DevWebSessionSchema.safeParse({ ...base, expiresAt: 15 * 60_000 + 1 }).success).toBe(
      false
    )
  })

  it('keeps remote origins out of script and style sources', () => {
    const csp = devWebCsp({ origin: 'http://127.0.0.1:5000', hostEndpoint: 'wss://h.example:1' })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toMatch(/connect-src 'self' http:\/\/127\.0\.0\.1:5000 wss:\/\/h\.example:1/)
    expect(csp).not.toMatch(/script-src[^;]*(https?:|\*)/)
  })
})
