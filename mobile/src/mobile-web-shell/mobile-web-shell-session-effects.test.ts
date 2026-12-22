import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileWebShellSessionEvent } from './mobile-web-shell-session-contract'

/** Each place a read of the host's generation can fail, and the cause it reports. */
const doubles = vi.hoisted(() => ({
  manifest: (): Promise<unknown> => Promise.reject(new Error('no manifest staged')),
  fetch: (): Promise<unknown> => Promise.reject(new Error('no fetch staged'))
}))

vi.mock('../transport/rpc-operation', () => ({
  defineRpcOperation: (definition: unknown) => definition,
  runRpcOperation: () => doubles.manifest()
}))
vi.mock('../transport/mobile-web-bundle-fetch', () => ({
  fetchMobileWebBundle: () => doubles.fetch()
}))

import { MobileWebBundleFetchError } from '../transport/mobile-web-bundle-fetch-refusal'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import { createFakeGenerationFileSystem } from './generation-file-system-fake'
import { createGenerationStore, type GenerationStore } from './generation-store'
import { deriveHostCacheKey } from './host-cache-key'
import { download, openCache, readManifest } from './mobile-web-shell-session-effects'
import { inertGenerationStore } from './mobile-web-shell-session-test-fixtures'

// The mocked operations never touch the client; it only has to exist.
const CLIENT = rpcTestClient([])

const MANIFEST = {
  schemaVersion: 1,
  buildId: 'c'.repeat(64),
  minCompatibleRuntimeProtocolVersion: 2,
  runtimeProtocolVersion: 5,
  entrypoint: 'index.html',
  totalBytes: 1,
  assets: [{ path: 'index.html', sha256: '1'.repeat(64), byteLength: 1, contentType: 'text/html' }]
}

function storeThat(fail: 'stage' | 'commit' | null): GenerationStore {
  const reject = async (): Promise<never> => {
    throw new Error('simulated disk-full write')
  }
  return inertGenerationStore({
    ...(fail === 'stage' ? { stageGeneration: reject } : {}),
    ...(fail === 'commit' ? { commitGeneration: reject } : {})
  })
}

function runtimeOver(store: GenerationStore) {
  return {
    createStore: () => store,
    mintSessionId: () => 's',
    now: () => 0,
    setTimer: () => () => {}
  }
}

function collect(): {
  events: MobileWebShellSessionEvent[]
  send: (e: MobileWebShellSessionEvent) => void
} {
  const events: MobileWebShellSessionEvent[] = []
  return { events, send: (event) => events.push(event) }
}

async function runDownload(client: RpcClient | null, store: GenerationStore) {
  const { events, send } = collect()
  await download({
    client,
    store,
    hostKey: 'k',
    flow: 3,
    runtime: runtimeOver(store),
    startedAt: 0,
    downloads: new Set(),
    send
  })
  return events.filter((event) => event.type === 'download-failed')
}

describe('the manifest read', () => {
  beforeEach(() => {
    doubles.manifest = () => Promise.reject(new Error('no manifest staged'))
  })

  it('with no client reports no connection', async () => {
    const { events, send } = collect()
    await readManifest(null, 3, send)
    expect(events).toEqual([
      { type: 'download-failed', flow: 3, cause: { reason: 'no-connection', hostCode: null } }
    ])
  })

  it.each([
    [
      'cut off by the link reports the link',
      markRpcDeliveryUnknown(new Error('socket closed')),
      { reason: 'connection-lost' }
    ],
    [
      "refused by the host reports the host's code",
      new Error('invalid_argument: mobile_web_bundle_unavailable'),
      { reason: 'host-refused', hostCode: 'mobile_web_bundle_unavailable' }
    ]
  ])('%s', async (_name, rejection, cause) => {
    doubles.manifest = () => Promise.reject(rejection)
    const { events, send } = collect()
    await readManifest(CLIENT, 3, send)
    expect(events).toMatchObject([{ cause }])
  })
})

