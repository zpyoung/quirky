import { createElement, StrictMode } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

type TestSink = {
  append: ReturnType<typeof vi.fn>
  finish: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}
const downloads = vi.hoisted((): { sinks: TestSink[] } => ({ sinks: [] }))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    ActivityIndicator: 'Spinner',
    Pressable: 'Button'
  })
)
vi.mock('./MobileMediaPlayback', () => ({ MobileMediaPlayback: 'Player' }))
vi.mock('./MobilePdfPreview', () => ({ MobilePdfPreview: 'PdfPreview' }))
vi.mock('./mobile-media-preview-cache', () => ({
  createMobileMediaSink: () => {
    const sink = {
      append: vi.fn(),
      finish: vi.fn(() => `file:///media-${downloads.sinks.length}.mp4`),
      dispose: vi.fn()
    }
    downloads.sinks.push(sink)
    return sink
  }
}))
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk } from '../test-support/rpc-test-client'
import { MobileFileMediaPreview } from './MobileFileMediaPreview'
import type { RpcResponse } from '../transport/types'

afterEach(() => {
  downloads.sinks = []
})
const media = { worktreeId: 'wt', relativePath: 'movie.mp4', mimeType: 'video/mp4' }
const client = {
  sendRequest: async (method: string) =>
    rpcOk(
      method === 'files.stat'
        ? { size: 3, isDirectory: false, mtime: 1 }
        : { contentBase64: 'AQID', bytesRead: 3, eof: true }
    )
}

describe('mobile media lifecycle', () => {
  it('survives Strict Mode replay and releases the active file when switching media', async () => {
    const strict = (props: Parameters<typeof MobileFileMediaPreview>[0]) =>
      createElement(StrictMode, null, createElement(MobileFileMediaPreview, props))
    const rendered = await mountTreeAsync(strict({ media, client, title: 'Movie' }))
    expect(rendered.root.findAll((node) => String(node.type) === 'Player')).toHaveLength(1)
    const active = downloads.sinks.at(-1)
    expect(active?.finish).toHaveBeenCalledOnce()
    expect(active?.dispose).not.toHaveBeenCalled()
    const music = { ...media, relativePath: 'music.mp3', mimeType: 'audio/mpeg' }
    await act(async () => rendered.update(strict({ media: music, client, title: 'Music' })))
    expect(active?.dispose).toHaveBeenCalled()
    act(() => rendered.unmount())
    expect(downloads.sinks.every((sink) => sink.dispose.mock.calls.length > 0)).toBe(true)
  })
  it('does not stage late bytes after the preview closes during download', async () => {
    const reply = deferredPromise<RpcResponse>()
    const waiting = { sendRequest: vi.fn(() => reply.promise) }
    const rendered = await mountTreeAsync(
      createElement(MobileFileMediaPreview, { media, client: waiting, title: 'Movie' })
    )
    act(() => rendered.unmount())
    await act(async () => reply.resolve(rpcOk({ size: 3, isDirectory: false, mtime: 1 })))
    expect(waiting.sendRequest).toHaveBeenCalledOnce()
    expect(downloads.sinks[0]?.append).not.toHaveBeenCalled()
    expect(downloads.sinks[0]?.finish).not.toHaveBeenCalled()
    expect(downloads.sinks[0]?.dispose).toHaveBeenCalled()
  })
})
