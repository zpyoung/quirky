import type { Session, WebContents, WebFrameMain } from 'electron'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  markStyleAsset,
  markStyleImport,
  markStyleSource
} from '../../../config/module-lab/style-assets.mjs'
import {
  LOCAL_MODULE_ORIGIN,
  LocalModuleSnapshotSchema,
  type LocalModuleCompiledEntry,
  type LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import { createArtifactStore, type LocalModuleArtifactStore } from './artifact-store'
import { installLocalModuleProtocol } from './module-protocol'

const COMPONENT = 'src/renderer/src/filter.tsx'
const ENTRY = 'file:///Quirky/out/renderer/local-index.html'
const stores: LocalModuleArtifactStore[] = []
const delivery = deliveryFixture()

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.dispose()
  }
  vi.restoreAllMocks()
})

function compilation(
  id: string,
  bytes: string | Buffer,
  kind: LocalModuleCompiledEntry['kind'] = 'component',
  imports: LocalModuleCompiledEntry['imports'] = []
): LocalModuleCompiledEntry {
  const hash = createHash('sha256').update(bytes).digest('hex')
  return {
    id,
    kind,
    body: typeof bytes === 'string' ? bytes : bytes.toString('base64'),
    digest: hash,
    hash,
    imports,
    exports: []
  }
}

function storeFor(
  readInstalled?: (id: string) => LocalModuleCompiledEntry | undefined,
  metadata?: unknown
): LocalModuleArtifactStore {
  const store = createArtifactStore(readInstalled, () => metadata)
  stores.push(store)
  return store
}

function publish(
  store: LocalModuleArtifactStore,
  revision: number,
  modules: LocalModuleCompiledEntry[],
  windows = [7]
): LocalModuleSnapshot {
  const owners = new Map(modules.map(({ id }) => [id, 'binding']))
  return store.publish(revision, modules, owners, false, windows)
}

function entryFor(snapshot: LocalModuleSnapshot, id = COMPONENT) {
  const entry = snapshot.modules.find((module) => module.id === id)
  if (!entry) {
    throw new Error(`Missing snapshot entry: ${id}`)
  }
  return entry
}

function deliveryFixture() {
  type Details = Electron.OnBeforeSendHeadersListenerDetails
  type Reply = Electron.BeforeSendResponse
  type Listener = (details: Details, callback: (reply: Reply) => void) => void
  const handle = vi.fn<(scheme: string, handler: (request: Request) => Response) => void>()
  const onBeforeSendHeaders =
    vi.fn<(filter: Electron.WebRequestFilter, listener: Listener) => void>()
  const session = {
    protocol: { handle },
    webRequest: { onBeforeSendHeaders }
  } as unknown as Session
  const windows = new Map<number, WebContents>()
  function window(id: number): WebContents {
    let contents = windows.get(id)
    if (!contents) {
      contents = {
        id,
        session,
        isDestroyed: () => false,
        mainFrame: { url: ENTRY }
      } as unknown as WebContents
      windows.set(id, contents)
    }
    return contents
  }

  installLocalModuleProtocol(
    [{ session, entry: 'index' }],
    (contents, frame) =>
      windows.get(contents.id) === contents && contents.mainFrame === frame && frame.url === ENTRY
  )
  const listener = onBeforeSendHeaders.mock.calls[0]?.[1]
  const serve = handle.mock.calls[0]?.[1]
  if (!listener || !serve) {
    throw new Error('Artifact protocol not installed')
  }

  function authorize(url: string, id = 7, overrides: Partial<Details> = {}): Reply {
    const contents = window(id)
    const reply = vi.fn<(response: Reply) => void>()
    listener(
      {
        id: 1,
        method: 'GET',
        resourceType: 'script',
        url,
        webContentsId: id,
        webContents: contents,
        frame: contents.mainFrame,
        referrer: '',
        timestamp: 0,
        requestHeaders: {},
        ...overrides
      },
      reply
    )
    const result = reply.mock.calls[0]?.[0]
    if (!result) {
      throw new Error('Artifact request was not answered')
    }
    return result
  }

  function request(url: string, id = 7, overrides: Partial<Details> = {}): Request {
    const { requestHeaders } = authorize(url, id, overrides)
    if (!requestHeaders) {
      throw new Error('Native request did not receive a delivery grant')
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(requestHeaders)) {
      headers.set(name, typeof value === 'string' ? value : value.join(', '))
    }
    if (headers.get('origin') === 'null') {
      headers.delete('origin')
    }
    const request = new Request(url, { method: overrides.method, headers })
    return overrides.initiatorOrigin === undefined
      ? request
      : Object.assign(request, { initiatorOrigin: overrides.initiatorOrigin })
  }

  return {
    authorize,
    request,
    retire: (id: number) => windows.delete(id),
    serve
  }
}

