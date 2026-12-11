import {
  app,
  clipboard,
  ipcMain,
  nativeImage,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { randomUUID } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { Store } from '../persistence'
import { PATH_ACCESS_DENIED_MESSAGE } from '../ipc/filesystem-auth'
import {
  resolveDesktopAuthorizedPath,
  resolveUserNamedRegularFile
} from '../ipc/local-file-access-resolution'
import { isENOENT } from '../ipc/filesystem-path-containment'
import {
  assertClipboardTextWriteWithinLimitWithYield,
  assertClipboardTextWithinLimitWithYield,
  type ReadClipboardTextOptions
} from '../../shared/clipboard-text'
import {
  saveClipboardImageBufferAsTempFile,
  type SaveClipboardImageAsTempFileArgs
} from './clipboard-image-temp-file'
import {
  assertClipboardImageBase64LengthWithinLimit,
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit,
  type ClipboardImageThumbnail
} from '../../shared/clipboard-image'
import {
  writeFileToClipboard,
  type ClipboardFileDeps,
  type ClipboardFileResult
} from './clipboard-file-copy'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import {
  cleanupExpiredRemoteClipboardFiles,
  scheduleLegacyRemoteClipboardFileCleanup
} from './clipboard-remote-file-copy'
import { saveClipboardImageBufferInRuntime } from './clipboard-runtime-image-upload'
import {
  uploadBufferToAgentSessionAttachments,
  uploadPastedImageToAgentSessionAttachments
} from '../ipc/agent-session-attachment-upload'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'
import {
  clipboardFormatReader,
  writeClipboardBuffer,
  writeClipboardPng,
  type ClipboardFormatSnapshot
} from './clipboard-formats'
import { readClipboardImageSource, type ClipboardImageSource } from './clipboard-image-source'
import { captureTerminalClipboard } from './terminal-clipboard-capture'
import type {
  TerminalClipboardPayload,
  TerminalClipboardReadTarget
} from '../../shared/terminal-clipboard-payload'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'
import { buildClipboardImageThumbnail } from './clipboard-image-thumbnail'
import { readClipboardNativeImage } from './clipboard-native-image'
import { publishClipboardText } from './clipboard-text-publisher'
import { isDashboardPopoutRenderer } from './dashboard-popout-window'
import { restoreNativeChatPastes } from './native-chat-paste-files'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionPastedImageName,
  type AgentSessionAttachmentUploadTarget
} from '../../shared/agent-session-attachments'
import type { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { convertChatPhotoToJpeg } from '../native-chat/agent-session-attachments/chat-photo-jpeg'
import { readNodeFileWithinLimit } from '../../shared/node-bounded-file-reader'
import { resolveEnvironment } from '../../shared/runtime-environment-store'
import { abortWhenRendererGone } from '../ipc/renderer-lifetime-abort'
import {
  CHAT_MARKED_IMAGE_MAX_BYTES,
  CHAT_PASTED_TEXT_MAX_BYTES,
  CHAT_PASTED_TEXT_NAME,
  CHAT_PHOTO_CONVERSION_EXTENSION,
  type LocalGeneratedChatAttachment
} from '../../shared/native-chat-file-attachments'

let trustedClipboardRendererWebContentsId: number | null = null

type ClipboardWriteFileRequest = {
  filePath: string
  connectionId?: string
}

export type ClipboardHandlerOptions = {
  /** This machine's chat attachment store, after starting its chat host; null when it can't. */
  localChatAttachmentStore?: () => Promise<AgentSessionAttachmentStore | null>
}

async function saveClipboardImageBufferForTarget(
  buffer: Buffer,
  args: SaveClipboardImageAsTempFileArgs | undefined,
  options: ClipboardHandlerOptions
): Promise<string> {
  assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
  const runtimeEnvironmentId = args?.runtimeEnvironmentId?.trim()
  // A structured chat on a paired server keeps its pasted images in that server's store.
  if (runtimeEnvironmentId && args?.agentSessionAttachment) {
    return uploadPastedImageToAgentSessionAttachments(
      args.agentSessionAttachment,
      runtimeEnvironmentId,
      app.getPath('userData'),
      buffer
    )
  }
  // Why (#17679): with a runtime owner, a connectionId names one of the RUNTIME's SSH
  // connections (nested Remote Server -> SSH), not one this process dialed. Looking it up
  // in the local provider registry can only miss, so the runtime must perform the save.
  if (runtimeEnvironmentId) {
    return saveClipboardImageBufferInRuntime(
      app.getPath('userData'),
      runtimeEnvironmentId,
      buffer,
      args?.connectionId ?? null
    )
  }
  // A local structured chat's paste goes in this machine's chat store: a send claims it for its
  // chat, and only an unclaimed one is ever swept. Any other composer paste keeps the paste folder.
  if (args?.forNativeChatDraft === true && args.forStructuredChat === true && !args.connectionId) {
    const store = await options.localChatAttachmentStore?.().catch(() => null)
    if (store) {
      return store.storeFile(agentSessionPastedImageName(Date.now(), randomUUID()), buffer)
    }
  }
  return saveClipboardImageBufferAsTempFile(buffer, args)
}

async function readClipboardImageBuffer(
  source: ClipboardImageSource,
  reader?: ClipboardFormatSnapshot
): Promise<Buffer | null> {
  const image = await readClipboardNativeImage(reader)
  if (image.isEmpty()) {
    return source.windowsFileFormats
      ? readWindowsClipboardImageFileAsPng(source.windowsFileFormats, {
          createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
          openFile: (filePath) => open(filePath, 'r')
        })
      : null
  }
  assertClipboardImageDimensionsWithinLimit(image.getSize())
  return image.toPNG()
}

export function setTrustedClipboardRendererWebContentsId(webContentsId: number | null): void {
  trustedClipboardRendererWebContentsId = webContentsId
}

export function registerClipboardHandlers(
  store: Store,
  handlerOptions: ClipboardHandlerOptions = {}
): void {
  ipcMain.removeHandler('clipboard:readText')
  ipcMain.removeHandler('clipboard:readTerminalPaste')
  ipcMain.removeHandler('clipboard:readSelectionText')
  ipcMain.removeHandler('clipboard:writeText')
  ipcMain.removeHandler('clipboard:writeTerminalText')
  ipcMain.removeHandler('clipboard:writeSelectionText')
  ipcMain.removeHandler('clipboard:writeImage')
  ipcMain.removeHandler('clipboard:writeFile')
  ipcMain.removeHandler('clipboard:saveImageAsTempFile')
  ipcMain.removeHandler('clipboard:readImageThumbnail')
  ipcMain.removeHandler('clipboard:hasImage')
  ipcMain.removeHandler('clipboard:readFilePaths')
  ipcMain.removeHandler('clipboard:restoreNativeChatPastes')
  ipcMain.removeHandler('clipboard:saveChatAttachment')

  void cleanupExpiredRemoteClipboardFiles()
  scheduleLegacyRemoteClipboardFileCleanup()

  ipcMain.handle('clipboard:readText', async (event, options?: ReadClipboardTextOptions) => {
    assertTrustedClipboardTextSender(event)
    return assertClipboardTextWithinLimitWithYield(await clipboard.readText(), options)
  })
  ipcMain.handle(
    'clipboard:readTerminalPaste',
    async (event, target?: TerminalClipboardReadTarget): Promise<TerminalClipboardPayload> => {
      assertTrustedClipboardSender(event)
      const captured = await captureTerminalClipboard()
      if (captured.kind !== 'image') {
        return captured
      }
      const bytes = await readClipboardImageBuffer(captured.source, captured.reader)
      if (!bytes) {
        return { kind: 'empty' }
      }
      const path = await saveClipboardImageBufferForTarget(
        bytes,
        { connectionId: target?.connectionId, runtimeEnvironmentId: target?.runtimeEnvironmentId },
        handlerOptions
      )
      return { kind: 'image', path }
    }
  )
  ipcMain.handle(
    'clipboard:saveChatAttachment',
    async (
      event,
      payload: LocalGeneratedChatAttachment,
      target?: AgentSessionAttachmentUploadTarget
    ) => {
      assertTrustedClipboardSender(event)
      const save = async (name: string, bytes: Buffer) => {
        if (target) {
          const userDataPath = app.getPath('userData')
          const lifetime = abortWhenRendererGone(event.sender)
          try {
            const { path } = await uploadBufferToAgentSessionAttachments(
              {
                ...target,
                environmentId: resolveEnvironment(userDataPath, target.environmentId).id,
                userDataPath,
                signal: lifetime.signal
              },
              name,
              bytes
            )
            return path
          } finally {
            lifetime.dispose()
          }
        }
        const attachments = await handlerOptions.localChatAttachmentStore?.()
        if (!attachments) {
          throw new Error('This chat cannot store attachments.')
        }
        return attachments.storeFile(name, bytes)
      }
      if (!target && payload?.kind === 'file' && typeof payload.path === 'string') {
        const path = await resolveUserNamedRegularFile(payload.path, store)
        const name = basename(payload.path)
        const { buffer } = await readNodeFileWithinLimit(path, AGENT_SESSION_ATTACHMENT_MAX_BYTES, {
          regularFileOnly: true
        })
        const photo = CHAT_PHOTO_CONVERSION_EXTENSION.test(name)
          ? await convertChatPhotoToJpeg(buffer, name)
          : null
        return photo ? save(photo.name, photo.bytes) : save(name, buffer)
      }
      if (
        payload?.kind === 'paste' &&
        typeof payload.text === 'string' &&
        Buffer.byteLength(payload.text, 'utf8') <= CHAT_PASTED_TEXT_MAX_BYTES
      ) {
        return save(CHAT_PASTED_TEXT_NAME, Buffer.from(payload.text, 'utf8'))
      }
      if (
        payload?.kind === 'marks' &&
        typeof payload.name === 'string' &&
        payload.name.endsWith('.png') &&
        typeof payload.pngBase64 === 'string' &&
        payload.pngBase64.length <= Math.ceil(CHAT_MARKED_IMAGE_MAX_BYTES / 3) * 4
      ) {
        const bytes = Buffer.from(payload.pngBase64, 'base64')
        if (
          bytes.length >= 33 &&
          bytes.length <= CHAT_MARKED_IMAGE_MAX_BYTES &&
          bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
          bytes.readUInt32BE(8) === 13 &&
          bytes.toString('ascii', 12, 16) === 'IHDR' &&
          bytes.readUInt32BE(16) > 0 &&
          bytes.readUInt32BE(16) <= 2000 &&
          bytes.readUInt32BE(20) > 0 &&
          bytes.readUInt32BE(20) <= 2000
        ) {
          return save(payload.name, bytes)
        }
      }
      throw new Error('Invalid generated chat attachment.')
    }
  )
  ipcMain.handle(
    'clipboard:readSelectionText',
    async (event, options?: ReadClipboardTextOptions) => {
      assertTrustedClipboardSender(event)
      // macOS has no selection clipboard; Electron 44+ exposes it only as clipboard.selection on Linux.
      return assertClipboardTextWithinLimitWithYield('', options)
    }
  )
  ipcMain.handle('clipboard:restoreNativeChatPastes', (event, paths: unknown) => {
    assertTrustedClipboardSender(event)
    return restoreNativeChatPastes(paths)
  })
  // Why: an unanswered paste reads as a dropped paste, so the composer probes
  // the clipboard in memory before the (slower) save lands.
  ipcMain.handle(
    'clipboard:readImageThumbnail',
    async (event): Promise<ClipboardImageThumbnail | null> => {
      assertTrustedClipboardSender(event)
      try {
        return buildClipboardImageThumbnail(await readClipboardNativeImage())
      } catch {
        // The save call reports rejected source data; the preview is best effort.
        return null
      }
    }
  )
  ipcMain.handle('clipboard:hasImage', async (event): Promise<boolean> => {
    assertTrustedClipboardSender(event)
    return (await readClipboardImageSource(clipboardFormatReader)) !== null
  })
  // Why: a file-manager copy also carries the files' names as text, which a paste must not type.
  ipcMain.handle('clipboard:readFilePaths', async (event): Promise<string[]> => {
    assertTrustedClipboardSender(event)
    return readClipboardCopiedFilePaths(clipboardFormatReader)
  })
  // Why: terminals need to detect clipboard images to support tools like Claude
  // Code that accept image input via paste. Writes the clipboard image to a
  // temp file and returns the path, or null if the clipboard has no image.
  ipcMain.handle(
    'clipboard:saveImageAsTempFile',
    async (event, args?: SaveClipboardImageAsTempFileArgs) => {
      assertTrustedClipboardSender(event)
      const source = await readClipboardImageSource(clipboardFormatReader)
      if (!source) {
        return null
      }
      const bytes = await readClipboardImageBuffer(source)
      return bytes ? saveClipboardImageBufferForTarget(bytes, args, handlerOptions) : null
    }
  )
  // Why: copy the actual file to the OS clipboard so pasting in Finder/Explorer
  // drops the file itself, not its path as text.
  ipcMain.handle(
    'clipboard:writeFile',
    (event, args: unknown): ClipboardFileResult | Promise<ClipboardFileResult> => {
      assertTrustedClipboardSender(event)
      const request = normalizeClipboardWriteFileRequest(args)
      if (!request) {
        return { ok: false, reason: 'invalid-path' }
      }
      if (request.connectionId) {
        throw new SshHostNotServedError(request.connectionId)
      }
      const deps = makeClipboardFileDeps(async (path) => {
        try {
          const authorizedPath = await resolveDesktopAuthorizedPath(path, store)
          await stat(authorizedPath)
          return { ok: true, path: authorizedPath }
        } catch (error) {
          if (error instanceof Error && error.message === PATH_ACCESS_DENIED_MESSAGE) {
            return { ok: false, reason: 'access-denied' }
          }
          return { ok: false, reason: isENOENT(error) ? 'not-found' : 'invalid-path' }
        }
      })
      return writeFileToClipboard(request.filePath, deps)
    }
  )
  ipcMain.handle('clipboard:writeText', async (event, text: string) => {
    assertTrustedClipboardTextSender(event)
    try {
      await publishClipboardText(text)
    } catch (error) {
      // Native failures can name paths or platform state, so they stay here; the renderer
      // only renders a vetted reason (describeClipboardWriteFailure).
      console.error('[clipboard] writeText failed', error)
      throw error
    }
  })
  ipcMain.handle('clipboard:writeTerminalText', async (event, text: string) => {
    assertTrustedClipboardTextSender(event)
    return publishClipboardText(text)
  })
  ipcMain.handle('clipboard:writeSelectionText', async (event, text: string) => {
    assertTrustedClipboardSender(event)
    // Still validated so oversized input is refused the same way; macOS has no selection clipboard to write.
    await assertClipboardTextWriteWithinLimitWithYield(text)
  })
  ipcMain.handle('clipboard:writeImage', (event, dataUrl: string) => {
    assertTrustedClipboardSender(event)
    // Why: validate in main too, since the renderer's checks cannot constrain direct IPC. Every
    // refusal throws so callers never report a copy that left the clipboard unchanged.
    const prefix = 'data:image/png;base64,'
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
      throw new Error('Clipboard image must be a PNG data URL')
    }
    const contentBase64 = dataUrl.slice(prefix.length)
    assertClipboardImageBase64LengthWithinLimit(contentBase64.length)
    // Why: createFromBuffer, not createFromDataURL, which silently returns an empty image on some
    // macOS + Electron combinations when the data URL is large (>500KB).
    const buffer = Buffer.from(contentBase64, 'base64')
    assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) {
      throw new Error('Clipboard image could not be decoded')
    }
    assertClipboardImageDimensionsWithinLimit(image.getSize())
    return writeClipboardPng(image.toPNG())
  })
}

