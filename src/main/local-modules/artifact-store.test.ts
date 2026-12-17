import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { handleLocalModuleRequest } from './module-protocol'

vi.mock('electron', () => ({ webContents: {} }))

const COMPONENT = 'src/renderer/src/filter.tsx'
const ENTRY = 'file:///Quirky/out/renderer/local-index.html'
const entries = new Set([ENTRY])
const stores: LocalModuleArtifactStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.dispose()
  }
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

function localRequest(url: string, init?: RequestInit, initiatorOrigin = 'file://'): Request {
  return Object.assign(new Request(url, init), { initiatorOrigin })
}

function fetchArtifact(url: string, id = 7): Response {
  return handleLocalModuleRequest(localRequest(url), entries, (owner) => owner === id)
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

  it('admits only leased scoped URLs from a local desktop context and only on GET or HEAD', async () => {
    const body = 'register("☃")'
    const snapshot = publish(storeFor(), 1, [compilation(COMPONENT, body)])
    const { url } = entryFor(snapshot)
    expect(LocalModuleSnapshotSchema.safeParse(snapshot).success).toBe(true)
    const requested = handleLocalModuleRequest(
      localRequest(url, { headers: { Origin: 'null', 'Sec-Fetch-Dest': 'script' } }, 'null'),
      entries,
      (id) => id === 7
    )
    expect(requested.status).toBe(200)
    expect(requested.headers.get('Content-Type')).toContain('text/javascript')
    expect(requested.headers.get('Access-Control-Allow-Origin')).toBe('null')
    expect(requested.headers.get('Cache-Control')).toBe('no-store')
    expect(requested.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await requested.text()).toBe(body)

    const head = handleLocalModuleRequest(
      localRequest(url, { method: 'HEAD' }),
      entries,
      (id) => id === 7
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)))
    expect(await head.text()).toBe('')

    const admittedWindow = (id: number): boolean => id === 7
    for (const request of [
      new Request(url),
      localRequest(url, { headers: { Origin: 'null', Referer: ENTRY } }, 'https://paired.example'),
      localRequest(url, { headers: { Referer: 'file:///tmp/foreign.html' } }),
      localRequest(url, { headers: { 'Sec-Fetch-Dest': 'document' } }),
      localRequest(`${url}?download=1`),
      localRequest(`${url}/extra.js`),
      localRequest(`${LOCAL_MODULE_ORIGIN}/${'0'.repeat(64)}/${url.split('/').at(-1)}`)
    ]) {
      expect(handleLocalModuleRequest(request, entries, admittedWindow).status).toBe(404)
    }
    expect(
      handleLocalModuleRequest(localRequest(url, { method: 'POST' }), entries, admittedWindow)
        .status
    ).toBe(405)
    expect(fetchArtifact(url, 9).status).toBe(404)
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
    const image = fetchArtifact(imageUrl)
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
