import { describe, expect, it, vi } from 'vitest'
import { compileExtensionUrlPattern } from './chromium-pattern'
import { forgetExtensionTabActions, registerExtensionActionUI } from './action-api'
import { ExtensionSidePanelState } from './side-panel-api'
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
  return {
    path,
    token,
    permissions: new Set(permissions),
    hosts,
    scriptPath: 'worker.js',
    shimPath: 'private/api.js'
  }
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
  const load = (
    load: WorkerGrant,
    extensionId = id,
    manifest: Electron.Extension['manifest'] = {}
  ): void => {
    extensions.set(extensionId, {
      id: extensionId,
      name: 'Extension',
      url: `chrome-extension://${extensionId}/`,
      dynamicId: extensionId,
      path: load.path,
      version: '1',
      manifest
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
describe('chrome.action through the worker bridge', () => {
  it('layers title and popup overrides over manifest defaults, by loaded extension, Session and document', async () => {
    const firstTab = tab(1, 'https://site.test/', 'One')
    const anotherTab = tab(2, 'https://site.test/', 'Two')
    const main = sessionFixture([firstTab, anotherTab])
    const other = sessionFixture([tab(3, 'https://site.test/', 'Three')])
    const manifest = { action: { default_title: 'Manifest title', default_popup: '/popup.html' } }
    main.load(grant(), id, manifest)
    main.load(grant('/profile/another', secondToken), otherId, manifest)
    other.load(grant(), id, manifest)
    const call = (method: string, details?: unknown) =>
      json(main.call(`action.${method}`, details === undefined ? [] : [details]))
    expect(await call('getTitle')).toEqual({ ok: true, value: 'Manifest title' })
    expect(await call('getPopup', { tabId: null })).toEqual({
      ok: true,
      value: `${origin}/popup.html`
    })
    expect(await call('setTitle', { title: 'Global', tabId: null })).toEqual({ ok: true })
    expect(await call('setTitle', { title: '', tabId: 1 })).toEqual({ ok: true })
    expect(await call('getTitle', { tabId: 1 })).toEqual({ ok: true, value: '' })
    expect(await call('getTitle', { tabId: 2 })).toEqual({ ok: true, value: 'Global' })
    expect(await call('setPopup', { popup: '/new.html?mode=test#anchor' })).toEqual({ ok: true })
    expect(await call('setPopup', { popup: '', tabId: 1 })).toEqual({ ok: true })
    for (const popup of [
      'https://site.test/popup.html',
      '//site.test/popup.html',
      `chrome-extension://${otherId}/popup.html`,
      'file:///private/popup.html',
      'javascript:void(0)'
    ]) {
      expect(await call('setPopup', { popup, tabId: 1 })).toMatchObject({ ok: false })
    }
    expect(await call('getPopup', { tabId: 1 })).toEqual({ ok: true, value: '' })
    expect(await call('getPopup', { tabId: 2 })).toEqual({
      ok: true,
      value: `${origin}/new.html?mode=test#anchor`
    })
    expect(await call('getPopup', { tabId: 3 })).toMatchObject({ ok: false })
    expect(await call('setTitle', { title: 'Other Session', tabId: 3 })).toMatchObject({
      ok: false
    })
    expect(await json(other.call('action.getTitle', []))).toEqual({
      ok: true,
      value: 'Manifest title'
    })
    expect(
      await json(
        main.call('action.getTitle', [], {
          token: secondToken,
          initiator: `chrome-extension://${otherId}`
        })
      )
    ).toEqual({ ok: true, value: 'Manifest title' })
    forgetExtensionTabActions(firstTab.contents)
    expect(await call('getTitle', { tabId: 1 })).toEqual({ ok: true, value: 'Global' })
    main.host.revoke(id)
    main.load(grant(), id, manifest)
    expect(await call('getTitle', { tabId: 1 })).toEqual({ ok: true, value: 'Manifest title' })
  })

  it('selects only the named window’s active local tab and propagates denied opens', async () => {
    const fixture = sessionFixture([
      tab(1, 'https://site.test/', 'One'),
      tab(3, 'https://site.test/', 'Three', 11),
      tab(4, 'https://site.test/', 'Four', 12)
    ])
    fixture.load(grant(), id, { action: { default_popup: 'popup.html' } })
    const requested = vi.fn(async () => false)
    registerExtensionActionUI(requested, undefined)
    const open = (...args: unknown[]) => json(fixture.call('action.openPopup', args))
    for (const args of [
      [null],
      [{ windowId: '11' }],
      [{ windowId: 11.5 }],
      [{ windowId: 99 }],
      [{ windowId: 12 }],
      [{ windowId: 11, tabId: 1 }]
    ]) {
      expect(await open(...args)).toMatchObject({ ok: false })
    }
    expect(requested).not.toHaveBeenCalled()
    await json(fixture.call('action.setPopup', [{ popup: '/window-11.html', tabId: 3 }]))
    for (const args of [[], [{}], [{ windowId: -2 }]]) {
      expect(await open(...args)).toMatchObject({
        ok: false,
        error: expect.stringContaining('visible')
      })
      expect(requested).toHaveBeenLastCalledWith(
        expect.objectContaining({ tabId: 1, windowId: 10 })
      )
    }
    requested.mockResolvedValueOnce(true)
    expect(await open({ windowId: 11 })).toEqual({ ok: true })
    expect(requested).toHaveBeenLastCalledWith(
      expect.objectContaining({
        extension: expect.objectContaining({ id }),
        tabId: 3,
        windowId: 11,
        url: `${origin}/window-11.html`
      })
    )
    await json(fixture.call('action.setPopup', [{ popup: '', tabId: 3 }]))
    expect(await open({ windowId: 11 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('No popup')
    })
    expect(requested).toHaveBeenCalledTimes(4)
  })
})

it('keeps side panel settings local to the granted extension and Session', async () => {
  const own = sessionFixture([
    tab(1, 'https://site.test/', 'One'),
    tab(2, 'https://site.test/', 'Two')
  ])
  const other = sessionFixture([tab(1, 'https://other.test/', 'Other')])
  const manifest = { side_panel: { default_path: 'panel.html' } }
  own.load(
    {
      ...grant(undefined, undefined, ['sidePanel']),
      sidePanel: await ExtensionSidePanelState.load()
    },
    id,
    manifest
  )
  other.load(
    {
      ...grant(undefined, undefined, ['sidePanel']),
      sidePanel: await ExtensionSidePanelState.load()
    },
    id,
    manifest
  )
  own.load(grant('/profile/other-id', secondToken), otherId, {
    ...manifest,
    optional_permissions: ['sidePanel']
  })
  const call = (method: string, ...args: unknown[]) => json(own.call(`sidePanel.${method}`, args))
  expect(await call('getOptions', { tabId: 1 })).toEqual({
    ok: true,
    value: { enabled: true, path: 'panel.html' }
  })
  expect(await call('setOptions', { tabId: 1, enabled: false })).toEqual({ ok: true })
  expect(await call('getOptions', { tabId: 1 })).toEqual({
    ok: true,
    value: { tabId: 1, enabled: false }
  })
  expect(await call('setOptions', { tabId: 1, path: '/tab.html?mode=one#top' })).toEqual({
    ok: true
  })
  expect(await call('getOptions', { tabId: 1 })).toEqual({
    ok: true,
    value: { tabId: 1, enabled: false, path: 'tab.html?mode=one#top' }
  })
  expect(
    await call('setOptions', { path: `chrome-extension://${otherId}/foreign.html` })
  ).toMatchObject({ ok: false })
  expect(await call('setOptions', { tabId: 9, path: 'tab.html' })).toMatchObject({ ok: false })
  expect(await call('getOptions', { tabId: 2 })).toEqual({
    ok: true,
    value: { enabled: true, path: 'panel.html' }
  })
  expect(await call('setPanelBehavior', { openPanelOnActionClick: true })).toEqual({ ok: true })
  expect(await call('getPanelBehavior')).toEqual({
    ok: true,
    value: { openPanelOnActionClick: true }
  })
  expect(await json(other.call('sidePanel.getPanelBehavior', []))).toEqual({
    ok: true,
    value: { openPanelOnActionClick: false }
  })
  expect(await json(other.call('sidePanel.getOptions', [{ tabId: 1 }]))).toEqual({
    ok: true,
    value: { enabled: true, path: 'panel.html' }
  })
  expect(
    await json(
      own.call('sidePanel.getOptions', [{}], {
        token: secondToken,
        initiator: `chrome-extension://${otherId}`
      })
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('permission') })
  expect(await call('open', { tabId: 1 })).toMatchObject({
    ok: false,
    error: expect.stringContaining('user gesture')
  })
  const raw = { token: firstToken, method: 'sidePanel.open', args: [{ windowId: 10 }] }
  expect((await own.serve(JSON.stringify({ ...raw, gesture: true }))).status).toBe(400)
  const forged = await own.serve(JSON.stringify({ ...raw, gesture: 'f'.repeat(64) }))
  expect(await forged.json()).toMatchObject({
    ok: false,
    error: expect.stringContaining('user gesture')
  })
})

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

  it('returns Chrome-regex support only to an extension with declarative network access', async () => {
    const fixture = sessionFixture()
    const call = (regex: string) =>
      fixture.call('declarativeNetRequest.isRegexSupported', [{ regex }])
    fixture.load(grant())
    expect(await json(call('^(secure|static)\\.example$'))).toMatchObject({ ok: false })
    fixture.load(grant('/profile/one', firstToken, ['declarativeNetRequestWithHostAccess']))
    expect(await json(call('^(secure|static)\\.example$'))).toEqual({
      ok: true,
      value: { isSupported: true }
    })
    expect(await json(call('(a)\\1'))).toEqual({
      ok: true,
      value: { isSupported: false, reason: 'syntaxError' }
    })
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

  it('decodes a multibyte argument split across protocol body chunks', async () => {
    const fixture = sessionFixture()
    fixture.load(grant('/profile/one', firstToken, ['storage']))
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        token: firstToken,
        method: 'storage.managed.get',
        args: [{ label: 'café' }]
      })
    )
    const split = bytes.indexOf(0xc3) + 1
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split))
        controller.enqueue(bytes.subarray(split))
        controller.close()
      }
    })
    expect(await json(fixture.serve(body))).toEqual({ ok: true, value: { label: 'café' } })
  })

  it('requires declared permissions on navigation queries and management calls', async () => {
    const fixture = sessionFixture()
    fixture.load(grant('/profile/one', firstToken, ['tabs']))
    expect(await json(fixture.call('webNavigation.getAllFrames', [{ tabId: 1 }]))).toEqual({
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
