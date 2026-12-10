import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ExtensionNetworkSession } from './network-session'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const requests = vi.fn()
const completed = vi.fn()
const errors = vi.fn()
const paths: string[] = []

afterEach(async () => {
  vi.clearAllMocks()
  await Promise.all(paths.splice(0).map((path) => rm(path, { force: true, recursive: true })))
})

function request(url: string, webContentsId?: number): Electron.OnBeforeRequestListenerDetails {
  return {
    id: 12,
    url,
    method: 'GET',
    referrer: '',
    resourceType: 'script',
    webContentsId,
    initiatorOrigin: 'https://site.test',
    timestamp: 0,
    uploadData: []
  }
}

async function fixture({ permission = 'declarativeNetRequest', includeOutOfTree = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'quirky-dnr-'))
  paths.push(base)
  const path = await mkdtemp(join(base, 'current-'))
  await writeFile(
    join(base, 'other.json'),
    JSON.stringify([
      { id: 100, action: { type: 'block' }, condition: { urlFilter: 'outside.test' } }
    ])
  )
  await writeFile(
    join(path, 'rules.json'),
    `\uFEFF${JSON.stringify([
      { id: 1, action: { type: 'block' }, condition: { urlFilter: '||ads.test^' } },
      {
        id: 2,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'x-fixture', operation: 'set', value: 'admitted' }]
        },
        condition: { urlFilter: '||allowed.test^' }
      },
      {
        id: 3,
        action: { type: 'block' },
        condition: { urlFilter: '||chromewebstore.google.com^' }
      }
    ])}`
  )
  const rules = [{ id: 'rules', path: 'rules.json', enabled: true }]
  if (includeOutOfTree) {
    rules.push({ id: 'outside', path: '../other.json', enabled: true })
  }
  const extension: Electron.Extension = {
    id,
    name: 'Rules',
    version: '1',
    path,
    dynamicId: id,
    manifest: { declarative_net_request: { rule_resources: rules } },
    url: `chrome-extension://${id}`
  }
  let loaded: Electron.Extension | null = extension
  const runtime = new ExtensionNetworkSession(
    {
      extensions: { getExtension: () => loaded },
      webRequest: { onHeadersReceived: requests, onCompleted: completed, onErrorOccurred: errors }
    },
    () => true,
    (guest) => guest === 9
  )
  await runtime.load(
    extension,
    path,
    [permission],
    ['https://allowed.test/*', 'https://site.test/*'],
    1
  )
  return {
    runtime,
    retire: () => {
      loaded = null
    }
  }
}

it('blocks offered static rules only in owned web tabs and never in the Store', async () => {
  const { runtime, retire } = await fixture({ includeOutOfTree: true })
  expect(runtime.beforeRequest(request('https://ads.test/a.js', 9))).toEqual({ cancel: true })
  expect(runtime.beforeRequest(request('https://ads.test/a.js'))).toEqual({})
  expect(runtime.beforeRequest(request('https://ads.test/a.js', 10))).toEqual({})
  expect(runtime.beforeRequest(request('https://ads.test.elsewhere/a.js', 9))).toEqual({})
  expect(runtime.beforeRequest(request('https://outside.test/a.js', 9))).toEqual({})
  expect(runtime.beforeRequest(request('https://chromewebstore.google.com/a.js', 9))).toEqual({})
  expect(
    runtime.beforeRequest(request('https://fixture@chromewebstore.google.com:444/a.js', 9))
  ).toEqual({})
  retire()
  expect(runtime.beforeRequest(request('https://ads.test/a.js', 9))).toEqual({})
})

it('requires both host grants for header changes and drops decisions on unload', async () => {
  const { runtime } = await fixture({ permission: 'declarativeNetRequestWithHostAccess' })
  expect(runtime.beforeRequest(request('https://ads.test/a.js', 9))).toEqual({})
  const permitted = {
    ...request('https://allowed.test/a.js', 9),
    requestHeaders: { Accept: '*/*' }
  }
  const denied = { ...permitted, initiatorOrigin: 'https://ungranted.test' }
  runtime.beforeRequest(denied)
  expect(runtime.requestHeaders(denied)).toEqual({ Accept: '*/*' })
  runtime.beforeRequest(permitted)
  expect(runtime.requestHeaders(permitted)).toEqual({ Accept: '*/*', 'x-fixture': 'admitted' })
  runtime.unload(id)
  expect(runtime.requestHeaders(permitted)).toEqual({ Accept: '*/*' })
})
