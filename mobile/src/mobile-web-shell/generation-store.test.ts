import { describe, expect, it } from 'vitest'
import { createGenerationStore, MAX_CACHED_HOSTS } from './generation-store'
import { deriveHostCacheKey } from './host-cache-key'
import type { MobileWebBundleFetchResult } from '../transport/mobile-web-bundle-fetch'
import { computeMobileWebBundleId } from '../../../src/shared/mobile-web-bundle/manifest-contract'
import {
  createFakeGenerationFileSystem as createFakeFileSystem,
  FAKE_GENERATION_ROOT,
  type FakeGenerationFileSystem as FakeFileSystem
} from './generation-file-system-fake'

const ROOT = FAKE_GENERATION_ROOT
const HOST = deriveHostCacheKey('host-a')

function buildResult(options: {
  buildId?: string
  assets?: readonly { path: string; byteLength: number }[]
  bytes?: ReadonlyMap<string, Uint8Array>
}): MobileWebBundleFetchResult {
  const listed = options.assets ?? [
    { path: 'index.html', byteLength: 4 },
    { path: 'assets/app.js', byteLength: 2 }
  ]
  const assets = listed.map((asset, index) => ({
    path: asset.path,
    sha256: String(index).repeat(64).slice(0, 64),
    byteLength: asset.byteLength,
    contentType: 'text/html; charset=utf-8'
  }))
  const totalBytes = assets.reduce((sum, asset) => sum + asset.byteLength, 0)
  return {
    manifest: {
      schemaVersion: 1,
      buildId: options.buildId ?? computeMobileWebBundleId(assets),
      minCompatibleRuntimeProtocolVersion: 2,
      runtimeProtocolVersion: 2,
      entrypoint: 'index.html',
      totalBytes,
      assets
    },
    assets:
      options.bytes ??
      new Map(assets.map((asset) => [asset.path, new Uint8Array(asset.byteLength).fill(7)])),
    totalBytes,
    elapsedMs: 1
  }
}

// The manifest schema refuses any id but the one the assets decide.
const BUILD = buildResult({}).manifest.buildId
const SECOND = { assets: [{ path: 'index.html', byteLength: 8 }] }
const SECOND_BUILD = buildResult(SECOND).manifest.buildId

async function activate(
  store: ReturnType<typeof createGenerationStore>,
  hostKey: string,
  result = buildResult({})
): Promise<void> {
  await store.commitGeneration(await store.stageGeneration(hostKey, result))
}

function hostKeys(count: number): string[] {
  return Array.from({ length: count }, (_, index) => deriveHostCacheKey(`host-${index}`))
}

function setup() {
  const fs = createFakeFileSystem()
  return { fs, store: createGenerationStore({ fileSystem: fs }) }
}

/** A store with a generation already activated for each host. */
async function setupActivated(...hosts: string[]) {
  const context = setup()
  for (const host of hosts) {
    await activate(context.store, host)
  }
  return context
}

async function activeBuild(store: ReturnType<typeof createGenerationStore>, hostKey: string) {
  return (await store.readActiveGeneration(hostKey))?.buildId
}

const anyUnder = (fs: FakeFileSystem, prefix: string) =>
  fs.paths().some((path) => path.startsWith(prefix))

const anyContaining = (fs: FakeFileSystem, part: string) =>
  fs.paths().some((path) => path.includes(part))

function seedText(fs: FakeFileSystem, path: string, body: string): void {
  fs.seed(path, { kind: 'file', bytes: new TextEncoder().encode(body) })
}

