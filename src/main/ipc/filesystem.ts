import type { Store } from '../persistence'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/commit-message-agent-environment'
import { registerLocalLogTailHandlers } from './local-log-tail'
import { createSenderScopedRequestCancellations } from './sender-scoped-request-cancellation'
import {
  createFilesystemHandlerContext,
  type FilesystemHandlerContext
} from './filesystem/filesystem-handler-context'
import { registerFilesystemReadHandlers } from './filesystem/filesystem-read-handlers'
import { registerFilesystemDownloadHandlers } from './filesystem/filesystem-download-handlers'
import { registerFilesystemGitStatusHandlers } from './filesystem/filesystem-git-status-handlers'
import { registerFilesystemGitCommitHandlers } from './filesystem/filesystem-git-commit-handlers'
import { registerFilesystemGitCommitGenerationHandlers } from './filesystem/filesystem-git-commit-generation-handlers'
import { registerFilesystemGitModelDiscoveryHandlers } from './filesystem/filesystem-git-model-discovery-handlers'
import { registerFilesystemGitPullRequestGenerationHandlers } from './filesystem/filesystem-git-pull-request-generation-handlers'
import { registerFilesystemGitRemoteHandlers } from './filesystem/filesystem-git-remote-handlers'
import { registerFilesystemGitDiffHandlers } from './filesystem/filesystem-git-diff-handlers'
import { registerFilesystemGitIndexHandlers } from './filesystem/filesystem-git-index-handlers'
import { registerFilesystemGitUrlHandlers } from './filesystem/filesystem-git-url-handlers'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const FILE_SEARCH_CHANNELS = ['fs:search', 'fs:cancelSearch', 'fs:listFiles', 'fs:cancelListFiles']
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

export function registerFilesystemHandlers(
  store: Store,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
): void {
  const context: FilesystemHandlerContext = createFilesystemHandlerContext(
    store,
    commitMessageAgentEnv,
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )

  registerFilesystemReadHandlers(context)
  registerFilesystemDownloadHandlers(context)
  // Keep search and file-mutation dependencies off the startup path.
  registerLazyIpcHandleGroup(FILE_MUTATION_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } =
      await import('./filesystem/filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(FILE_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemSearchHandlers } =
      await import('./filesystem/filesystem-search-handlers')
    registerFilesystemSearchHandlers(context, ipc)
  })
  registerFilesystemGitStatusHandlers(context)
  registerFilesystemGitCommitHandlers(context)
  registerFilesystemGitCommitGenerationHandlers(context)
  registerFilesystemGitModelDiscoveryHandlers(context)
  registerFilesystemGitPullRequestGenerationHandlers(context)
  registerFilesystemGitRemoteHandlers(context)
  registerFilesystemGitDiffHandlers(context)
  registerFilesystemGitIndexHandlers(context)
  registerFilesystemGitUrlHandlers(context)
  registerLocalLogTailHandlers(store)
}
