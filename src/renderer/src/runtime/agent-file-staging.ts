import { DROP_STAGING_RELATIVE_DIR } from '../../../shared/drop-staging-ignore'
import { isWindowsAbsolutePathLike } from '../../../shared/cross-platform-path'
import { isWslUncPath } from '../../../shared/wsl-paths'
import type { RuntimeFileOperationArgs } from './runtime-file-client-types'
import { importExternalPathsToRuntime } from './runtime-file-import-client'

export function stageRuntimeAgentFiles(
  context: RuntimeFileOperationArgs & { worktreePath: string },
  sourcePaths: string[],
  assertCurrent?: () => void
) {
  const { worktreePath } = context
  const dropDir = `${worktreePath.replace(/[\\/]+$/, '')}/${DROP_STAGING_RELATIVE_DIR}`
  const windowsPath =
    !isWslUncPath(worktreePath) &&
    (isWindowsAbsolutePathLike(worktreePath) || worktreePath.includes('\\'))
  return importExternalPathsToRuntime(
    context,
    sourcePaths,
    windowsPath ? dropDir.replace(/\//g, '\\') : dropDir,
    { assertCurrent, nameExtensionlessImages: true }
  )
}
