import { Buffer } from 'buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { splitBridgeReply } from '../mobile-web-shell/bridge/bridge-reply-chunking'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_REPLY_BYTES,
  utf8ByteLength
} from '../mobile-web-shell/bridge/bridge-caps'
import {
  BRIDGE_MEDIA_MAX_LIVE_HANDLES,
  BRIDGE_MEDIA_NAME_MAX_CHARS,
  BRIDGE_MEDIA_READ_MAX_BYTES,
  mediaNameResultSchema,
  mediaPickResultSchema,
  mediaReadResultSchema
} from '../mobile-web-shell/bridge/bridge-media-verbs'
import { readShellRefusalCode } from '../mobile-web-shell/bridge-host-errors'
import { MediaHandleRegistry } from '../mobile-web-shell/media-handle-registry'
import { MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS } from '../session/mobile-clipboard-image-upload-chunk'
import { createNativeMediaVerbServer, type NativeMediaFile } from './native-media'

const CACHE = 'file:///cache'

/** Every handle the read path opened, and whether it was closed. A file handle a shell leaks is
 *  invisible on a fake and a file descriptor on a phone. */
const handles: { closed: boolean }[] = []

function fakeFile(bytes: Uint8Array): NativeMediaFile {
  return {
    size: bytes.byteLength,
    open: () => {
      let cursor = 0
      const ledger = { closed: false }
      handles.push(ledger)
      return {
        get offset() {
          return cursor
        },
        set offset(next: number | null) {
          cursor = next ?? 0
        },
        readBytes: (length: number) => {
          const slice = bytes.subarray(cursor, cursor + length)
          cursor += slice.byteLength
          return slice
        },
        close: () => {
          ledger.closed = true
        }
      }
    }
  }
}

function bytesOf(length: number): Uint8Array {
  // A fixed stream exposes shifted offsets and reordered chunks without a short repeating pattern.
  let state = 0x9e3779b9
  const bytes = new Uint8Array(length)
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    bytes[index] = state >>> 24
  }
  return bytes
}

type Deps = Parameters<typeof createNativeMediaVerbServer>[0]

const LIB = `${CACHE}/lib.png`
const DOC = `${CACHE}/doc.pdf`
const PROVIDER = 'content://media/external/images/media/42'
const MIB = 1024 * 1024

const picked =
  (...assets: { uri: string; mimeType?: string | null; name?: string }[]) =>
  () =>
    Promise.resolve({ canceled: false, assets })
const cancelled = () => Promise.resolve({ canceled: true, assets: null })
const refusal = (code: string) => (error: unknown) => readShellRefusalCode(error) === code
const binaryOf = (base64: string) => [...atob(base64)].map((char) => char.codePointAt(0))
const unreadable = (size: number) => () => ({ size, open: () => fakeFile(new Uint8Array()).open() })
const numbered = (length: number, path: (index: number) => string) =>
  Array.from({ length }, (_, index) => path(index))

function harness(overrides: Partial<Deps> = {}) {
  const discarded: string[] = []
  const files = new Map<string, Uint8Array>()
  const written: { uri: string; base64: string }[] = []
  const copied: { from: string; to: string }[] = []
  const discard = (uri: string): void => {
    discarded.push(uri)
    files.delete(uri)
  }
  const registry = new MediaHandleRegistry({ now: () => 1_000, discard })
  const serve = createNativeMediaVerbServer({
    registry,
    launchLibrary: () =>
      Promise.resolve({
        canceled: false,
        assets: [{ uri: LIB, mimeType: 'image/png', width: 4, height: 3 }]
      }),
    launchFiles: picked({ uri: DOC, mimeType: 'application/pdf' }),
    readClipboardImage: () => Promise.resolve(null),
    stageBase64: (base64) => {
      const uri = `${CACHE}/staged-${written.length}.png`
      written.push({ uri, base64 })
      files.set(
        uri,
        Uint8Array.from(atob(base64), (char) => char.codePointAt(0) ?? 0)
      )
      return uri
    },
    copyIntoCache: (uri: string) => {
      const destination = `${CACHE}/copy-${copied.length}.bin`
      copied.push({ from: uri, to: destination })
      files.set(destination, files.get(uri) ?? new Uint8Array())
      return destination
    },
    openFile: (uri) => fakeFile(files.get(uri) ?? new Uint8Array()),
    discard,
    ownsStagedUri: (uri: string) => uri.startsWith('file:'),
    ...overrides
  })
  const pick = (source: string, multiple = false, extra: { includeNames?: boolean } = {}) =>
    serve('native.media.pick', { source, multiple, ...extra })
  const items = async (source: string, extra: { includeNames?: boolean } = {}) =>
    mediaPickResultSchema.parse(await pick(source, false, extra)).items
  const handleOf = async (source: string) => (await items(source))[0]?.handle ?? ''
  const read = (handle: string | undefined, offset: number, length: number) =>
    serve('native.media.read', { handle, offset, length })
  const seed = (uris: readonly string[], byteLength: number) => {
    for (const uri of uris) {
      files.set(uri, bytesOf(byteLength))
    }
  }
  const storedBytes = () => [...files.values()].reduce((total, file) => total + file.byteLength, 0)
  const api = { serve, pick, items, handleOf, read, seed, storedBytes }
  return { ...api, registry, discarded, files, written, copied }
}

