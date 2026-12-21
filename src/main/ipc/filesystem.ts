import type { Store } from '../persistence'
import { registerLocalLogTailHandlers } from './local-log-tail'
import { createSenderScopedRequestCancellations } from './sender-scoped-request-cancellation'
import {
  createFilesystemHandlerContext,
  type FilesystemHandlerContext
} from './filesystem/filesystem-handler-context'
import { registerFilesystemReadHandlers } from './filesystem/filesystem-read-handlers'
import { registerFilesystemDownloadHandlers } from './filesystem/filesystem-download-handlers'
import { registerFilesystemSearchHandlers } from './filesystem/filesystem-search-handlers'
import { registerLocalGitUpkeepHandlers } from './filesystem/local-git-upkeep-handlers'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const FILE_MUTATION_CHANNELS = [
  'fs:writeFile',
  'fs:deletePath',
  'fs:createFile',
  'fs:createDir',
  'fs:rename',
  'fs:copy',
  'fs:importExternalPaths',
  'fs:stageExternalPathsForRuntimeUpload',
  'fs:uploadExternalFileToRuntime',
  'fs:resolveDroppedPathsForAgent',
  'fs:uploadBrowserViewerFile',
  'fs:uploadPathsToAgentSessionAttachments'
]

export function registerFilesystemHandlers(store: Store): void {
  const context: FilesystemHandlerContext = createFilesystemHandlerContext(
    store,
    createSenderScopedRequestCancellations()
  )

  registerFilesystemReadHandlers(context)
  registerFilesystemDownloadHandlers(context)
  // Keep file-mutation dependencies off the startup path.
  registerLazyIpcHandleGroup(FILE_MUTATION_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } =
      await import('./filesystem/filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })
  // Install search cancellation before a sender can navigate or disappear.
  registerFilesystemSearchHandlers(context)
  registerLocalGitUpkeepHandlers(context)
  registerLocalLogTailHandlers(store)
}
