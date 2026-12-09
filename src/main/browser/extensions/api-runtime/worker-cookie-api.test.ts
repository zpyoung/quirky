import { describe, expect, it, vi } from 'vitest'
import { compileExtensionUrlPattern } from './chromium-pattern'
import { ExtensionWorkerApiHost, type ExtensionProtocolSession } from './worker-api-host'
import type { CookieJar, StoredCookie, WorkerCookieStore } from './worker-cookie-store'
import type { WorkerGrant } from './worker-load'
import { EXTENSION_WORKER_CALL } from './worker-protocol'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const origin = `chrome-extension://${id}`
const token = 'f'.repeat(64)
const url = 'https://child.example.test/'

function fixture(permissions = ['cookies'], host = 'https://child.example.test/*') {
  const pattern = compileExtensionUrlPattern(host, 'host')
  if (!pattern) {
    throw new Error('Invalid fixture host pattern')
  }
  const grant: WorkerGrant = {
    path: '/extensions/load-1',
    scriptPath: 'worker.js',
    shimPath: 'private/shim.js',
    token,
    permissions: new Set(permissions),
    hosts: [pattern]
  }
  let handler: Parameters<Electron.Protocol['handle']>[1] | undefined
  const extension = {
    id,
    name: 'Test',
    path: grant.path,
    url: origin,
    dynamicId: id,
    version: '1',
    manifest: {}
  }
  const session: ExtensionProtocolSession = {
    protocol: {
      handle: (_scheme, serve) => {
        handler = serve
      },
      unhandle: () => {
        handler = undefined
      }
    },
    extensions: { getExtension: (requested) => (requested === id ? extension : null) }
  }
  const jar = {
    read: vi.fn<CookieJar['read']>().mockResolvedValue([]),
    set: vi.fn<CookieJar['set']>().mockResolvedValue(undefined),
    remove: vi.fn<CookieJar['remove']>().mockResolvedValue(undefined)
  }
  const opened = vi.fn()
  const withStore: WorkerCookieStore = (_current, run) => {
    opened()
    return run(jar)
  }
  const api = new ExtensionWorkerApiHost(
    session,
    () => true,
    () => ({ tabs: [], currentWindowId: null }),
    withStore
  )
  api.admit(id, grant)
  async function request(
    method: string,
    args: unknown[],
    initiatorOrigin = origin,
    credential = token
  ) {
    if (!handler) {
      throw new Error('No worker protocol handler')
    }
    return handler(
      Object.assign(
        new Request(EXTENSION_WORKER_CALL, {
          method: 'POST',
          headers: { origin },
          body: JSON.stringify({ token: credential, method, args })
        }),
        { initiatorOrigin }
      )
    )
  }
  return { api, jar, opened, request }
}

const cookie: StoredCookie = {
  name: 'sid',
  value: 'synthetic',
  domain: 'child.example.test',
  path: '/',
  secure: true,
  httpOnly: true,
  session: true,
  sourceScheme: 'Secure',
  sourcePort: 443,
  expires: -1
}

const methods = [
  ['cookies.get', [{ url, name: 'sid' }]],
  ['cookies.getAll', [{}]],
  ['cookies.set', [{ url, name: 'sid', value: 'not written' }]],
  ['cookies.remove', [{ url, name: 'sid' }]],
  ['cookies.getAllCookieStores', []]
] as const

describe('cookie calls through the admitted worker protocol', () => {
  it('requires the cookies grant on every method, including store discovery', async () => {
    const extension = fixture(['tabs', 'storage'])
    for (const [method, args] of methods) {
      expect(await (await extension.request(method, [...args])).json()).toEqual({
        ok: false,
        error: 'The cookies permission is required'
      })
    }
    expect(extension.opened).not.toHaveBeenCalled()
  })

  it('does not open the jar for another origin, a foreign token, or an unauthorized scope', async () => {
    const extension = fixture()
    expect(
      (await extension.request('cookies.getAll', [{}], 'https://child.example.test')).status
    ).toBe(403)
    expect((await extension.request('cookies.getAll', [{}], origin, 'c'.repeat(64))).status).toBe(
      403
    )
    for (const [method, details] of [
      ['get', { url: 'https://example.test/', name: 'sid' }],
      ['getAll', { url: 'https://outside.test/secret' }],
      ['getAll', { url: '' }],
      ['get', { url: 'https://user:secret@child.example.test/', name: 'sid' }],
      ['get', { url: 'file:///secret', name: 'sid' }],
      ['set', { url, domain: 'example.test', name: 'sid' }],
      ['set', { url, domain: 'child.example.test/path', name: 'sid' }],
      ['remove', { url: 'http://child.example.test/', name: 'sid' }],
      ['getAll', { storeId: 'other' }],
      ...methods
        .slice(0, 4)
        .map(([method, [arg]]) => [
          method.slice(8),
          { ...arg, partitionKey: { topLevelSite: url } }
        ])
    ]) {
      const response = await extension.request(`cookies.${method}`, [details])
      expect(await response.json()).toMatchObject({ ok: false })
    }
    expect(extension.opened).not.toHaveBeenCalled()
  })

  it('does not expose or remove a parent cookie under a child-only host grant', async () => {
    const extension = fixture()
    extension.jar.read.mockResolvedValue([
      { ...cookie, domain: '.example.test', path: '/app' },
      cookie
    ])
    const result = await extension.request('cookies.get', [{ url: `${url}app`, name: cookie.name }])
    expect(await result.json()).toMatchObject({
      ok: true,
      value: { domain: cookie.domain, path: '/' }
    })
    await extension.request('cookies.remove', [{ url: `${url}app`, name: cookie.name }])
    expect(extension.jar.remove.mock.calls.map(([row]) => row.domain)).toEqual([cookie.domain])
  })

  it('does not serialize completed reads across grant revocation', async () => {
    const extension = fixture()
    const entered = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<StoredCookie[]>()
    extension.jar.read.mockImplementationOnce(() => {
      entered.resolve()
      return pending.promise
    })
    const response = extension.request('cookies.getAll', [{}])
    await entered.promise
    extension.api.revoke(id)
    pending.resolve([cookie])
    const result = await response
    expect(result.status).toBe(403)
    expect(await result.text()).toBe('')
  })

  it('keeps native rejection text and cookie details out of errors', async () => {
    const extension = fixture()
    extension.jar.set.mockRejectedValueOnce(new Error('sid=credential at /private/extension'))
    const result = await extension.request('cookies.set', [
      { url, name: 'sid', value: 'credential' }
    ])
    expect(await result.json()).toEqual({ ok: false, error: 'Extension API call failed' })
  })
})