describe('generation store', () => {
  it('stages and commits exactly the manifest, with the manifest written last', async () => {
    const { fs, store } = setup()

    await activate(store, HOST)

    expect(fs.paths()).toEqual([
      HOST,
      `${HOST}/generations`,
      `${HOST}/generations/${BUILD}`,
      `${HOST}/generations/${BUILD}/assets`,
      `${HOST}/generations/${BUILD}/assets/app.js`,
      `${HOST}/generations/${BUILD}/index.html`,
      `${HOST}/generations/${BUILD}/manifest.json`,
      `${HOST}/tmp`,
      'hosts.json'
    ])
    const staged = fs.writes.filter((path) => path.includes('/tmp/'))
    expect(staged.at(-1)).toBe(`${HOST}/tmp/${BUILD}/manifest.json`)
    expect(staged).toHaveLength(3)
    expect(fs.text('hosts.json')).toBe(JSON.stringify([HOST]))
  })

  it('reads back the activation it committed', async () => {
    const { store } = setup()

    await activate(store, HOST)
    const active = await store.readActiveGeneration(HOST)

    expect(active?.buildId).toBe(BUILD)
    expect(active?.directory).toBe(`${ROOT}/${HOST}/generations/${BUILD}`)
    expect(active?.manifest.entrypoint).toBe('index.html')
    expect(await store.readActiveGeneration(deriveHostCacheKey('never-opened'))).toBeNull()
  })

  it('refuses an asset that is missing or the wrong length, leaving no generation', async () => {
    const { fs, store } = setup()
    const missing = buildResult({ bytes: new Map([['index.html', new Uint8Array(4)]]) })
    const short = buildResult({
      bytes: new Map([
        ['index.html', new Uint8Array(4)],
        ['assets/app.js', new Uint8Array(1)]
      ])
    })

    await expect(store.stageGeneration(HOST, missing)).rejects.toThrow('assets/app.js is absent')
    await expect(store.stageGeneration(HOST, short)).rejects.toThrow("not the manifest's 2")
    expect(fs.paths()).toEqual([])
    expect(await store.readActiveGeneration(HOST)).toBeNull()
  })

  it('drops the staged tree when a write fails', async () => {
    const { fs, store } = setup()
    fs.failWritesAt(`${HOST}/tmp/${BUILD}/assets/app.js`)

    await expect(store.stageGeneration(HOST, buildResult({}))).rejects.toThrow('disk-full')

    expect(anyContaining(fs, `tmp/${BUILD}`)).toBe(false)
    expect(await store.readActiveGeneration(HOST)).toBeNull()
  })

  it('leaves no generation and no tmp for any host when a download is interrupted', async () => {
    const { fs, store } = setup()
    const other = deriveHostCacheKey('host-b')

    await store.stageGeneration(HOST, buildResult({}))
    await store.stageGeneration(other, buildResult({}))
    await store.sweepStagedGenerations()

    expect(anyContaining(fs, '/tmp')).toBe(false)
    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(await store.readActiveGeneration(other)).toBeNull()
  })

  it('treats a second commit of the same build as a no-op', async () => {
    const { fs, store } = setup()

    await activate(store, HOST)
    const before = fs.paths()
    const staged = await store.stageGeneration(HOST, buildResult({}))
    const active = await store.commitGeneration(staged)

    expect(active.buildId).toBe(BUILD)
    expect(fs.paths()).toEqual(before)
  })

  it('replaces the previous generation when the build id changes', async () => {
    const { fs, store } = setup()

    await activate(store, HOST)
    await activate(store, HOST, buildResult(SECOND))

    expect(anyContaining(fs, BUILD)).toBe(false)
    expect(await activeBuild(store, HOST)).toBe(SECOND_BUILD)
  })

  it('reads two generations as no activation and drops the host tree', async () => {
    const { fs, store } = await setupActivated(HOST)
    seedText(fs, `${HOST}/generations/${'c'.repeat(64)}/manifest.json`, '{}')

    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(anyUnder(fs, HOST)).toBe(false)
  })

  it.each([
    ['unparseable', 'not json'],
    ['mismatched', JSON.stringify({ ...buildResult({}).manifest, buildId: 'd'.repeat(64) })]
  ])('reads a %s manifest as no activation and drops the host tree', async (_name, body) => {
    const { fs, store } = await setupActivated(HOST)
    seedText(fs, `${HOST}/generations/${BUILD}/manifest.json`, body)

    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(anyUnder(fs, HOST)).toBe(false)
  })

  it('evicts the least recently activated host past the ceiling', async () => {
    const { fs, store } = setup()
    const hosts = hostKeys(MAX_CACHED_HOSTS + 1)

    for (const host of hosts) {
      await activate(store, host)
    }

    expect(await store.readActiveGeneration(hosts[0])).toBeNull()
    expect(anyUnder(fs, hosts[0])).toBe(false)
    for (const host of hosts.slice(1)) {
      expect(await activeBuild(store, host)).toBe(BUILD)
    }
    expect(fs.text('hosts.json')).toBe(JSON.stringify(hosts.slice(1)))
  })

  it('evicts a host with no index entry before the least recently activated one', async () => {
    const { fs, store } = setup()
    const [oldest, ...rest] = hostKeys(MAX_CACHED_HOSTS - 1)
    const orphan = deriveHostCacheKey('orphan')
    for (const host of [oldest, ...rest]) {
      await activate(store, host)
    }
    // Activated last, so recency alone would keep it; its index entry is what goes missing.
    await activate(store, orphan)
    const order = [oldest, ...rest]
    seedText(fs, 'hosts.json', JSON.stringify(order))

    await activate(store, deriveHostCacheKey('one-too-many'))

    expect(anyUnder(fs, orphan)).toBe(false)
    expect(await activeBuild(store, oldest)).toBe(BUILD)
  })

  it('counts a recommit of the build a host already has as use of that host', async () => {
    const hosts = hostKeys(MAX_CACHED_HOSTS)
    const [kept, evicted] = hosts
    const { fs, store } = await setupActivated(...hosts)
    // A redownload of the bundle the oldest host already has, which takes the same-build path.
    await activate(store, kept)

    await activate(store, deriveHostCacheKey('one-too-many'))

    expect(anyUnder(fs, evicted)).toBe(false)
    expect(await activeBuild(store, kept)).toBe(BUILD)
  })

  it('counts opening a cached generation as use of that host', async () => {
    const hosts = hostKeys(MAX_CACHED_HOSTS)
    const { fs, store } = await setupActivated(...hosts)
    expect(await activeBuild(store, hosts[0])).toBe(BUILD)

    await activate(store, deriveHostCacheKey('one-too-many'))

    expect(await activeBuild(store, hosts[0])).toBe(BUILD)
    expect(anyUnder(fs, hosts[1])).toBe(false)
  })

  it('writes nothing when a read finds no active generation', async () => {
    const { fs, store } = await setupActivated(HOST)
    const writesBefore = fs.writes.length

    expect(await store.readActiveGeneration(deriveHostCacheKey('never-opened'))).toBeNull()

    expect(fs.writes).toHaveLength(writesBefore)
    expect(fs.text('hosts.json')).toBe(JSON.stringify([HOST]))
  })

  it('returns the generation when an open cannot write the index', async () => {
    const { fs, store } = setup()
    const other = deriveHostCacheKey('other')
    await activate(store, HOST)
    await activate(store, other)
    fs.failWritesAt('hosts.json')

    expect(await activeBuild(store, HOST)).toBe(BUILD)
    expect(fs.text('hosts.json')).toBe(JSON.stringify([HOST, other]))
  })

  it('rewrites the index on an open only when the host is not already the newest', async () => {
    const { fs, store } = setup()
    const [older, newest] = hostKeys(2)
    await activate(store, older)
    await activate(store, newest)
    const before = { text: fs.text('hosts.json'), writes: fs.writes.length }

    expect(await activeBuild(store, newest)).toBe(BUILD)
    expect({ text: fs.text('hosts.json'), writes: fs.writes.length }).toEqual(before)

    expect(await activeBuild(store, older)).toBe(BUILD)
    expect(fs.text('hosts.json')).toBe(JSON.stringify([newest, older]))
  })

  it('reads the timestamp record earlier builds wrote as an empty order', async () => {
    const { fs, store } = setup()
    const other = deriveHostCacheKey('other')
    seedText(fs, 'hosts.json', JSON.stringify({ [HOST]: 1, [other]: 2 }))
    await activate(store, other)

    expect(fs.text('hosts.json')).toBe(JSON.stringify([other]))
  })

  it('never counts or evicts a host that is only mid-download', async () => {
    const hosts = hostKeys(MAX_CACHED_HOSTS)
    const oldest = hosts[0]
    const downloading = deriveHostCacheKey('downloading')
    const { fs, store } = await setupActivated(...hosts)
    const staged = await store.stageGeneration(downloading, buildResult({}))

    await activate(store, deriveHostCacheKey('one-too-many'))

    expect(anyUnder(fs, oldest)).toBe(false)
    expect(fs.text(`${staged.directory.slice(ROOT.length + 1)}/manifest.json`)).not.toBeNull()
    await store.commitGeneration(staged)
    expect(await activeBuild(store, downloading)).toBe(BUILD)
  })

  it('serializes two stage calls for one host and build', async () => {
    const { fs, store } = setup()
    // One build id over two asset lists is what makes an interleaved pair visible.
    const staging = `${HOST}/tmp/${BUILD}`
    const earlier = buildResult({
      buildId: BUILD,
      assets: [{ path: 'assets/earlier.js', byteLength: 2 }]
    })
    const later = buildResult({
      buildId: BUILD,
      assets: [{ path: 'assets/later.js', byteLength: 3 }]
    })

    const [first, second] = await Promise.all([
      store.stageGeneration(HOST, earlier),
      store.stageGeneration(HOST, later)
    ])

    expect(first.directory).toBe(second.directory)
    expect(fs.writes).toEqual([
      `${staging}/assets/earlier.js`,
      `${staging}/manifest.json`,
      `${staging}/assets/later.js`,
      `${staging}/manifest.json`
    ])
    expect(fs.paths().filter((path) => path.startsWith(`${staging}/assets/`))).toEqual([
      `${staging}/assets/later.js`
    ])
  })

  it('drops residue from an earlier attempt instead of staging over it', async () => {
    const { fs, store } = setup()
    const staging = `${HOST}/tmp/${BUILD}`
    fs.seed(`${staging}/assets/orphan.js`, { kind: 'file', bytes: new Uint8Array(1) })

    await store.stageGeneration(HOST, buildResult({}))

    expect(fs.paths().some((path) => path.endsWith('orphan.js'))).toBe(false)
  })

  it('refuses a path that escapes the staged tree, and a host key that is not one', async () => {
    const { fs, store } = setup()
    const escapes = [
      '../outside.js',
      'assets/../../outside.js',
      '/etc/passwd',
      'assets//app.js',
      'manifest.json',
      'Manifest.JSON'
    ]

    for (const path of escapes) {
      const result = buildResult({ assets: [{ path, byteLength: 1 }] })
      await expect(store.stageGeneration(HOST, result)).rejects.toThrow('refuses to stage')
    }
    await expect(store.stageGeneration('host-a', buildResult({}))).rejects.toThrow(
      'not a host cache key'
    )
    expect(fs.paths()).toEqual([])
  })

  it('deletes one host tree without touching another', async () => {
    const fs = createFakeFileSystem()
    const other = deriveHostCacheKey('host-b')
    const store = createGenerationStore({ fileSystem: fs })
    await activate(store, HOST)
    await activate(store, other)

    await store.deleteHostCache(HOST)

    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(await activeBuild(store, other)).toBe(BUILD)
    expect(fs.text('hosts.json')).toBe(JSON.stringify([other]))
  })

  it('refuses a rename that did not carry the tree, as Android below API 26 can', async () => {
    const { fs, store } = setup()
    fs.loseContentsOnMove()

    const staged = await store.stageGeneration(HOST, buildResult({}))
    await expect(store.commitGeneration(staged)).rejects.toThrow('did not carry its manifest')

    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(anyContaining(fs, 'generations/')).toBe(false)
  })

  it('keeps the host tree when the manifest read fails, and drops it when it is missing', async () => {
    const { fs, store } = setup()
    const manifest = `${HOST}/generations/${BUILD}/manifest.json`
    await activate(store, HOST)
    const before = fs.paths()

    fs.failReadsAt(manifest)
    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(fs.paths()).toEqual(before)

    fs.failReadsAt(null)
    await fs.delete(`${ROOT}/${manifest}`)
    expect(await store.readActiveGeneration(HOST)).toBeNull()
    expect(anyUnder(fs, HOST)).toBe(false)
  })

  it('activates normally when the recency index cannot be read', async () => {
    const { fs, store } = setup()
    seedText(fs, 'hosts.json', '[]')
    fs.failReadsAt('hosts.json')

    await activate(store, HOST)

    expect(await activeBuild(store, HOST)).toBe(BUILD)
  })

  // What a crash between the rename and the post-rename check can leave behind.
  it.each([
    ['directory', { kind: 'directory' }],
    ['file', { kind: 'file', bytes: new Uint8Array(1) }]
  ] as const)(
    'replaces a %s named for the build id that is not a readable generation',
    async (_name, seeded) => {
      const { fs, store } = setup()
      fs.seed(`${HOST}/generations/${BUILD}`, seeded)

      await activate(store, HOST)

      expect(await activeBuild(store, HOST)).toBe(BUILD)
      expect(fs.text(`${HOST}/generations/${BUILD}/index.html`)).not.toBeNull()
    }
  )

  it('drops an aborted staging without touching the activation', async () => {
    const { fs, store } = await setupActivated(HOST)

    const staged = await store.stageGeneration(HOST, buildResult(SECOND))
    await store.abortStagedGeneration(staged)

    expect(anyContaining(fs, SECOND_BUILD)).toBe(false)
    expect(await activeBuild(store, HOST)).toBe(BUILD)
  })

  it('returns the activation even when the recency index cannot be written', async () => {
    const { fs, store } = setup()
    fs.failWritesAt('hosts.json')

    const staged = await store.stageGeneration(HOST, buildResult({}))
    const active = await store.commitGeneration(staged)

    expect(active.buildId).toBe(BUILD)
    expect(await activeBuild(store, HOST)).toBe(BUILD)
    expect(fs.text('hosts.json')).toBeNull()
  })

  it('refuses a handle whose staged tree is gone without touching the activation', async () => {
    const { store } = await setupActivated(HOST)

    const staged = await store.stageGeneration(HOST, buildResult(SECOND))
    await store.abortStagedGeneration(staged)

    await expect(store.commitGeneration(staged)).rejects.toThrow('no longer on disk')
    expect(await activeBuild(store, HOST)).toBe(BUILD)
  })

  it('prunes an index entry whose host tree is gone', async () => {
    const { fs, store } = setup()
    const stale = deriveHostCacheKey('uninstalled')
    seedText(fs, 'hosts.json', JSON.stringify([stale]))

    await activate(store, HOST)

    expect(fs.text('hosts.json')).toBe(JSON.stringify([HOST]))
  })

  it('refuses a staged handle it did not issue', async () => {
    const { fs, store } = await setupActivated(HOST)
    const before = fs.paths()
    const forged = {
      hostKey: HOST,
      buildId: SECOND_BUILD,
      // Aimed at the live generation, which commit would rename over and abort would delete.
      directory: `${ROOT}/${HOST}/generations/${BUILD}`,
      manifest: buildResult({}).manifest
    }

    await expect(store.commitGeneration(forged)).rejects.toThrow('did not issue')
    await expect(store.abortStagedGeneration(forged)).rejects.toThrow('did not issue')
    expect(fs.paths()).toEqual(before)
    expect(await activeBuild(store, HOST)).toBe(BUILD)
  })

  it('ignores a directory under the cache root that is not a host key', async () => {
    const { fs, store } = setup()
    fs.seed('not-a-host-key/stray.txt', { kind: 'file', bytes: new Uint8Array(1) })
    const hosts = ['a', 'b', 'c', 'd'].map((name) => deriveHostCacheKey(name))

    for (const host of hosts) {
      await activate(store, host)
    }
    await store.sweepStagedGenerations()

    expect(fs.paths()).toContain('not-a-host-key/stray.txt')
    for (const host of hosts) {
      expect(await activeBuild(store, host)).toBe(BUILD)
    }
  })
})

// An older build's interrupted rewrite can leave `manifest-next.json`, which is never read.
describe('a pending manifest left by an older build', () => {
  const MANIFEST_PATH = `${HOST}/generations/${BUILD}/manifest.json`
  const NEXT_PATH = `${HOST}/generations/${BUILD}/manifest-next.json`

  function seedPending(fs: FakeFileSystem): void {
    const body = JSON.stringify({ ...buildResult({}).manifest, routes: [] })
    seedText(fs, NEXT_PATH, body)
  }

  it('reads the manifest beside it and leaves it inert', async () => {
    const { fs, store } = await setupActivated(HOST)
    const stored = fs.text(MANIFEST_PATH)
    seedPending(fs)

    expect(await activeBuild(store, HOST)).toBe(BUILD)

    expect(fs.text(MANIFEST_PATH)).toBe(stored)
  })

  it('drops the host tree for a redownload when it is the only manifest left', async () => {
    const { fs, store } = await setupActivated(HOST)
    seedPending(fs)
    await fs.delete(`${ROOT}/${MANIFEST_PATH}`)

    expect(await store.readActiveGeneration(HOST)).toBeNull()

    expect(anyUnder(fs, `${HOST}/generations`)).toBe(false)
  })
})
