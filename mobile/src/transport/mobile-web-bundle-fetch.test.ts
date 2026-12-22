import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { fetchMobileWebBundle } from './mobile-web-bundle-fetch'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'
import {
  bundleWindow,
  bytesOf,
  encodeBase64,
  publishedBundle,
  refusalOf,
  sha256Hex
} from './mobile-web-bundle-host.test-fixture'
import { readMobileWebBundleErrorCode } from './mobile-web-bundle-operations'

vi.mock('expo-crypto', async () =>
  (await import('./mobile-web-bundle-host.test-fixture')).expoCryptoDigestStub()
)

type HostCall = { method: string; params: unknown }

type HostOptions = {
  chunkBytes?: number
  /** Replaces the reply the host would have sent for this request. */
  intercept?: (call: HostCall) => unknown
  onInFlight?: (inFlight: number) => void
}

function paramField(params: unknown, key: string): unknown {
  const boxed: Record<string, unknown> = Object(params)
  return boxed[key]
}

/** A host that serves a fixed asset table by the same rules the real one does. */
function bundleHost(files: Record<string, string>, options: HostOptions = {}) {
  const chunkBytes = options.chunkBytes ?? 4
  const bytes = Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, bytesOf(text)])
  )
  const manifest = publishedBundle(bytes)
  const calls: HostCall[] = []
  let inFlight = 0

  const answer = (method: string, params: unknown): unknown => {
    if (method === 'mobileWeb.bundle.manifest') {
      return { manifest, chunkBytes }
    }
    const { header, slice } = bundleWindow(manifest.buildId, bytes, params, chunkBytes)
    return { ...header, dataBase64: encodeBase64(slice) }
  }

  const client = rpcTestClient(async (method, params) => {
    const call: HostCall = { method, params: params ?? {} }
    calls.push(call)
    inFlight += 1
    options.onInFlight?.(inFlight)
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const replaced = options.intercept?.(call)
      const result = replaced === undefined ? answer(method, call.params) : replaced
      return result instanceof Error ? rpcFail(result.message, 'invalid_argument') : rpcOk(result)
    } finally {
      inFlight -= 1
    }
  })
  return { client, calls, manifest }
}

function chunkCalls(calls: readonly HostCall[]): HostCall[] {
  return calls.filter((call) => call.method === 'mobileWeb.bundle.chunk')
}