function normalizeClipboardWriteFileRequest(args: unknown): ClipboardWriteFileRequest | null {
  if (typeof args === 'string') {
    return { filePath: args }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return null
  }
  const filePath = (args as { filePath?: unknown }).filePath
  if (typeof filePath !== 'string') {
    return null
  }
  const connectionId = (args as { connectionId?: unknown }).connectionId
  if (typeof connectionId === 'string' && connectionId.trim() !== '') {
    return { filePath, connectionId }
  }
  return { filePath }
}

function makeClipboardFileDeps(
  resolveFilePath: ClipboardFileDeps['resolveFilePath']
): ClipboardFileDeps {
  return {
    platform: process.platform,
    desktop: process.env.XDG_CURRENT_DESKTOP,
    resolveFilePath,
    writeBuffer: writeClipboardBuffer,
    runProcess
  }
}

function assertTrustedClipboardSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedClipboardRenderer(event.sender)) {
    throw new Error('Unauthorized clipboard IPC sender')
  }
}

function assertTrustedClipboardTextSender(event: IpcMainInvokeEvent): void {
  // Why: terminal copy/paste runs in the exact dashboard popout window, but its
  // clipboard authority must not extend to image, file, or remote operations.
  if (!isTrustedClipboardRenderer(event.sender) && !isDashboardPopoutRenderer(event.sender)) {
    throw new Error('Unauthorized clipboard IPC sender')
  }
}

function isTrustedClipboardRenderer(sender: WebContents): boolean {
  if (sender.isDestroyed() || sender.getType() !== 'window') {
    return false
  }
  if (trustedClipboardRendererWebContentsId != null) {
    return sender.id === trustedClipboardRendererWebContentsId
  }

  const senderUrl = sender.getURL()
  if (process.env.ELECTRON_RENDERER_URL) {
    try {
      return new URL(senderUrl).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
    } catch {
      return false
    }
  }

  return senderUrl.startsWith('file://')
}