beforeEach(() => {
  handles.length = 0
  vi.restoreAllMocks()
})

const silenceWarnings = () => vi.spyOn(console, 'warn').mockImplementation(() => {})

describe('picking', () => {
  it('leaves a late provider original untouched and skips its whole-file copy', async () => {
    const probe = harness({
      launchLibrary: async () => {
        probe.registry.releaseAll()
        return { canceled: false, assets: [{ uri: PROVIDER, mimeType: 'image/jpeg' }] }
      }
    })
    probe.seed([PROVIDER], MIB)
    await expect(probe.pick('library')).resolves.toEqual({ items: [] })
    expect(probe.copied).toEqual([])
    expect(probe.discarded).toEqual([])
    expect(probe.registry.liveCount()).toBe(0)
    expect(probe.files.get(PROVIDER)?.byteLength).toBe(MIB)
  })

  it('does not stage clipboard bytes that arrive after session cleanup', async () => {
    const probe = harness({
      readClipboardImage: async () => {
        probe.registry.releaseAll()
        return { data: 'data:image/png;base64,AQID' }
      }
    })
    await expect(probe.pick('clipboard')).resolves.toEqual({ items: [] })
    expect(probe.written).toEqual([])
    expect(probe.discarded).toEqual([])
    expect(probe.registry.liveCount()).toBe(0)
  })

  it('discards every copy if cleanup runs between staging and minting', async () => {
    const uris = ['content://media/1', 'content://media/2']
    const probe = harness({
      launchLibrary: picked(...uris.map((uri) => ({ uri, mimeType: 'image/jpeg' })))
    })
    probe.seed(uris, 4096)
    const pending = probe.pick('library', true)
    await Promise.resolve()
    expect(probe.copied).toHaveLength(2)
    expect(probe.registry.liveCount()).toBe(0)
    probe.registry.releaseAll()
    const [live] = probe.registry.mint([
      { uri: `${CACHE}/successor.png`, byteLength: 64, mime: 'image/png' }
    ])
    await expect(pending).resolves.toEqual({ items: [] })
    expect(probe.discarded).toEqual(probe.copied.map(({ to }) => to))
    expect(probe.registry.liveCount()).toBe(1)
    expect(probe.registry.read(live?.handle ?? '', 0, 64)).toMatchObject({
      uri: `${CACHE}/successor.png`,
      end: 64,
      eof: true
    })
  })

  it('answers a handle per asset for a library pick', async () => {
    const probe = harness()
    probe.seed([LIB], 64)
    const items = await probe.items('library')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ mime: 'image/png', byteLength: 64, width: 4, height: 3 })
    expect(probe.registry.liveCount()).toBe(1)
  })

  it.each(['library', 'files'])(
    'answers no items when the user cancels a %s pick, which is not a refusal',
    async (source) => {
      const probe = harness({ launchLibrary: cancelled, launchFiles: cancelled })
      await expect(probe.pick(source, true)).resolves.toEqual({ items: [] })
    }
  )

  it('takes a file from the document picker with no pixel dimensions', async () => {
    const probe = harness()
    probe.seed([DOC], 10)
    const [item] = await probe.items('files')
    expect(item).toMatchObject({ mime: 'application/pdf', byteLength: 10 })
    expect(item).not.toHaveProperty('width')
  })

  it('stages what the pasteboard holds, so an image crosses as a handle and not a value', async () => {
    const probe = harness({
      readClipboardImage: () =>
        Promise.resolve({ data: btoa('pasted-bytes'), size: { width: 2, height: 2 } })
    })
    const [item] = await probe.items('clipboard')
    expect(probe.written).toHaveLength(1)
    expect(item).toMatchObject({ mime: 'image/png', byteLength: 12, width: 2, height: 2 })
  })

  it('strips the data-url prefix the pasteboard puts in front of its base64', async () => {
    // Staged unstripped, every byte is shifted and the page decodes a corrupt image silently.
    const probe = harness({
      readClipboardImage: () =>
        Promise.resolve({ data: `data:image/png;base64,${btoa('pasted-bytes')}` })
    })
    await probe.pick('clipboard')
    expect(probe.written).toEqual([{ uri: `${CACHE}/staged-0.png`, base64: btoa('pasted-bytes') }])
  })

  it('names a picker that reported no type, rather than answering an empty mime', async () => {
    const probe = harness({ launchFiles: picked({ uri: DOC }) })
    probe.seed([DOC], 3)
    const [item] = await probe.items('files')
    expect(item).toMatchObject({ mime: 'application/octet-stream', byteLength: 3 })
  })

  // The flag is the contract; a picker that sent a half-selected list with it must not be staged.
  it.each(['library', 'files'])(
    'reads the cancel of a %s pick off the flag, not off an absent asset list',
    async (source) => {
      const probe = harness({
        launchLibrary: () => Promise.resolve({ canceled: true, assets: [{ uri: LIB }] }),
        launchFiles: () => Promise.resolve({ canceled: true, assets: [{ uri: DOC }] })
      })
      probe.seed([LIB, DOC], 2)
      await expect(probe.pick(source, true)).resolves.toEqual({ items: [] })
      expect(probe.registry.liveCount()).toBe(0)
    }
  )

  it('answers no items for an empty pasteboard', async () => {
    await expect(harness().pick('clipboard')).resolves.toEqual({ items: [] })
  })

  it('offers the picker only the room the registry has left', async () => {
    const launch = vi.fn((_options: { multiple: boolean; limit: number }) => cancelled())
    const probe = harness({ launchLibrary: launch })
    const limits = () => launch.mock.calls.map(([options]) => options.limit)
    await probe.pick('library', true)
    expect(limits()).toEqual([BRIDGE_MEDIA_MAX_LIVE_HANDLES])

    const held = { uri: `${CACHE}/held.png`, mime: 'image/png', byteLength: 4 }
    probe.seed([held.uri], 4)
    probe.registry.mint([held])
    probe.registry.mint([held])
    await probe.pick('library', true)
    expect(limits()).toEqual([BRIDGE_MEDIA_MAX_LIVE_HANDLES, BRIDGE_MEDIA_MAX_LIVE_HANDLES - 2])
  })

  it('refuses a pick up front when nothing is left, before the OS copies a byte', async () => {
    silenceWarnings()
    const launch = vi.fn(cancelled)
    const probe = harness({ launchLibrary: launch })
    const held = { uri: `${CACHE}/held.png`, mime: 'image/png', byteLength: 4 }
    probe.seed([held.uri], 4)
    for (let index = 0; index < BRIDGE_MEDIA_MAX_LIVE_HANDLES; index += 1) {
      probe.registry.mint([held])
    }
    for (const source of ['library', 'files', 'clipboard']) {
      await expect(probe.pick(source, true)).rejects.toSatisfy(refusal('native_media_handle_cap'))
    }
    expect(launch).not.toHaveBeenCalled()
  })

  it('weighs a provider item before copying it, so an oversized one is never held in memory', async () => {
    const probe = harness({
      openFile: unreadable(64 * MIB),
      launchLibrary: picked({ uri: PROVIDER, mimeType: 'image/jpeg' })
    })
    await expect(probe.pick('library')).rejects.toSatisfy(refusal('native_media_too_large'))
    expect(probe.copied).toEqual([])
    expect(probe.discarded).toEqual([])
  })

  it('refuses a provider item it cannot weigh, rather than reading an unknown number of bytes', async () => {
    // Android providers that report no size answer 0, and the only read they allow is unbounded.
    silenceWarnings()
    const probe = harness({
      openFile: unreadable(0),
      launchLibrary: picked({ uri: PROVIDER, mimeType: 'image/jpeg' })
    })
    await expect(probe.pick('library')).rejects.toThrow(/could not be weighed/)
    expect(probe.copied).toEqual([])
    expect(probe.discarded).toEqual([])
  })

  it.each([0, 2])(
    'deletes an over-cap Files result while preserving %i prior handles',
    async (held) => {
      const liveUris = numbered(held, (index) => `${CACHE}/held-${index}.png`)
      const returnedUris = numbered(
        BRIDGE_MEDIA_MAX_LIVE_HANDLES - held + 1,
        (index) => `${CACHE}/doc-${index}.pdf`
      )
      const probe = harness({
        launchFiles: picked(...returnedUris.map((uri) => ({ uri, mimeType: 'application/pdf' })))
      })
      probe.seed(liveUris, 4096)
      probe.registry.mint(liveUris.map((uri) => ({ uri, mime: 'image/png', byteLength: 4096 })))
      probe.seed(returnedUris, MIB)
      expect(probe.storedBytes()).toBe(returnedUris.length * MIB + held * 4096)
      await expect(probe.pick('files', true)).rejects.toSatisfy(refusal('native_media_handle_cap'))
      expect(probe.registry.liveCount()).toBe(held)
      expect(probe.discarded).toEqual(returnedUris)
      expect([...probe.files.keys()]).toEqual(liveUris)
      expect(probe.storedBytes()).toBe(held * 4096)
      expect(probe.copied).toEqual([])
      expect(probe.written).toEqual([])
      probe.registry.releaseAll()
      expect(probe.files.size).toBe(0)
    }
  )

  it('leaves provider originals intact when refusing an over-cap mixed result', async () => {
    const ownedUris = numbered(
      BRIDGE_MEDIA_MAX_LIVE_HANDLES,
      (index) => `${CACHE}/picked-${index}.png`
    )
    const all = [PROVIDER, ...ownedUris]
    const probe = harness({
      launchFiles: picked(...all.map((uri) => ({ uri, mimeType: 'image/png' })))
    })
    probe.seed(all, MIB)
    await expect(probe.pick('files', true)).rejects.toSatisfy(refusal('native_media_handle_cap'))
    expect(probe.discarded).toEqual(ownedUris)
    expect([...probe.files.keys()]).toEqual([PROVIDER])
    expect(probe.files.get(PROVIDER)?.byteLength).toBe(MIB)
    expect(probe.registry.liveCount()).toBe(0)
    expect(probe.copied).toEqual([])
  })

  it('continues sweeping refused copies when one file cannot be deleted', async () => {
    silenceWarnings()
    const returnedUris = numbered(
      BRIDGE_MEDIA_MAX_LIVE_HANDLES + 1,
      (index) => `${CACHE}/doc-${index}.pdf`
    )
    const probe = harness({
      launchFiles: picked(...returnedUris.map((uri) => ({ uri, mimeType: 'application/pdf' }))),
      discard: (uri) => {
        probe.discarded.push(uri)
        if (uri === returnedUris[0]) {
          throw new Error('cache file is busy')
        }
        probe.files.delete(uri)
      }
    })
    probe.seed(returnedUris, MIB)
    await expect(probe.pick('files', true)).rejects.toSatisfy(refusal('native_media_handle_cap'))
    expect(probe.discarded).toEqual(returnedUris)
    expect([...probe.files.keys()]).toEqual([returnedUris[0]])
    expect(probe.registry.liveCount()).toBe(0)
  })

  it('refuses an item bigger than the staging ceiling, and deletes what it picked', async () => {
    const probe = harness({ openFile: unreadable(64 * MIB) })
    await expect(probe.pick('library')).rejects.toSatisfy(refusal('native_media_too_large'))
    expect(probe.discarded).toEqual([LIB])
  })
})