/** Long enough for an unstopped worker pool to page three 40-byte assets one byte at a time. */
async function drainPendingHostWork(): Promise<void> {
  for (let tick = 0; tick < 300; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function rejectionOf(failed: Promise<unknown>): Promise<unknown> {
  return failed.catch((thrown: unknown) => thrown)
}

type BadReply = {
  name: string
  content: string
  chunkBytes?: number
  /** Only the chunk asked at this offset is replaced; every chunk when absent. */
  at?: number
  /** Members that differ from a reply holding the whole asset at offset zero. */
  reply: (requestedOffset: number) => Record<string, unknown>
  message: string | RegExp
  refusal: string
}

const BAD_REPLIES: BadReply[] = [
  {
    name: 'fails when a reassembled asset does not hash to the manifest entry',
    content: 'abcdef',
    chunkBytes: 3,
    at: 3,
    reply: () => ({ offset: 3, dataBase64: encodeBase64(bytesOf('XYZ')) }),
    message: /index\.html hashed [0-9a-f]{64}, not/,
    refusal: 'asset-checksum-mismatch'
  },
  {
    name: 'fails when the host serves a later chunk from a different build',
    content: 'abcdef',
    chunkBytes: 3,
    at: 3,
    reply: () => ({
      buildId: 'c'.repeat(64),
      offset: 3,
      dataBase64: encodeBase64(bytesOf('def'))
    }),
    message: 'bundle build changed mid-fetch',
    refusal: 'build-changed-mid-fetch'
  },
  {
    name: 'refuses a chunk that answers a different path or offset',
    content: 'abc',
    reply: () => ({ path: 'other.html' }),
    message: 'bundle window answered other.html at 0, not index.html at 0',
    refusal: 'chunk-misrouted'
  },
  {
    // A host that re-serves chunk zero must not have its bytes written at the offset asked for.
    name: 'refuses a chunk that answers the right path at the wrong offset',
    content: 'abcdef',
    chunkBytes: 3,
    at: 3,
    reply: () => ({ dataBase64: encodeBase64(bytesOf('abc')), eof: false }),
    message: 'bundle window answered index.html at 0, not index.html at 3',
    refusal: 'chunk-misrouted'
  },
  {
    name: 'refuses a chunk larger than the size the host advertised',
    content: 'abcdef',
    chunkBytes: 3,
    reply: () => ({}),
    message: 'bundle window for index.html at 0 is 6 bytes, over the 3-byte window',
    refusal: 'chunk-oversize'
  },
  {
    name: 'refuses a chunk whose asset no longer matches the manifest entry',
    content: 'abc',
    reply: () => ({ assetByteLength: 4 }),
    message: 'bundle asset index.html no longer matches the manifest entry',
    refusal: 'asset-entry-changed'
  },
  {
    name: 'refuses an asset that ends short of the length the manifest declares',
    content: 'abcdef',
    chunkBytes: 3,
    reply: () => ({ dataBase64: encodeBase64(bytesOf('abc')) }),
    message: 'bundle asset index.html ended at 3 of 6 declared bytes',
    refusal: 'asset-short'
  },
  {
    name: 'refuses a zero-byte chunk that does not end the asset',
    content: 'abcdef',
    chunkBytes: 3,
    reply: () => ({ dataBase64: '', eof: false }),
    message: 'bundle asset index.html made no progress at 0',
    refusal: 'asset-no-progress'
  },
  {
    // Never says eof, so the third reply writes past the six bytes the manifest declares.
    name: 'refuses an asset the host over-pages with real bytes',
    content: 'abcdef',
    chunkBytes: 3,
    reply: (offset) => ({ offset, dataBase64: encodeBase64(bytesOf('abc')), eof: false }),
    message: 'bundle asset index.html is longer than the manifest declares',
    refusal: 'asset-overlong'
  }
]

describe('fetchMobileWebBundle', () => {
  it('pages every asset to eof and returns the verified bytes', async () => {
    const host = bundleHost({ 'index.html': '<h1>quirky</h1>', 'assets/app.js': 'x=1' })
    const progress: number[] = []

    const fetched = await fetchMobileWebBundle({
      client: host.client,
      onProgress: (update) => progress.push(update.receivedBytes)
    })

    expect([...fetched.assets.keys()].sort()).toEqual(['assets/app.js', 'index.html'])
    expect(new TextDecoder().decode(fetched.assets.get('index.html'))).toBe('<h1>quirky</h1>')
    expect(new TextDecoder().decode(fetched.assets.get('assets/app.js'))).toBe('x=1')
    expect(fetched.totalBytes).toBe(18)
    expect(fetched.manifest.buildId).toBe(host.manifest.buildId)
    expect(fetched.elapsedMs).toBeGreaterThanOrEqual(0)
    // One report per accepted chunk: four for index.html, one for app.js.
    expect(progress).toHaveLength(5)
    expect(progress.at(-1)).toBe(18)
    // 15 bytes at 4 per chunk is four requests, 3 bytes is one, plus the manifest.
    expect(chunkCalls(host.calls)).toHaveLength(5)
    expect(host.calls[0]!.method).toBe('mobileWeb.bundle.manifest')
    expect(host.calls[0]!.params).toEqual({})
  })

  it('asks for each chunk at the next step of the advertised chunk size', async () => {
    const host = bundleHost({ 'index.html': 'abcdefghij' }, { chunkBytes: 3 })

    await fetchMobileWebBundle({ client: host.client })

    expect(chunkCalls(host.calls).map((call) => call.params)).toEqual([
      { buildId: host.manifest.buildId, path: 'index.html', offset: 0 },
      { buildId: host.manifest.buildId, path: 'index.html', offset: 3 },
      { buildId: host.manifest.buildId, path: 'index.html', offset: 6 },
      { buildId: host.manifest.buildId, path: 'index.html', offset: 9 }
    ])
  })

  it.each(BAD_REPLIES)('$name', async (row) => {
    const host = bundleHost(
      { 'index.html': row.content },
      {
        chunkBytes: row.chunkBytes,
        intercept: (call) => {
          const offset = Number(paramField(call.params, 'offset'))
          if (call.method !== 'mobileWeb.bundle.chunk' || offset !== (row.at ?? offset)) {
            return undefined
          }
          return {
            buildId: host.manifest.buildId,
            path: 'index.html',
            offset: 0,
            assetByteLength: row.content.length,
            sha256: sha256Hex(bytesOf(row.content)),
            dataBase64: encodeBase64(bytesOf(row.content)),
            eof: true,
            ...row.reply(offset)
          }
        }
      }
    )

    const failed = fetchMobileWebBundle({ client: host.client })
    await expect(failed).rejects.toThrow(row.message)
    expect(await refusalOf(failed)).toBe(row.refusal)
  })

  it('reads a zero-byte asset in one chunk and returns it empty', async () => {
    // A real bundle carries these. Its one planned slot is zero bytes long, so the host's eof is
    // what makes the empty reply whole rather than a refusal for no progress.
    const host = bundleHost({ 'assets/empty.css': '', 'index.html': 'abc' })

    const fetched = await fetchMobileWebBundle({ client: host.client })

    expect(fetched.assets.get('assets/empty.css')).toEqual(new Uint8Array(0))
    expect(fetched.totalBytes).toBe(3)
    expect(
      chunkCalls(host.calls).filter(
        (call) => paramField(call.params, 'path') === 'assets/empty.css'
      )
    ).toHaveLength(1)
  })

  it('never puts a fifth chunk request on one connection', async () => {
    const peaks: number[] = []
    const host = bundleHost(
      Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [`assets/${index}.js`, `body-${index}`])
      ),
      { chunkBytes: 2, onInFlight: (inFlight) => peaks.push(inFlight) }
    )

    const fetched = await fetchMobileWebBundle({ client: host.client })

    expect(fetched.assets.size).toBe(9)
    expect(Math.max(...peaks)).toBe(4)
  })

  it('stops as soon as the caller aborts', async () => {
    const controller = new AbortController()
    const host = bundleHost({ 'index.html': 'abcdefgh' }, { chunkBytes: 2 })

    const started = fetchMobileWebBundle({ client: host.client, signal: controller.signal })
    controller.abort()

    await expect(started).rejects.toThrow('mobile web bundle fetch aborted')
    expect(await refusalOf(started)).toBe('fetch-stopped')
    expect(chunkCalls(host.calls)).toHaveLength(0)
  })

  it('stops the other reads mid-asset once one chunk is refused', async () => {
    const host = bundleHost(
      {
        'a.js': 'x',
        'b.js': 'b'.repeat(40),
        'c.js': 'c'.repeat(40),
        'd.js': 'd'.repeat(40)
      },
      {
        chunkBytes: 1,
        intercept: (call) =>
          call.method === 'mobileWeb.bundle.chunk' &&
          paramField(call.params, 'path') === 'b.js' &&
          paramField(call.params, 'offset') === 1
            ? new Error('mobile_web_bundle_asset_unknown')
            : undefined
      }
    )

    const error = await rejectionOf(fetchMobileWebBundle({ client: host.client }))
    const atRejection = chunkCalls(host.calls).length
    await drainPendingHostWork()

    // The refusal is what the caller sees; the internal stop never surfaces.
    expect(readMobileWebBundleErrorCode(error)).toBe('mobile_web_bundle_asset_unknown')
    // 120 chunks would page all three large assets to the end. One more round of four is the most
    // the window can add, because it checks the stop before it asks for a chunk.
    expect(chunkCalls(host.calls).length).toBeLessThanOrEqual(atRejection + 4)
    expect(chunkCalls(host.calls).length).toBeLessThan(10)
  })

  it('asks for nothing at all when the caller arrives already aborted', async () => {
    const host = bundleHost({ 'index.html': 'abc' })

    await expect(
      fetchMobileWebBundle({ client: host.client, signal: AbortSignal.abort() })
    ).rejects.toThrow('mobile web bundle fetch aborted')
    expect(host.calls).toHaveLength(0)
  })

  it('counts the bytes it received rather than the total the manifest claims', async () => {
    const host = bundleHost({ 'index.html': 'abcdef' }, { chunkBytes: 3 })
    // The mobile reader is loose, so it does not carry the host schema's sum refinement: a manifest
    // whose total disagrees with its assets must not decide what the fetch reports.
    host.manifest.totalBytes = 999

    const fetched = await fetchMobileWebBundle({ client: host.client })

    expect(fetched.totalBytes).toBe(6)
  })

  it('reads a schema refusal whose message is prose as a generic failure', async () => {
    // The dispatcher refuses params that fail the host schema before the bundle handler runs, so the
    // message is zod prose rather than one of the six codes.
    const host = bundleHost(
      { 'index.html': 'abc' },
      {
        intercept: (call) =>
          call.method === 'mobileWeb.bundle.chunk'
            ? new Error('Invalid input: expected string, received number')
            : undefined
      }
    )

    const error = await rejectionOf(fetchMobileWebBundle({ client: host.client }))

    expect(readMobileWebBundleErrorCode(error)).toBeNull()
    expect(error).toBeInstanceOf(Error)
    expect(String(error)).toContain('Invalid input: expected string, received number')
  })

  it('surfaces the host code when the bundle is not there to serve', async () => {
    const host = bundleHost(
      { 'index.html': 'abc' },
      {
        intercept: (call) =>
          call.method === 'mobileWeb.bundle.manifest'
            ? new Error('mobile_web_bundle_unavailable')
            : undefined
      }
    )

    const error = await rejectionOf(fetchMobileWebBundle({ client: host.client }))

    expect(readMobileWebBundleErrorCode(error)).toBe('mobile_web_bundle_unavailable')
    expect(error).not.toBeInstanceOf(MobileWebBundleFetchError)
  })
})
