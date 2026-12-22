import { describe, expect, it, vi } from 'vitest'
import { mountInShell, settle } from './shell-page.web.test-fixture'
vi.mock('../transport/host-client-hooks', async () =>
  (await import('./shell-page.web.test-fixture')).disconnectedHostClientHooks()
)
import { BRIDGE_MEDIA_READ_MAX_BYTES } from '../mobile-web-shell/bridge/bridge-media-verbs'
import { BridgeNativeVerbRefusedError } from '../mobile-web-shell/bridge-host-errors'
import {
  createFakeBridgePortPair,
  type BridgePortPair
} from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import {
  createMediaTestShell,
  encodeTestBase64,
  stagedTestBytes,
  type MediaTestShell
} from './media-picker-test-shell'
import { NativeVerbError } from '../mobile-web-shell/bridge/use-native-verbs'
import { useMediaPicker } from './media-picker.web'
import { MobileFileTooLargeError } from './media-picker-contract'

/** Three chunks: two full ones and a short tail, so the `eof` boundary is not the cap boundary. */
const THREE_CHUNKS = BRIDGE_MEDIA_READ_MAX_BYTES * 2 + 17

const mount = (pair: BridgePortPair) => mountInShell(pair, useMediaPicker)

async function collect<Picked>(pair: BridgePortPair, items: AsyncIterable<Picked>) {
  const taken: Picked[] = []
  const iterator = items[Symbol.asyncIterator]()
  for (;;) {
    const next = await settle(pair, iterator.next())
    if (next.done === true) {
      return taken
    }
    taken.push(next.value)
  }
}

function libraryOf(items: number, byteLength = THREE_CHUNKS) {
  return {
    staged: {
      library: Array.from({ length: items }, () => ({ bytes: stagedTestBytes(byteLength) }))
    }
  }
}

function pairFor(shell: MediaTestShell, grants?: readonly string[]): BridgePortPair {
  return createFakeBridgePortPair({
    serveNativeVerb: shell.serveNativeVerb,
    ...(grants ? { routeGrants: grants } : {})
  })
}

const NAMELESS_GRANTS = ['native.media.pick', 'native.media.read', 'native.media.release']

/** A page wired to a shell that stages what the options say, and the seam mounted in it. */
async function page(
  options: Parameters<typeof createMediaTestShell>[0],
  grants?: readonly string[]
) {
  const shell = createMediaTestShell(options)
  const pair = pairFor(shell, grants)
  return { shell, pair, picker: await mount(pair) }
}

const base64Of = (byteLength: number) => encodeTestBase64(stagedTestBytes(byteLength))
const caught = (error: unknown) => error