describe('reading chunks', () => {
  async function staged(byteLength: number) {
    const probe = harness()
    probe.seed([LIB], byteLength)
    return { probe, handle: await probe.handleOf('library') }
  }

  it('reads a million-byte item in order to eof, and the bytes come back whole', async () => {
    const total = 1_000_000
    const { probe, handle } = await staged(total)
    const collected = new Uint8Array(total)
    let offset = 0
    let reads = 0
    for (;;) {
      const chunk = mediaReadResultSchema.parse(
        await probe.read(handle, offset, BRIDGE_MEDIA_READ_MAX_BYTES)
      )
      reads += 1
      const bytes = atob(chunk.base64)
      collected.set(Buffer.from(bytes, 'latin1'), offset)
      offset += bytes.length
      expect(chunk.eof).toBe(offset === total)
      if (chunk.eof) {
        break
      }
    }
    expect(reads).toBe(Math.ceil(total / BRIDGE_MEDIA_READ_MAX_BYTES))
    expect(offset).toBe(total)
    expect(Buffer.compare(collected, bytesOf(total))).toBe(0)
  })

  it('answers exactly the bytes a short read asked for, at the offset it asked for', async () => {
    const { probe, handle } = await staged(1000)
    const chunk = mediaReadResultSchema.parse(await probe.read(handle, 400, 16))
    expect(atob(chunk.base64).length).toBe(16)
    expect(chunk.eof).toBe(false)
    expect(binaryOf(chunk.base64)).toEqual([...bytesOf(1000).subarray(400, 416)])
  })

  it('closes the file handle it opened, on the way out and on the way through a throw', async () => {
    const { probe, handle } = await staged(64)
    await probe.read(handle, 0, 16)
    expect(handles).toHaveLength(1)
    expect(handles[0]?.closed).toBe(true)

    const failing = harness({
      openFile: () => ({
        size: 64,
        open: () => {
          const ledger = { closed: false }
          handles.push(ledger)
          return {
            offset: 0,
            readBytes: (): Uint8Array => {
              throw new Error('the device stopped reading')
            },
            close: () => {
              ledger.closed = true
            }
          }
        }
      })
    })
    failing.seed([LIB], 64)
    await expect(failing.read(await failing.handleOf('library'), 0, 16)).rejects.toThrow(
      /stopped reading/
    )
    expect(handles.at(-1)?.closed).toBe(true)
  })

  it('refuses a read for a handle the page released', async () => {
    const { probe, handle } = await staged(64)
    await expect(probe.serve('native.media.release', { handle })).resolves.toEqual({
      released: true
    })
    await expect(probe.read(handle, 0, 16)).rejects.toSatisfy(
      refusal('native_media_handle_unknown')
    )
  })

  it('refuses a read that starts past the end', async () => {
    const { probe, handle } = await staged(64)
    await expect(probe.read(handle, 64, 16)).rejects.toSatisfy(refusal('native_media_range'))
  })
})

