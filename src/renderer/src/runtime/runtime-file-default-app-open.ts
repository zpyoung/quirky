import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { basename } from '@/lib/path'
import type { RuntimeFileOperationArgs, RuntimeFileReadArgs } from './runtime-file-client-types'
import { downloadRuntimeFile } from './runtime-file-read-client'

/** True when this client's OS can open the file in place; any other file is downloaded first. */
export function isClientLocalRuntimeFile(source: RuntimeFileReadArgs): boolean {
  return source.target.kind === 'local' && !source.connectionId
}

function worktreePathOf(source: RuntimeFileReadArgs): string | null {
  const { filePath, relativePath } = source
  return relativePath && filePath.endsWith(`/${relativePath}`)
    ? filePath.slice(0, -(relativePath.length + 1))
    : null
}

/**
 * Opens a file with this client's default app, on the route it was read from. The OS can only
 * launch a local file, so an SSH or paired-host file is downloaded to a path the user picks first.
 * False when no app opened it; a cancelled save dialog counts as handled.
 */
export async function openRuntimeFileWithDefaultApp(source: RuntimeFileReadArgs): Promise<boolean> {
  const { filePath, connectionId } = source
  if (isClientLocalRuntimeFile(source)) {
    return window.api.shell.openFilePath(filePath, LOCAL_EXECUTION_HOST_ID)
  }
  const context: RuntimeFileOperationArgs = {
    target: source.target,
    worktreeId: source.worktreeId,
    worktreePath: worktreePathOf(source),
    connectionId,
    expectedExternalSshTargetId: source.expectedExternalSshTargetId
  }
  const download = connectionId
    ? await window.api.fs.downloadFile({ filePath, connectionId })
    : await downloadRuntimeFile(context, filePath, basename(filePath) || filePath)
  if (download.canceled) {
    return true
  }
  return window.api.shell.openFilePath(download.destinationPath, LOCAL_EXECUTION_HOST_ID)
}
