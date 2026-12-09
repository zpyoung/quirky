import { describe, expect, it, vi } from 'vitest'
import { compileExtensionUrlPattern } from './chromium-pattern'
import type { ExtensionTab } from './tabs-api'
import { ExtensionWorkerApiHost, type ExtensionProtocolSession } from './worker-api-host'
import type { WorkerGrant } from './worker-load'
import { EXTENSION_WORKER_CALL } from './worker-protocol'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const otherId = 'ponmlkjihgfedcbaponmlkjihgfedcba'
const origin = `chrome-extension://${id}`
const firstToken = 'a'.repeat(64)
const secondToken = 'b'.repeat(64)

function grant(
  path = '/profile/one',
  token = firstToken,
  permissions: string[] = [],
  hosts: WorkerGrant['hosts'] = []
): WorkerGrant {
  return { path, token, permissions: new Set(permissions), hosts }
}

function tab(id: number, url: string, title: string, windowId = 10): ExtensionTab {
  return {
    id,
    windowId,
    index: 0,
    active: id % 2 === 1,
    audible: false,
    muted: false,
    status: 'complete',
    contents: { getURL: () => url, getTitle: () => title }
  }
}

function sessionFixture(tabs: ExtensionTab[] = []) {
  let handler: Parameters<Electron.Protocol['handle']>[1] | undefined
  let current = true
  const extensions = new Map<string, Electron.Extension>()
  const session: ExtensionProtocolSession = {
    extensions: { getExtension: (extensionId) => extensions.get(extensionId) ?? null },
    protocol: {
      handle: (_scheme, serve) => {
        handler = serve
      },
      unhandle: () => {
        handler = undefined
      }
    }
  }
  const readTabs = vi.fn(() => ({ tabs, currentWindowId: 10 }))
  const host = new ExtensionWorkerApiHost(session, () => current, readTabs)
  const load = (load: WorkerGrant, extensionId = id): void => {
    extensions.set(extensionId, {
      id: extensionId,
      name: 'Extension',
      url: `chrome-extension://${extensionId}/`,
      dynamicId: extensionId,
      path: load.path,
      version: '1',
      manifest: {}
    })
    host.admit(extensionId, load)
  }
  function call(
    method: string,
    args: unknown[],
    { token = firstToken, initiator = origin }: { token?: string; initiator?: string | null } = {}
  ) {
    return serve(JSON.stringify({ token, method, args }), initiator)
  }
  async function serve(
    body: string | ReadableStream<Uint8Array>,
    initiator: string | null = origin
  ): Promise<Response> {
    if (!handler) {
      throw new Error('No protocol handler in this fixture session')
    }
    // Origin, referer and initiator deliberately differ: only Chromium's initiator is authoritative.
    const init = {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { origin, referer: `${origin}/worker.js` }
    }
    return handler(
      Object.assign(new Request(EXTENSION_WORKER_CALL, init), { initiatorOrigin: initiator })
    )
  }
  return {
    call,
    serve,
    load,
    host,
    readTabs,
    extensions,
    retire: () => {
      current = false
    }
  }
}

async function json(response: Promise<Response>): Promise<unknown> {
  return (await response).json()
}