describe('naming', () => {
  const namedDocument = (name: string, byteLength: number) => {
    const probe = harness({
      launchFiles: picked({ uri: DOC, mimeType: 'application/pdf', name })
    })
    probe.seed([DOC], byteLength)
    return probe
  }
  const nameOf = (probe: ReturnType<typeof harness>, handle: string) =>
    probe.serve('native.media.name', { handle })

  it("answers the document picker's name for a file, never on the picked item itself", async () => {
    const probe = namedDocument('auth-spec.pdf', 10)
    const [item] = await probe.items('files')
    expect(item).not.toHaveProperty('name')
    await expect(nameOf(probe, item?.handle ?? '')).resolves.toEqual({ name: 'auth-spec.pdf' })
  })

  it('opts into a filename for a handle minted by this pick', async () => {
    const probe = namedDocument('notes.pdf', 4)
    const [item] = await probe.items('files', { includeNames: true })
    expect(item?.name).toBe('notes.pdf')
    await expect(probe.read(item?.handle, 0, 4)).resolves.toEqual({
      base64: Buffer.from(bytesOf(4)).toString('base64'),
      eof: true
    })
  })

  it('answers null where the picker reported no name', async () => {
    const probe = harness()
    probe.seed([LIB], 4)
    await expect(nameOf(probe, await probe.handleOf('library'))).resolves.toEqual({ name: null })
  })

  it('keeps the extension of a name too long for the verb', async () => {
    const probe = namedDocument(`${'a'.repeat(400)}.pdf`, 4)
    const handle = await probe.handleOf('files')
    const { name } = mediaNameResultSchema.parse(await nameOf(probe, handle))
    expect(name).toHaveLength(BRIDGE_MEDIA_NAME_MAX_CHARS)
    expect(name?.endsWith('.pdf')).toBe(true)
  })

  it('refuses a handle the page already released', async () => {
    const probe = harness()
    probe.seed([LIB], 4)
    const handle = await probe.handleOf('library')
    await probe.serve('native.media.release', { handle })
    await expect(nameOf(probe, handle)).rejects.toSatisfy(refusal('native_media_handle_unknown'))
  })
})