function fetchArtifact(url: string, id = 7): Response {
  return delivery.serve(delivery.request(url, id))
}

describe('local module artifact delivery', () => {
  it('leaves the active revision intact when compiled bytes or companion CSS are tampered with', async () => {
    const store = storeFor()
    const component = compilation(COMPONENT, 'register("initial")')
    const initial = publish(store, 1, [component])
    store.acknowledge(7, 1)
    const url = entryFor(initial).url
    component.body = 'register("tampered")'
    expect(() => publish(store, 2, [component])).toThrow('artifact hash mismatch')

    const next = compilation(COMPONENT, 'register("next")')
    next.style = { body: '.panel { color: blue }', hash: component.hash }
    expect(() => publish(store, 2, [next])).toThrow('artifact hash mismatch')
    expect(await fetchArtifact(url).text()).toBe('register("initial")')

    const valid = publish(store, 2, [compilation(COMPONENT, next.body)])
    expect(await fetchArtifact(entryFor(valid).url).text()).toBe(next.body)
  })

  it('serves GET and HEAD from the connected frame even without an initiator or referrer', async () => {
    const body = 'register("☃")'
    const snapshot = publish(storeFor(), 1, [compilation(COMPONENT, body)])
    const { url } = entryFor(snapshot)
    expect(LocalModuleSnapshotSchema.safeParse(snapshot).success).toBe(true)

    // Electron may omit the initiator and strips the opaque Origin header in protocol.handle.
    const request = delivery.request(url, 7, {
      requestHeaders: { Origin: 'null', 'Sec-Fetch-Dest': 'script' }
    })
    const requested = delivery.serve(request)
    expect(requested.status).toBe(200)
    expect(requested.headers.get('Content-Type')).toContain('text/javascript')
    expect(requested.headers.get('Access-Control-Allow-Origin')).toBe('null')
    expect(requested.headers.get('Cache-Control')).toBe('no-store')
    expect(requested.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await requested.text()).toBe(body)
    expect(delivery.serve(request).status).toBe(404)

    const head = delivery.serve(
      delivery.request(url, 7, {
        method: 'HEAD',
        initiatorOrigin: 'file://',
        requestHeaders: { Origin: 'file://' }
      })
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('Access-Control-Allow-Origin')).toBe('file://')
    expect(head.headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)))
    expect(await head.text()).toBe('')
  })

  it('refuses untrusted frames, remote origins, invalid destinations, methods and URLs', () => {
    const { url } = entryFor(publish(storeFor(), 1, [compilation(COMPONENT, 'register(7)')]))
    const forgedHeaders = { Origin: 'null', Referer: ENTRY }
    const childFrame = { url: ENTRY } as unknown as WebFrameMain
    expect(
      delivery.serve(
        Object.assign(new Request(url, { headers: forgedHeaders }), { initiatorOrigin: 'file://' })
      ).status
    ).toBe(404)
    for (const overrides of [
      { frame: childFrame },
      { frame: null },
      { initiatorOrigin: 'https://paired.example' }
    ]) {
      expect(
        delivery.authorize(url, 7, { requestHeaders: forgedHeaders, ...overrides }).cancel
      ).toBe(true)
    }
    expect(delivery.authorize(url, 7, { method: 'POST' }).cancel).toBe(true)
    expect(delivery.serve(new Request(url, { method: 'POST' })).status).toBe(405)
    const remote = delivery.request(url)
    expect(
      delivery.serve(Object.assign(remote, { initiatorOrigin: 'https://paired.example' })).status
    ).toBe(404)
    expect(
      delivery.serve(
        delivery.request(url, 7, { requestHeaders: { Origin: 'https://paired.example' } })
      ).status
    ).toBe(404)
    expect(
      delivery.serve(delivery.request(url, 7, { requestHeaders: { 'Sec-Fetch-Dest': 'document' } }))
        .status
    ).toBe(404)
    for (const invalid of [
      `${url}?download=1`,
      `${url}/extra.js`,
      `${LOCAL_MODULE_ORIGIN}/${'0'.repeat(64)}/${url.split('/').at(-1)}`
    ]) {
      expect(fetchArtifact(invalid).status).toBe(404)
    }
  })

  it('binds grants to the request and checks the window lease again before serving', () => {
    const store = storeFor()
    const { url } = entryFor(publish(store, 1, [compilation(COMPONENT, 'register(7)')]))
    const request = delivery.request(url)
    expect(delivery.serve(new Request(`${url}?extra=1`, { headers: request.headers })).status).toBe(
      404
    )
    expect(delivery.serve(request).status).toBe(404)
    expect(fetchArtifact(url, 9).status).toBe(404)

    const retired = delivery.request(url)
    delivery.retire(7)
    expect(delivery.serve(retired).status).toBe(404)

    const late = delivery.request(url)
    store.disconnect(7)
    expect(delivery.serve(late).status).toBe(404)
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ['[local modules] Artifact request refused (grant-mismatch)'],
      ['[local modules] Artifact request refused (grant-missing)'],
      ['[local modules] Artifact request refused (artifact-unleased)'],
      ['[local modules] Artifact request refused (frame)'],
      ['[local modules] Artifact request refused (artifact-unleased)']
    ])
  })

  it('never puts backend worker code or an unsupported asset into the renderer snapshot', () => {
    const store = storeFor()
    const worker = compilation(
      'src/main/local-modules/font-list.worker.ts',
      'module.exports = {}',
      'worker'
    )
    const component = compilation(COMPONENT, 'register("UI")')
    const snapshot = publish(store, 1, [worker, component])
    expect(snapshot.modules.map(({ id }) => id)).toEqual([COMPONENT])
    expect(() =>
      publish(store, 2, [compilation('src/renderer/src/markup.html', Buffer.from('<p>'), 'asset')])
    ).toThrow('Unsupported local module asset type')
    expect(() => publish(store, 2, [{ ...worker, kind: 'helper' }])).toThrow('Host-only module')
    expect(fetchArtifact(entryFor(snapshot).url).status).toBe(200)
  })

  it('publishes only the approved renderer root bytes for a guarded boot', async () => {
    const store = storeFor()
    const root = compilation('src/renderer/src/main.tsx', 'register("entry")', 'root')
    const approved = new Map([[root.id, root.digest]])
    const owners = new Map([[root.id, 'binding']])
    expect(() => publish(store, 1, [root])).toThrow('Host-only')
    const snapshot = store.publish(1, [root], owners, false, [7], approved)
    expect(await fetchArtifact(entryFor(snapshot, root.id).url).text()).toBe(root.body)
    const changed = compilation(root.id, 'register("changed")', 'root')
    expect(() => store.publish(2, [changed], owners, false, [7], approved)).toThrow('Host-only')
    const preload = compilation('src/preload/index.ts', 'register("preload")', 'root')
    expect(() =>
      store.publish(
        2,
        [preload],
        new Map([[preload.id, 'binding']]),
        false,
        [7],
        new Map([[preload.id, preload.digest]])
      )
    ).toThrow('Host-only')
  })

  it('publishes installed resources/ images and refuses host files', async () => {
    const store = storeFor()
    const imageId = 'resources/app-icons/blue.png'
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const snapshot = publish(store, 1, [compilation(imageId, png, 'asset')])
    const entry = entryFor(snapshot, imageId)
    expect(entry.kind).toBe('asset')
    const response = fetchArtifact(entry.url)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('image/png')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)

    const invalid: LocalModuleCompiledEntry[] = [
      compilation('resources/app-icons/host.cjs', Buffer.from('host code'), 'asset'),
      compilation('resources/app-icons/readme.txt', Buffer.from('text'), 'asset'),
      compilation('resources/node_modules/blue.png', png, 'asset'),
      compilation(`${imageId}?url`, png, 'asset'),
      compilation(imageId, png, 'component'),
      compilation('src/main/secret.png', png, 'asset')
    ]
    for (const candidate of invalid) {
      expect(() => publish(store, 2, [candidate])).toThrow('Host-only module')
    }
    expect(fetchArtifact(entry.url).status).toBe(200)
  })

  it('checks binary hashes and leases linked stylesheet resources at their authored cascade position', async () => {
    const iconId = 'src/renderer/src/icon.svg'
    const installedIconId = 'installed-package/assets/base.svg'
    const styleId = 'src/renderer/src/panel.css'
    const installedStyleId = 'src/renderer/src/conditional.css'
    const newImportId = 'src/renderer/src/extra.css'
    const sheetId = 'local-assets/index-ab12.css'
    const icon = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><g id="mask"/></svg>')
    const base = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const store = storeFor(
      (id) => (id === installedIconId ? compilation(id, base, 'asset') : undefined),
      {
        assets: { [installedIconId]: 'local-assets/base-123.svg' },
        styles: {
          [installedStyleId]: `.fallback { background: ${markStyleAsset(installedIconId)}; }`,
          [newImportId]: '.extra { display: grid }'
        },
        sheets: {
          [sheetId]: `.before {} ${markStyleSource(
            styleId,
            `.original {} ${markStyleSource(newImportId, '.extra { display: grid }')}`
          )} .after {}`
        }
      }
    )
    const css = compilation(
      styleId,
      `.replacement { mask-image: ${markStyleAsset(iconId, '#mask')}; } @media print { ${markStyleImport(installedStyleId)} }`,
      'style',
      [
        { spec: './icon.svg', key: iconId, names: ['default'] },
        { spec: './conditional.css', key: installedStyleId, names: [] }
      ]
    )
    const editedIcon = compilation(iconId, icon, 'asset')
    expect(() =>
      publish(store, 1, [css, { ...editedIcon, body: base.toString('base64') }])
    ).toThrow('artifact hash mismatch')
    expect(() => publish(store, 1, [{ ...css, imports: [] }, editedIcon])).toThrow(
      'Undeclared stylesheet dependency'
    )

    const importer = compilation(COMPONENT, 'register("filter")', 'component', [
      { spec: './panel.css', key: styleId, names: [] },
      { spec: './extra.css', key: newImportId, names: [] }
    ])
    const snapshot = publish(store, 1, [css, editedIcon, importer])
    const imageUrl = entryFor(snapshot, iconId).url
    const replacement = entryFor(snapshot, sheetId)
    expect(new Set(replacement.imports?.map(({ key }) => key))).toEqual(
      new Set([styleId, installedStyleId])
    )
    const sheetUrl = replacement.url
    const standalone = entryFor(snapshot, styleId)
    expect(standalone.styleUrl).toBe(standalone.url)
    const installedFallback = entryFor(snapshot, newImportId)
    expect(installedFallback.kind).toBe('style')
    expect(installedFallback.styleUrl).toBe(installedFallback.url)
    expect(await fetchArtifact(installedFallback.url).text()).toBe('.extra { display: grid }')
    const response = fetchArtifact(sheetUrl)
    expect(response.headers.get('Content-Type')).toContain('text/css')
    const sheet = await response.text()
    expect(sheet).not.toContain('.original')
    expect(sheet).not.toContain('.extra')
    expect(sheet).toMatch(/\.before.*\.replacement.*\.after/s)
    expect(sheet).toContain(`url("${imageUrl}#mask")`)
    const installedUrl = /@media print\s*\{\s*\.fallback\s*\{\s*background: url\("([^"]+)"\)/.exec(
      sheet
    )?.[1]
    if (!installedUrl) {
      throw new Error('Installed @import did not expand inside the media condition')
    }
    expect(await fetchArtifact(installedUrl).text()).toBe(base.toString())
    const image = fetchArtifact(`${imageUrl}#mask`)
    expect(image.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(image.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(Buffer.from(await image.arrayBuffer())).toEqual(icon)

    store.acknowledge(7, 1)
    publish(store, 2, [])
    expect(fetchArtifact(installedUrl).status).toBe(200)
    store.acknowledge(7, 2)
    expect(fetchArtifact(installedUrl).status).toBe(404)
    expect(fetchArtifact(sheetUrl).status).toBe(404)
  })

  it('retains last good bytes across failed acknowledgements and bounds frozen pending leases', () => {
    const store = storeFor()
    const urlAt = (revision: number): string =>
      entryFor(publish(store, revision, [compilation(COMPONENT, `register(${revision})`)])).url
    const original = urlAt(1)
    store.acknowledge(7, 1)
    const failed = urlAt(2)
    store.acknowledge(7, 2, true)
    expect(fetchArtifact(failed).status).toBe(404)
    expect(fetchArtifact(original).status).toBe(200)

    const superseded = urlAt(3)
    const pending = urlAt(4)
    const latest = urlAt(5)
    store.acknowledge(7, 3)
    expect(fetchArtifact(superseded).status).toBe(404)
    expect(fetchArtifact(original).status).toBe(200)
    expect(fetchArtifact(pending).status).toBe(200)
    expect(fetchArtifact(latest).status).toBe(200)
    store.acknowledge(7, 5)
    store.acknowledge(7, 4)
    expect(fetchArtifact(original).status).toBe(404)
    expect(fetchArtifact(pending).status).toBe(404)
    expect(fetchArtifact(latest).status).toBe(200)
  })

  it('leases the current graph to late joiners and isolates disconnect and installed fallback', () => {
    const store = storeFor()
    store.retain(7, 0)
    store.acknowledge(7, 0)
    const first = entryFor(publish(store, 1, [compilation(COMPONENT, 'register(1)')])).url
    store.acknowledge(7, 1)
    store.retain(8, 1)
    store.acknowledge(8, 1)
    const next = entryFor(publish(store, 2, [compilation(COMPONENT, 'register(2)')])).url
    expect(fetchArtifact(next, 8).status).toBe(404)
    store.acknowledge(7, 1, true, true)
    expect(fetchArtifact(first).status).toBe(404)
    expect(fetchArtifact(next).status).toBe(200)
    expect(fetchArtifact(first, 8).status).toBe(200)
    store.disconnect(8)
    expect(fetchArtifact(first, 8).status).toBe(404)
    store.disconnect(7)
    expect(fetchArtifact(next).status).toBe(404)
    store.retain(9, 2)
    expect(fetchArtifact(next, 9).status).toBe(200)
    store.dispose()
    expect(fetchArtifact(next, 9).status).toBe(404)
  })
})
