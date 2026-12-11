import { app, ipcMain as defaultIpcMain } from 'electron'
import { isAbsolute } from 'node:path'
import {
  BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES
} from '../../shared/browser-client-file-channel-protocol'
import type { BrowserViewerFileUploadRequest } from '../../shared/browser-viewer-file-transfer'
import { resolveEnvironment } from '../../shared/runtime-environment-store'
import { isTrustedBrowserMainFrame } from './browser-renderer-trust'
import { abortWhenRendererGone } from './renderer-lifetime-abort'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from './runtime-environments/runtime-environment-manual-disconnect'
import { callRuntimeEnvironment } from './runtime-environments/runtime-environment-transport-routing'
import { streamExternalFileSlices } from './runtime-upload-file-stream'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerBrowserViewerFileUpload(
  ipcMain: IpcHandleRegistrar = defaultIpcMain
): void {
  ipcMain.handle(
    'fs:uploadBrowserViewerFile',
    async (event, args: BrowserViewerFileUploadRequest): Promise<void> => {
      if (!isTrustedBrowserMainFrame(event)) {
        throw new Error('Not authorized to upload a browser viewer file.')
      }
      if (!isAbsolute(args.sourcePath) || !args.expectedEnvironmentRuntimeId) {
        throw new Error('A staged local file and its paired runtime are required.')
      }
      const userDataPath = app.getPath('userData')
      const { id: environmentId } = resolveEnvironment(userDataPath, args.environmentId)
      const lifetime = abortWhenRendererGone(event.sender)
      try {
        await streamExternalFileSlices({
          sourceRootPath: args.sourcePath,
          entryRelativePath: '',
          expected: args.expected,
          signal: lifetime.signal,
          maxFileBytes: BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
          sliceBytes: BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES,
          limitLabel: 'streamed browser upload limit',
          writeSlice: async (contentBase64, offset) => {
            if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
              throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
            }
            const response = await callRuntimeEnvironment(
              userDataPath,
              environmentId,
              'browser.viewerFiles.write',
              { requestId: args.requestId, fileIndex: args.fileIndex, offset, contentBase64 },
              15_000,
              args.expectedEnvironmentPairingRevision,
              undefined,
              {
                signal: lifetime.signal,
                expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId
              }
            )
            if (!response.ok) {
              throw new Error(response.error.message)
            }
          }
        })
      } finally {
        lifetime.dispose()
      }
    }
  )
}