describe('releasing', () => {
  it('deletes the staged file and answers false the second time', async () => {
    const probe = harness()
    probe.seed([LIB], 8)
    const handle = await probe.handleOf('library')
    const release = () => probe.serve('native.media.release', { handle })
    await expect(release()).resolves.toEqual({ released: true })
    expect(probe.discarded).toEqual([LIB])
    await expect(release()).resolves.toEqual({ released: false })
  })
})
describe('what the largest reply weighs', () => {
  it('carries a full chunk in one frame, under the frame cap and far under the reply ceiling', () => {
    const payload = {
      id: 'a'.repeat(22),
      ok: true as const,
      result: {
        base64: 'a'.repeat(MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS),
        eof: false
      }
    }
    const split = splitBridgeReply('a'.repeat(22), payload)
    expect(split.ok).toBe(true)
    // One frame, not a chunked reply: base64 carries no character JSON has to escape, so the
    // string costs exactly its length and the envelope is the only thing on top of it.
    expect(split.ok === true && split.frames).toHaveLength(1)
    const bytes = utf8ByteLength(JSON.stringify(split.ok === true ? split.frames[0] : null))
    expect(bytes).toBeLessThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(bytes).toBeLessThan(BRIDGE_MAX_REPLY_BYTES)
    // The measured number, so a cap or an envelope field that moves shows up here as a diff.
    expect(bytes).toBe(524_427)
  })
})