describe('picking media from inside the shell', () => {
  it('reads every chunk of every item in order and releases each as it finishes', async () => {
    const { shell, pair, picker } = await page(libraryOf(2))

    const images = await collect(pair, picker.pickImages('library'))

    expect(images.map((image) => image.base64)).toEqual([
      base64Of(THREE_CHUNKS),
      base64Of(THREE_CHUNKS)
    ])
    expect(shell.calls).toEqual([
      'pick library multiple',
      `read media-1 0:${BRIDGE_MEDIA_READ_MAX_BYTES}`,
      `read media-1 ${BRIDGE_MEDIA_READ_MAX_BYTES}:${BRIDGE_MEDIA_READ_MAX_BYTES}`,
      `read media-1 ${BRIDGE_MEDIA_READ_MAX_BYTES * 2}:17`,
      'release media-1',
      `read media-2 0:${BRIDGE_MEDIA_READ_MAX_BYTES}`,
      `read media-2 ${BRIDGE_MEDIA_READ_MAX_BYTES}:${BRIDGE_MEDIA_READ_MAX_BYTES}`,
      `read media-2 ${BRIDGE_MEDIA_READ_MAX_BYTES * 2}:17`,
      'release media-2'
    ])
    // The whole point of the verbs: nothing reached the desktop.
    expect(pair.rpc.requests).toEqual([])
  })

  it('refuses a chunk of a handle it already released, which is what ends a read', async () => {
    const { shell, pair, picker } = await page(libraryOf(1))
    await collect(pair, picker.pickImages('library'))
    expect(shell.released).toEqual(['media-1'])

    // The same handle the seam finished with, asked for again through the page's own client: the
    // release is a fact about the shell, not bookkeeping this side chose to believe. The code is
    // what is asserted, because the host replaces a handler's own words on the way out.
    const read = pair.client.callNativeVerb('native.media.read', {
      handle: 'media-1',
      offset: 0,
      length: 16
    })
    await expect(settle(pair, read)).rejects.toHaveProperty('code', 'native_media_handle_unknown')
  })

  it('takes the first of a single pick and releases the one it never read', async () => {
    // `multiple: false` still lets a picker answer more than one item on some providers, and the
    // seam's one-image caller would otherwise strand every extra handle until the TTL.
    const { shell, pair, picker } = await page(libraryOf(2, 9))

    const image = await settle(pair, picker.pickImage('library'))

    expect(image?.base64).toBe(base64Of(9))
    expect(shell.released).toEqual(['media-1', 'media-2'])
    expect(shell.calls.filter((call) => call.startsWith('read media-2'))).toEqual([])
  })

  it('answers null for a picker the user cancelled, and nothing for an empty selection', async () => {
    const { shell, pair, picker } = await page({ staged: {} })

    expect(await settle(pair, picker.pickImage('files'))).toBeNull()
    expect(await collect(pair, picker.pickImages('files'))).toEqual([])
    expect(shell.calls).toEqual(['pick files single', 'pick files multiple'])
  })

  it('reads an empty staged item once rather than looping on a zero-length read', async () => {
    // The shell's schema refuses `length: 0`, so an empty file has to be asked for as one byte and
    // answered `eof` — the one case where the read is not derived from what is left.
    const { shell, pair, picker } = await page(libraryOf(1, 0))

    const images = await collect(pair, picker.pickImages('library'))

    expect(images).toEqual([{ base64: '' }])
    expect(shell.calls).toEqual(['pick library multiple', 'read media-1 0:1', 'release media-1'])
  })

  it('reassembles a shell that answers shorter ranges than it was asked for', async () => {
    // Ten bytes at a time, which is not a whole base64 group: each chunk's own padding would land
    // in the middle of the file if a reader joined the strings instead of the bytes. The wire
    // promises `eof` and nothing about the length, so this is a shell within its contract.
    const { shell, pair, picker } = await page({ ...libraryOf(1, 25), chunkBytes: 10 })

    const images = await collect(pair, picker.pickImages('library'))

    expect(images.map((image) => image.base64)).toEqual([base64Of(25)])
    expect(shell.calls).toEqual([
      'pick library multiple',
      'read media-1 0:25',
      'read media-1 10:15',
      'read media-1 20:5',
      'release media-1'
    ])
  })

  it.each([
    [
      'answers nothing and does not report the end',
      { chunkBytes: 0 },
      /answered no bytes for media-1 and did not report the end/
    ],
    [
      'ends a read short of the length it declared',
      { endAt: 12 },
      /answered 12 bytes for an item it declared as 25/
    ]
  ])('names a shell that %s', async (_name, fault, message) => {
    const { shell, pair, picker } = await page({ ...libraryOf(1, 25), ...fault })

    await expect(settle(pair, picker.pickImage('library'))).rejects.toThrow(message)
    expect(shell.released).toEqual(['media-1'])
  })

  // A refusal must reach the caller as a reason, not as the empty list a cancel answers.
  it.each([
    ['native_media_handle_cap', 'this page is holding every staged item it may'],
    ['native_media_too_large', 'a picked item is 20000000 bytes, over what this shell stages']
  ] as const)('rejects a pick the shell refused as %s', async (code, message) => {
    const { pair, picker } = await page({
      staged: {},
      refusePick: new BridgeNativeVerbRefusedError(code, message)
    })

    const refused = await settle(pair, picker.pickImage('library')).catch(caught)
    expect(refused).toBeInstanceOf(NativeVerbError)
    expect(refused instanceof NativeVerbError ? refused.reason : null).toBe(code)
  })

  it('rejects on a route that was not granted the verb, without sending a frame', async () => {
    const { shell, pair, picker } = await page(libraryOf(1), ['navigate', 'storage'])
    const before = pair.toShell.length

    await expect(settle(pair, picker.pickImage('library'))).rejects.toThrow(
      /did not grant native\.media\.pick/
    )
    expect(pair.toShell).toHaveLength(before)
    expect(shell.calls).toEqual([])
  })
})

describe('picking files from inside the shell', () => {
  const stagedFiles = (...files: { mime: string; name?: string; bytes?: Uint8Array }[]) => ({
    staged: { files: files.map((file) => ({ bytes: stagedTestBytes(3), ...file })) }
  })

  it.each([
    [
      "names each file with the shell's own name when the shell serves it",
      { mime: 'application/pdf', name: 'auth-spec.pdf' },
      12,
      undefined
    ],
    [
      'preserves session attachment names with the media pick, read, and release grants alone',
      { mime: 'text/markdown', name: 'meeting notes.md' },
      3,
      NAMELESS_GRANTS
    ]
  ])('%s', async (_name, file, byteLength, grants) => {
    const { shell, pair, picker } = await page(
      stagedFiles({ ...file, bytes: stagedTestBytes(byteLength) }),
      grants
    )

    expect(await collect(pair, picker.pickFiles())).toEqual([
      { ...file, byteLength, base64: base64Of(byteLength) }
    ])
    expect(shell.released).toEqual(['media-1'])
  })

  it("names a non-image files pick for the terminal upload and leaves an image's to the host", async () => {
    const { pair, picker } = await page(
      stagedFiles(
        { mime: 'image/png', name: 'diagram.png' },
        { mime: 'text/plain', name: 'notes.txt' }
      )
    )

    expect(await collect(pair, picker.pickImages('files'))).toEqual([
      { base64: base64Of(3) },
      { base64: base64Of(3), fileName: 'notes.txt' }
    ])
  })

  it('names the file from its type on a shell too old to name it', async () => {
    const { shell, pair, picker } = await page(
      {
        legacyPick: true,
        ...stagedFiles({ mime: 'application/pdf', name: 'ignored.pdf' }, { mime: 'text/markdown' })
      },
      NAMELESS_GRANTS
    )

    const files = await collect(pair, picker.pickFiles())

    expect(files.map((file) => file.name)).toEqual(['attachment-1.pdf', 'attachment-2.md'])
    expect(shell.calls.filter((call) => call.startsWith('name'))).toEqual([])
  })

  it('reads the shell refusing a file over what it stages as the size error', async () => {
    const { pair, picker } = await page({
      staged: {},
      refusePick: new BridgeNativeVerbRefusedError('native_media_too_large', 'too large')
    })

    const refused = await collect(pair, picker.pickFiles()).catch(caught)

    expect(refused).toBeInstanceOf(MobileFileTooLargeError)
  })
})
