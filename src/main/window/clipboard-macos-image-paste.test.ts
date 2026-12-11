import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { installFakeAppEnvironment } from '../../../config/scripts/vitest-host-ports-setup'
import {
  CLIPBOARD_IMAGE_MAX_PIXELS,
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES
} from '../../shared/clipboard-image'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  pasteboard: new Map<string, Buffer>(),
  read: vi.fn(),
  createFromBuffer: vi.fn(),
  toPNG: vi.fn(),
  writeFile: vi.fn()
}))

// Electron 45 exposes the pasteboard only as ClipboardItems; raw types sit behind this MIME wrapper.
const native = (type: string): string => `electron application/osclipboard;format="${type}"`

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  clipboard: { read: mocks.read },
  ipcMain: {
    removeHandler: (channel: string) => mocks.handlers.delete(channel),
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler)
  },
  nativeImage: {
    createFromBuffer: mocks.createFromBuffer,
    createEmpty: () => ({ isEmpty: () => true })
  }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return { ...fs, default: { ...fs, writeFile: mocks.writeFile } }
})
vi.mock('../persistence', () => ({ Store: vi.fn() }))
vi.mock('./clipboard-remote-file-copy', () => ({
  cleanupExpiredRemoteClipboardFiles: vi.fn(),
  scheduleLegacyRemoteClipboardFileCleanup: vi.fn()
}))
vi.mock('./native-chat-paste-files', () => ({
  restoreNativeChatPastes: vi.fn(),
  nativeChatPasteFolder: () => '/tmp/native-chat-pastes'
}))
vi.mock('./dashboard-popout-window', () => ({ isDashboardPopoutRenderer: () => false }))

import { Store } from '../persistence'
import {
  registerClipboardHandlers,
  setTrustedClipboardRendererWebContentsId
} from './clipboard-ipc-handlers'

const event = {
  sender: {
    id: 17,
    getType: () => 'window',
    getURL: () => 'file:///quirky/index.html',
    isDestroyed: () => false
  }
}
const PNG = Buffer.from([1, 2, 3])
const IMAGE = Buffer.from([4, 5, 6])

function invoke(channel: string, args?: unknown): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) {
    throw new Error(`Missing clipboard handler: ${channel}`)
  }
  return handler(event, args)
}

function decodedImage(size = { width: 32, height: 24 }) {
  return {
    isEmpty: () => false,
    getSize: () => size,
    toPNG: mocks.toPNG,
    toDataURL: () => 'data:image/png;base64,PREVIEW'
  }
}

function setPasteboard(entries: Record<string, Buffer | string>): void {
  mocks.pasteboard.clear()
  for (const [type, value] of Object.entries(entries)) {
    mocks.pasteboard.set(type, typeof value === 'string' ? Buffer.from(value) : value)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  installFakeAppEnvironment({ getPath: () => '/tmp' })
  setPasteboard({ 'text/uri-list': 'file:///Users/me/shot.png', [native('public.png')]: IMAGE })
  mocks.read.mockImplementation(async () => {
    const entries = new Map(mocks.pasteboard)
    return [
      {
        types: [...entries.keys()],
        getType: async (type: string) => new Blob([new Uint8Array(entries.get(type)!)])
      }
    ]
  })
  mocks.createFromBuffer.mockReturnValue(decodedImage())
  mocks.toPNG.mockReturnValue(PNG)
  mocks.writeFile.mockResolvedValue(undefined)
  setTrustedClipboardRendererWebContentsId(17)
  registerClipboardHandlers(new Store())
})

afterEach(() => {
  vi.restoreAllMocks()
  setTrustedClipboardRendererWebContentsId(null)
})