describe('a provider uri the Android picker can answer', () => {
  it('copies it into the cache and mints the handle over the copy, bytes intact', async () => {
    // The resolver cannot type every asset, and then answers the provider's own uri, uncopied.
    const probe = harness({ launchLibrary: picked({ uri: PROVIDER, mimeType: null }) })
    probe.seed([PROVIDER], 300)
    const [item] = await probe.items('library')
    expect(item).toMatchObject({ mime: 'application/octet-stream', byteLength: 300 })
    expect(probe.copied).toEqual([{ from: PROVIDER, to: `${CACHE}/copy-0.bin` }])

    const chunk = mediaReadResultSchema.parse(await probe.read(item?.handle, 0, 300))
    expect(binaryOf(chunk.base64)).toEqual([...bytesOf(300)])

    // The copy is what release deletes. The provider's uri was never ours to unlink.
    await probe.serve('native.media.release', { handle: item?.handle ?? '' })
    expect(probe.discarded).toEqual([`${CACHE}/copy-0.bin`])
  })

  it('refuses a uri the copy could not adopt either, rather than minting over it', async () => {
    silenceWarnings()
    const probe = harness({
      copyIntoCache: (uri: string) => uri,
      launchLibrary: picked({ uri: PROVIDER, mimeType: 'image/jpeg' })
    })
    // Weighable, so the ownership guard is what fires rather than the weigh above it.
    probe.seed([PROVIDER], 64)
    await expect(probe.pick('library')).rejects.toThrow(/this shell does not own/)
    expect(probe.registry.liveCount()).toBe(0)
    expect(probe.discarded).toEqual([])
  })

  it('takes the cache copy both pickers are configured to produce', async () => {
    const probe = harness()
    probe.seed([LIB], 4)
    await expect(probe.pick('library')).resolves.toMatchObject({ items: [{ byteLength: 4 }] })
  })
})
