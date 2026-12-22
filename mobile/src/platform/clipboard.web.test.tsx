import { describe, expect, it, vi } from 'vitest'
import { mountInShell, settle } from './shell-page.web.test-fixture'
vi.mock('../transport/host-client-hooks', async () =>
  (await import('./shell-page.web.test-fixture')).disconnectedHostClientHooks()
)
import {
  createFakeBridgePortPair,
  type BridgePortPair
} from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { createMediaTestShell, encodeTestBase64, stagedTestBytes } from './media-picker-test-shell'
import { useClipboardReader, useClipboardWriter } from './clipboard.web'

const mount = (pair: BridgePortPair) => mountInShell(pair, useClipboardWriter)
const mountReader = (pair: BridgePortPair) => mountInShell(pair, useClipboardReader)

const NEITHER_GRANT = ['navigate', 'storage']
const MEDIA_GRANTS = ['native.media.pick', 'native.media.read', 'native.media.release']

/** A page whose shell stages the given pasteboard items. */
async function pasteboard(staged: Parameters<typeof createMediaTestShell>[0]['staged']) {
  const shell = createMediaTestShell({ staged })
  const pair = createFakeBridgePortPair({ serveNativeVerb: shell.serveNativeVerb })
  return { shell, pair, reader: await mountReader(pair) }
}

/** The error a call rejected with, having asserted how many frames it put on the wire. */
async function refusedWithoutAFrame(pair: BridgePortPair, call: () => Promise<unknown>) {
  const before = pair.toShell.length
  const error = await settle(pair, call()).catch((thrown: unknown) => thrown)
  expect(pair.toShell).toHaveLength(before)
  return String(error)
}

describe('writing the clipboard from inside the shell', () => {
  it('asks the shell and resolves when the pasteboard took it', async () => {
    const pair = createFakeBridgePortPair()
    const writer = await mount(pair)
    await expect(settle(pair, writer.writeText('copied from the page'))).resolves.toBeUndefined()
    // The whole point of the verb: it never reached the desktop.
    expect(pair.rpc.requests).toEqual([])
  })

  it('rejects when the shell says the pasteboard refused it', async () => {
    const pair = createFakeBridgePortPair({
      serveNativeVerb: () => Promise.resolve({ written: false })
    })
    const writer = await mount(pair)
    await expect(settle(pair, writer.writeText('copied from the page'))).rejects.toThrow(
      /did not accept/
    )
  })

  it('rejects on a route that was not granted the verb, without sending a frame', async () => {
    const pair = createFakeBridgePortPair({ routeGrants: NEITHER_GRANT })
    const writer = await mount(pair)
    expect(
      await refusedWithoutAFrame(pair, () => writer.writeText('copied from the page'))
    ).toMatch(/did not grant/)
  })
})

describe('reading the clipboard from inside the shell', () => {
  it('asks the shell for the text and never the desktop', async () => {
    const pair = createFakeBridgePortPair()
    const reader = await mountReader(pair)
    await expect(settle(pair, reader.readText())).resolves.toBe('pasteboard')
    expect(pair.rpc.requests).toEqual([])
  })

  it('rejects the read on a route that was not granted it, without sending a frame', async () => {
    const pair = createFakeBridgePortPair({ routeGrants: NEITHER_GRANT })
    const reader = await mountReader(pair)
    expect(await refusedWithoutAFrame(pair, () => reader.readText())).toMatch(/did not grant/)
  })

  // The image exceeds a reply frame, so it crosses as a staged media handle read in chunks.
  it('stages the pasteboard image, reads its bytes and gives the handle back', async () => {
    const { shell, pair, reader } = await pasteboard({
      clipboard: [{ bytes: stagedTestBytes(40), width: 120, height: 90 }]
    })

    await expect(settle(pair, reader.readImage())).resolves.toEqual({
      data: encodeTestBase64(stagedTestBytes(40)),
      size: { width: 120, height: 90 }
    })
    expect(shell.released).toEqual(['media-1'])
    expect(pair.rpc.requests).toEqual([])
  })

  it('answers null for an empty pasteboard, which is the branch the paste already had', async () => {
    const { shell, pair, reader } = await pasteboard({})

    await expect(settle(pair, reader.readImage())).resolves.toBeNull()
    expect(shell.calls).toEqual(['pick clipboard single'])
  })

  it('releases every item a clipboard pick answered, not only the one it read', async () => {
    const { shell, pair, reader } = await pasteboard({
      clipboard: [
        { bytes: stagedTestBytes(12), width: 4, height: 3 },
        { bytes: stagedTestBytes(20) }
      ]
    })

    await expect(settle(pair, reader.readImage())).resolves.toEqual({
      data: encodeTestBase64(stagedTestBytes(12)),
      size: { width: 4, height: 3 }
    })
    expect(shell.released).toEqual(['media-1', 'media-2'])
    expect(shell.calls.filter((call) => call.startsWith('read media-2'))).toEqual([])
  })

  it('rejects the image read on a route that was not granted the pick', async () => {
    const pair = createFakeBridgePortPair({ routeGrants: NEITHER_GRANT })
    const reader = await mountReader(pair)
    // A refused pick and an empty clipboard lead a caller to different screens.
    expect(await refusedWithoutAFrame(pair, () => reader.readImage())).toMatch(
      /did not grant native\.media\.pick/
    )
  })

  // Reading to find out what is there would raise iOS's paste prompt, so grants answer instead.
  it('reports both as possible when the read and media verbs are granted', async () => {
    const pair = createFakeBridgePortPair()
    const reader = await mountReader(pair)
    const before = pair.toShell.length
    await expect(reader.contents()).resolves.toEqual({ text: true, image: true })
    await pair.flush()
    expect(pair.toShell).toHaveLength(before)
  })

  it.each([
    ['nothing at all on a route both were withheld from', [], false, false],
    ['an image on a route granted the media verbs but not the read', MEDIA_GRANTS, false, true],
    // All three media grants or none: a handle that cannot be released fills the cap.
    [
      'no image on a route that can pick and read but not release',
      MEDIA_GRANTS.slice(0, 2),
      false,
      false
    ]
  ])('reports %s', async (_name, grants, text, image) => {
    const pair = createFakeBridgePortPair({ routeGrants: [...NEITHER_GRANT, ...grants] })
    const reader = await mountReader(pair)
    await expect(reader.contents()).resolves.toEqual({ text, image })
  })

  it('reports text as possible on a route granted the read but not the write', async () => {
    const pair = createFakeBridgePortPair({
      routeGrants: [...NEITHER_GRANT, 'native.clipboard.read']
    })
    const reader = await mountReader(pair)
    await expect(reader.contents()).resolves.toEqual({ text: true, image: false })
    // The write still refuses, so the grants really are asymmetric.
    const writer = await mount(pair)
    await expect(settle(pair, writer.writeText('x'))).rejects.toThrow(/did not grant/)
  })
})