describe('macOS clipboard image data beside a file URL', () => {
  it.each(['public.png', 'public.tiff'])(
    'saves native %s image data as a local PNG',
    async (type) => {
      setPasteboard({ 'text/uri-list': 'file:///Users/me/shot.png', [native(type)]: IMAGE })
      await expect(invoke('clipboard:hasImage')).resolves.toBe(true)
      expect(mocks.createFromBuffer).not.toHaveBeenCalled()

      const savedPath = await invoke('clipboard:saveImageAsTempFile')
      expect(savedPath).toMatch(/quirky-paste-.+\.png$/)
      expect(mocks.writeFile).toHaveBeenCalledWith(savedPath, PNG)
      expect(mocks.createFromBuffer).toHaveBeenCalledWith(IMAGE)
    }
  )

  it('uses one pasteboard snapshot per request even if another copy arrives mid-paste', async () => {
    const read = mocks.read.getMockImplementation()
    mocks.read.mockImplementationOnce(async () => {
      const snapshot = await read?.()
      setPasteboard({ 'text/plain': 'later copy' })
      return snapshot
    })

    const savedPath = await invoke('clipboard:saveImageAsTempFile')
    expect(savedPath).toMatch(/quirky-paste-.+\.png$/)
    expect(mocks.writeFile).toHaveBeenCalledWith(savedPath, PNG)
    await expect(invoke('clipboard:hasImage')).resolves.toBe(false)
  })

  it('matches Finder file paths from one pasteboard enumeration', async () => {
    setPasteboard({
      'text/uri-list': 'file:///Users/me/first.png',
      [native('NSFilenamesPboardType')]:
        '<array><string>/Users/me/first.png</string><string>/Users/me/second.png</string></array>'
    })
    const read = mocks.read.getMockImplementation()
    mocks.read.mockImplementationOnce(async () => {
      const snapshot = await read?.()
      setPasteboard({ 'text/plain': 'later copy' })
      return snapshot
    })

    await expect(invoke('clipboard:readFilePaths')).resolves.toEqual([
      '/Users/me/first.png',
      '/Users/me/second.png'
    ])
  })

  it('does not decode or save a copied file without native image data', async () => {
    setPasteboard({ 'text/uri-list': 'file:///Users/me/shot.png' })
    await expect(invoke('clipboard:hasImage')).resolves.toBe(false)
    await expect(invoke('clipboard:saveImageAsTempFile')).resolves.toBeNull()
    expect(mocks.createFromBuffer).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('does not save malformed native image data or read its accompanying file', async () => {
    setPasteboard({ [native('public.png')]: 'malformed image' })
    mocks.createFromBuffer.mockReturnValue({ isEmpty: () => true })
    await expect(invoke('clipboard:saveImageAsTempFile')).resolves.toBeNull()
    await expect(invoke('clipboard:readImageThumbnail')).resolves.toBeNull()
    expect(mocks.toPNG).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('saves and previews JPEG bytes stored under the native PNG type', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
    setPasteboard({ [native('public.png')]: jpeg })

    await expect(invoke('clipboard:hasImage')).resolves.toBe(true)
    const savedPath = await invoke('clipboard:saveImageAsTempFile')
    expect(savedPath).toMatch(/quirky-paste-.+\.png$/)
    expect(mocks.writeFile).toHaveBeenCalledWith(savedPath, PNG)
    await expect(invoke('clipboard:readImageThumbnail')).resolves.toEqual({
      dataUrl: 'data:image/png;base64,PREVIEW',
      width: 32,
      height: 24
    })
    expect(mocks.createFromBuffer).toHaveBeenCalledWith(jpeg)
  })

  it('rejects oversized raw image bytes before decoding and omits their preview', async () => {
    setPasteboard({ [native('public.png')]: Buffer.alloc(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1) })

    await expect(invoke('clipboard:saveImageAsTempFile')).rejects.toThrow(
      'Clipboard image is too large'
    )
    await expect(invoke('clipboard:readImageThumbnail')).resolves.toBeNull()
    expect(mocks.createFromBuffer).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('rejects oversized declared JPEG dimensions before decoding and omits their preview', async () => {
    // A small JPEG header can declare 6000 × 6000 pixels, above the clipboard limit.
    setPasteboard({
      [native('public.png')]: Buffer.from('ffd8ffc00011081770177003011100021100031100ffd9', 'hex')
    })

    await expect(invoke('clipboard:saveImageAsTempFile')).rejects.toThrow(
      'Clipboard image is too large'
    )
    await expect(invoke('clipboard:readImageThumbnail')).resolves.toBeNull()
    expect(mocks.createFromBuffer).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('checks the renderer before reading clipboard image data', async () => {
    setTrustedClipboardRendererWebContentsId(42)
    await expect(invoke('clipboard:saveImageAsTempFile')).rejects.toThrow(
      'Unauthorized clipboard IPC sender'
    )
    await expect(invoke('clipboard:readImageThumbnail')).rejects.toThrow(
      'Unauthorized clipboard IPC sender'
    )
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('checks the renderer before probing native image types', async () => {
    setTrustedClipboardRendererWebContentsId(42)
    await expect(invoke('clipboard:hasImage')).rejects.toThrow('Unauthorized clipboard IPC sender')
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it.each(['image/png', native('public.png')])(
    'rejects oversized decoded dimensions from %s',
    async (type) => {
      setPasteboard({ [type]: Buffer.from([0xff, 0xd8]) })
      mocks.createFromBuffer.mockReturnValue(
        decodedImage({ width: CLIPBOARD_IMAGE_MAX_PIXELS + 1, height: 1 })
      )
      await expect(invoke('clipboard:saveImageAsTempFile')).rejects.toThrow(
        'Clipboard image is too large'
      )
      expect(mocks.toPNG).not.toHaveBeenCalled()
      expect(mocks.writeFile).not.toHaveBeenCalled()
    }
  )

  it('rejects oversized PNG output', async () => {
    mocks.toPNG.mockReturnValue(Buffer.alloc(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1))
    await expect(
      invoke('clipboard:saveImageAsTempFile', { connectionId: 'ssh-1' })
    ).rejects.toThrow('Clipboard image is too large')
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })
})