describe('the page version the floor reads', () => {
  it('is carried from the host manifest to the reducer', async () => {
    doubles.manifest = () => Promise.resolve({ manifest: { ...MANIFEST, pageVersion: 4 } })
    const { events, send } = collect()
    await readManifest(CLIENT, 3, send)
    expect(events).toMatchObject([{ type: 'manifest-read', manifest: { pageVersion: 4 } }])
  })

  it('is carried from the cached manifest to the generation judged against the host', async () => {
    const store: GenerationStore = {
      ...storeThat(null),
      readActiveGeneration: async () => ({
        buildId: MANIFEST.buildId,
        directory: 'd',
        manifest: { ...MANIFEST, pageVersion: 4, routes: [] }
      })
    }
    expect((await openCache(store, 'k'))?.compat.pageVersion).toBe(4)
  })
})

describe('the download', () => {
  beforeEach(() => {
    doubles.fetch = () =>
      Promise.resolve({
        manifest: MANIFEST,
        assets: new Map([['index.html', new Uint8Array(1)]]),
        totalBytes: 1,
        elapsedMs: 1
      })
  })

  it('with no client reports no connection', async () => {
    expect(await runDownload(null, storeThat(null))).toMatchObject([
      { cause: { reason: 'no-connection' } }
    ])
  })

  it('refusing the bytes reports the refusal', async () => {
    doubles.fetch = () =>
      Promise.reject(new MobileWebBundleFetchError('asset-checksum-mismatch', 'hashed x, not y'))
    expect(await runDownload(CLIENT, storeThat(null))).toMatchObject([
      { cause: { reason: 'asset-checksum-mismatch', hostCode: null } }
    ])
  })

  it.each(['stage', 'commit'] as const)(
    'whose %s this phone could not write reports the cache write',
    async (step) => {
      expect(await runDownload(CLIENT, storeThat(step))).toMatchObject([
        { cause: { reason: 'cache-write-failed' } }
      ])
    }
  )

  it('that lands whole reports no failure', async () => {
    expect(await runDownload(CLIENT, storeThat(null))).toEqual([])
  })

  it('writes no staging bytes when canceled while its staging waits in the store queue', async () => {
    const fileSystem = createFakeGenerationFileSystem()
    const store = createGenerationStore({ fileSystem })
    const hostKey = deriveHostCacheKey('host-a')
    const blockerKey = deriveHostCacheKey('host-b')
    const next = {
      manifest: MANIFEST,
      assets: new Map([['index.html', new Uint8Array(1)]]),
      totalBytes: 1,
      elapsedMs: 1
    }
    let enterBlocker = (): void => {}
    const blockerEntered = new Promise<void>((resolve) => {
      enterBlocker = resolve
    })
    let releaseBlocker = (): void => {}
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve
    })
    const list = fileSystem.list.bind(fileSystem)
    fileSystem.list = async (uri) => {
      if (uri.includes(`/${blockerKey}/`)) {
        enterBlocker()
        await blockerReleased
      }
      return list(uri)
    }
    const writes: string[] = []
    const writeBytes = fileSystem.writeBytes.bind(fileSystem)
    fileSystem.writeBytes = async (uri, bytes) => {
      writes.push(uri)
      await writeBytes(uri, bytes)
    }
    let blocker: Promise<unknown> = Promise.resolve()
    doubles.fetch = async () => {
      blocker = store.readActiveGeneration(blockerKey)
      await blockerEntered
      return next
    }
    let markQueued = (): void => {}
    const stageQueued = new Promise<void>((resolve) => {
      markQueued = resolve
    })
    const downloads = new Set<AbortController>()
    const { send } = collect()
    const wrappedStore: GenerationStore = {
      ...store,
      stageGeneration: (...args) => {
        const staged = store.stageGeneration(...args)
        markQueued()
        return staged
      }
    }
    const run = download({
      client: CLIENT,
      store: wrappedStore,
      hostKey,
      flow: 3,
      runtime: runtimeOver(wrappedStore),
      startedAt: 0,
      downloads,
      send
    })

    await stageQueued
    downloads.forEach((controller) => controller.abort())
    releaseBlocker()
    await Promise.all([run, blocker])

    expect(writes.filter((uri) => uri.includes(`/tmp/${next.manifest.buildId}/`))).toEqual([])
  })
})