describe('extension worker protocol', () => {
  it('requires the Chromium origin, the exact loaded path, and that Session’s per-load token', async () => {
    const a = sessionFixture()
    const b = sessionFixture()
    a.load(grant())
    a.load(grant('/profile/other-id', secondToken), otherId)
    b.load(grant('/profile/two', secondToken))
    for (const initiator of [
      'https://example.com',
      'null',
      null,
      `${origin}/worker.js`,
      `chrome-extension://${otherId}`
    ]) {
      expect((await a.call('tabs.query', [{}], { initiator })).status).toBe(403)
    }
    expect((await b.call('tabs.query', [{}])).status).toBe(403)
    expect(a.readTabs).not.toHaveBeenCalled()
    expect(b.readTabs).not.toHaveBeenCalled()
    expect(await json(b.call('tabs.query', [{}], { token: secondToken }))).toEqual({
      ok: true,
      value: []
    })
    const extension = a.extensions.get(id)
    if (!extension) {
      throw new Error('Fixture extension missing')
    }
    a.extensions.set(id, { ...extension, path: '/different/native/load' })
    expect((await a.call('tabs.query', [{}])).status).toBe(403)
    a.extensions.delete(id)
    expect((await a.call('tabs.query', [{}])).status).toBe(403)
  })

  it('rechecks admission when a request body completes across unload or retirement', async () => {
    const fixture = sessionFixture()
    fixture.load(grant())
    let finish!: ReadableStreamDefaultController<Uint8Array>
    const pending = fixture.serve(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          finish = controller
        }
      })
    )
    fixture.host.revoke(id)
    fixture.load(grant('/profile/reloaded', secondToken))
    finish.enqueue(
      new TextEncoder().encode(
        JSON.stringify({ token: firstToken, method: 'tabs.query', args: [{}] })
      )
    )
    finish.close()
    expect((await pending).status).toBe(403)
    expect((await fixture.call('tabs.query', [{}])).status).toBe(403)
    expect(fixture.readTabs).not.toHaveBeenCalled()
    expect((await fixture.call('tabs.query', [{}], { token: secondToken })).status).toBe(200)
    fixture.retire()
    expect((await fixture.call('tabs.query', [{}], { token: secondToken })).status).toBe(403)
  })

  it('rejects oversized calls, extra fields, unknown methods, and method-specific shape violations', async () => {
    const fixture = sessionFixture()
    fixture.load(grant())
    for (const [method, args] of [
      ['tabs.query', []],
      ['tabs.query', [{ profileId: 'other' }]],
      ['tabs.query', [{ active: 'yes' }]],
      ['tabs.get', [-1]],
      ['tabs.getCurrent', [{}]],
      ['runtime.connectNative', ['host']],
      ['tabs.executeScript', [1, { code: 'document.title' }]],
      ['tabs.update', [1, { url: 'https://example.test/', session: 'other' }]],
      ['management.getAll', [{ profileId: 'other' }]],
      ['management.uninstallSelf', [{ showConfirmDialog: false }]],
      ['webNavigation.getFrame', [{ tabId: 1, frameId: 0, routingId: 42 }]],
      ['runtime.sendNativeMessage', ['host']],
      ['storage.managed.set', [{ key: true }]],
      ['__proto__', []]
    ] as const) {
      expect(await json(fixture.call(method, [...args]))).toMatchObject({ ok: false })
    }
    expect(
      (
        await fixture.serve(
          JSON.stringify({ token: firstToken, method: 'tabs.query', args: [{}], extra: true })
        )
      ).status
    ).toBe(400)
    expect((await fixture.call('storage.managed.get', [{ key: 'x'.repeat(65_536) }])).status).toBe(
      400
    )
    expect(fixture.readTabs).not.toHaveBeenCalled()
  })

  it('requires declared permissions on navigation queries, streams and management calls', async () => {
    const fixture = sessionFixture()
    fixture.load(grant('/profile/one', firstToken, ['tabs']))
    expect(await json(fixture.call('webNavigation.getAllFrames', [{ tabId: 1 }]))).toEqual({
      ok: false,
      error: 'The webNavigation permission is required'
    })
    expect(await json(fixture.call('webNavigation.events', []))).toEqual({
      ok: false,
      error: 'The webNavigation permission is required'
    })
    expect(await json(fixture.call('management.setEnabled', [otherId, false]))).toEqual({
      ok: false,
      error: 'The management permission is required'
    })
    expect(fixture.readTabs).not.toHaveBeenCalled()
  })

  it('enforces storage permission independently and follows unmanaged defaults rules', async () => {
    const fixture = sessionFixture()
    fixture.load(grant())
    expect(await json(fixture.call('storage.managed.get', [{ policy: 3 }]))).toMatchObject({
      ok: false
    })
    fixture.load(grant('/profile/reloaded', secondToken, ['storage']))
    for (const args of [[], [null], ['policy'], [['policy']]]) {
      expect(await json(fixture.call('storage.managed.get', args, { token: secondToken }))).toEqual(
        { ok: true, value: {} }
      )
    }
    expect(
      await json(
        fixture.call('storage.managed.get', [{ nested: { value: [true, null] } }], {
          token: secondToken
        })
      )
    ).toEqual({ ok: true, value: { nested: { value: [true, null] } } })
  })

  it('filters on visible metadata only and denies file paths even to a tabs grant', async () => {
    const fixture = sessionFixture([
      tab(1, 'https://site.test:8443/path?lang=en', 'Inbox (7)'),
      tab(2, 'https://site.test:443/path?lang=en', 'Inbox (12)'),
      tab(3, 'file:///private/document.txt', 'Private file'),
      tab(4, 'https://kagi.com/search?q=words&token=secret', 'Search', 11),
      tab(5, `chrome-extension://${otherId}/page.html`, 'Other extension')
    ])
    const port = compileExtensionUrlPattern('https://site.test:8443/other-path', 'host')
    if (!port) {
      throw new Error('Invalid fixture host pattern')
    }
    fixture.load(grant('/profile/one', firstToken, [], [port]))
    const query = (info: unknown, token = firstToken) =>
      json(fixture.call('tabs.query', [info], { token }))
    expect(await query({ windowId: -1, url: [], title: '' })).toMatchObject({
      ok: true,
      value: [
        { id: 1, url: 'https://site.test:8443/path?lang=en' },
        { id: 2 },
        { id: 3 },
        { id: 4 },
        { id: 5 }
      ]
    })
    expect(
      await query({
        title: 'Inbox (??)',
        url: 'https://site.test:8443/path?lang=*',
        currentWindow: true
      })
    ).toMatchObject({ ok: true, value: [{ id: 1 }] })
    expect(await query({ url: 'https://site.test:443/*' })).toEqual({ ok: true, value: [] })
    expect(await query({ title: 'Inbox (12)' })).toEqual({ ok: true, value: [] })
    expect(await query({ windowId: -2, active: true })).toMatchObject({
      ok: true,
      value: [{ id: 1 }, { id: 3 }, { id: 5 }]
    })
    expect(await json(fixture.call('tabs.getCurrent', []))).toEqual({ ok: true })
    expect(await json(fixture.call('tabs.get', [999]))).toMatchObject({ ok: false })
    fixture.load(grant('/profile/reloaded', secondToken, ['tabs']))
    expect(await query({ url: 'file:///*' }, secondToken)).toEqual({ ok: true, value: [] })
    expect(await query({ title: 'Other extension' }, secondToken)).toEqual({ ok: true, value: [] })
    const local = await json(fixture.call('tabs.get', [3], { token: secondToken }))
    expect(local).toMatchObject({ ok: true, value: { id: 3 } })
    expect(local).not.toHaveProperty('value.url')
    expect(local).not.toHaveProperty('value.title')
    expect(await query({ url: '*://kagi.com/*token=secret*' }, secondToken)).toEqual({
      ok: true,
      value: []
    })
    expect(await query({ url: 'https://kagi.com/*' }, secondToken)).toMatchObject({
      ok: true,
      value: [{ id: 4, url: 'https://kagi.com/search?q=words' }]
    })
  })
})
