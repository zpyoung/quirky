import { statSync } from 'node:fs'
import { mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_DOWNLOAD_COPY_FRAME_BYTES,
  BROWSER_DOWNLOAD_COPY_WINDOW_BYTES,
  decodeBrowserDownloadCopyAck,
  type BrowserDownloadCopyStreamEvent
} from '../../shared/browser-download-copy-stream'
import type { RemoteRuntimeSubscriptionCallbacks } from '../../shared/remote-runtime-client'
import {
  claimBrowserDownloadCopy,
  offerBrowserDownloadCopy,
  releaseBrowserDownloadCopy
} from './browser-download-copy-offers'
import { streamBrowserDownloadCopy } from './browser-download-copy-producer'
import { receiveBrowserDownloadCopy } from './browser-download-copy-receiver'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-copy-stream-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function createOffer(path: string): Promise<string> {
  const id = await offerBrowserDownloadCopy('owner', path)
  if (!id) {
    throw new Error('Download copy was not offered')
  }
  return id
}

describe('binary download copy', () => {
  it('refuses a replaced source and only lets the intended device spend an offer', async () => {
    const path = join(directory, 'source.pdf')
    await writeFile(path, 'original')
    const id = await createOffer(path)
    expect(releaseBrowserDownloadCopy('other', id)).toBe(false)
    await expect(claimBrowserDownloadCopy('other', id)).rejects.toThrow('no longer available')
    await rename(path, join(directory, 'moved.pdf'))
    await writeFile(path, 'replaced')
    await expect(claimBrowserDownloadCopy('owner', id)).rejects.toThrow('changed on the server')
    await expect(claimBrowserDownloadCopy('owner', id)).rejects.toThrow('no longer available')
  })

  it.each([0, BROWSER_DOWNLOAD_COPY_WINDOW_BYTES + 5])(
    'acks only written bytes and never sends beyond its window (%s bytes)',
    async (size) => {
      const sourcePath = join(directory, 'source.pdf')
      const stagingPath = join(directory, 'staging')
      const bytes = Buffer.alloc(size)
      for (let i = 0; i < size; i += BROWSER_DOWNLOAD_COPY_FRAME_BYTES) {
        bytes.fill(
          1 + i / BROWSER_DOWNLOAD_COPY_FRAME_BYTES,
          i,
          Math.min(size, i + BROWSER_DOWNLOAD_COPY_FRAME_BYTES)
        )
      }
      await writeFile(sourcePath, bytes)
      const id = await createOffer(sourcePath)
      const source = await claimBrowserDownloadCopy('owner', id)
      const file = await open(stagingPath, 'wx')
      const controller = new AbortController()
      const connected = Promise.withResolvers<RemoteRuntimeSubscriptionCallbacks>()
      const received = receiveBrowserDownloadCopy({
        file,
        signal: controller.signal,
        expectedRuntimeId: 'runtime-id',
        isCancel: () => false,
        onFailure: vi.fn(),
        connect: async (callbacks) => {
          connected.resolve(callbacks)
          return {
            requestId: 'copy',
            close: vi.fn(),
            sendBinary: (frame) => {
              expect(decodeBrowserDownloadCopyAck(frame)).toBe(statSync(stagingPath).size)
              acknowledge?.(frame)
              return true
            }
          }
        }
      })
      let acknowledge: ((frame: Uint8Array) => void) | undefined
      let delivering = size === 0
      const atWindow = Promise.withResolvers<void>()
      const pending: Uint8Array[] = []
      const events: BrowserDownloadCopyStreamEvent[] = []
      const callbacks = await connected.promise
      const reads = vi.spyOn(source.handle, 'read')
      const sent = streamBrowserDownloadCopy(source, {
        signal: controller.signal,
        emit: (result) => {
          events.push(result)
          callbacks.onResponse({ id: 'copy', ok: true, result, _meta: { runtimeId: 'runtime-id' } })
        },
        registerBinaryMessageHandler: (handler) => {
          acknowledge = handler
          return () => {
            acknowledge = undefined
          }
        },
        sendBinary: (frame) => {
          if (delivering) {
            callbacks.onBinary?.(frame)
          } else {
            pending.push(frame)
            if (
              pending.length * BROWSER_DOWNLOAD_COPY_FRAME_BYTES ===
              BROWSER_DOWNLOAD_COPY_WINDOW_BYTES
            ) {
              atWindow.resolve()
            }
          }
          return true
        }
      })
      const finished = Promise.all([received, sent])
      void finished.catch((error: unknown) => {
        controller.abort(error)
        if (size > 0) {
          atWindow.reject(error)
        }
      })
      try {
        if (!delivering) {
          await atWindow.promise
          await Promise.resolve()
          expect(reads).toHaveBeenCalledTimes(
            BROWSER_DOWNLOAD_COPY_WINDOW_BYTES / BROWSER_DOWNLOAD_COPY_FRAME_BYTES
          )
          expect(events).toEqual([{ type: 'start', size }])
          delivering = true
          for (const frame of pending) {
            callbacks.onBinary?.(frame)
          }
        }
        await finished
        expect(events.at(-1)).toEqual({ type: 'end' })
        await expect(readFile(stagingPath)).resolves.toEqual(bytes)
      } finally {
        controller.abort()
        await Promise.allSettled([received, sent])
        await Promise.all([file.close(), source.handle.close()])
      }
    }
  )
})
