import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/lib/ipc-error'
import { basename } from '@/lib/path'
import { downloadRuntimeFile } from '@/runtime/runtime-file-read-client'
import { showDownloadedFileToast } from '@/lib/downloaded-file-toast'
import { downloadSshFolder } from '@/lib/ssh-folder-download'
import { useAppStore } from '@/store'
import type { RuntimeFileOperationArgs } from '@/runtime/runtime-file-client-types'

/**
 * Remote counterpart of "Open with default app": the OS can only launch a local
 * file, so the workspace copy is downloaded to a user-chosen path first.
 */
export async function downloadAndOpenRemoteTerminalFile(
  fileContext: RuntimeFileOperationArgs,
  filePath: string
): Promise<void> {
  const name = basename(filePath) || filePath
  try {
    const result = fileContext.connectionId
      ? await window.api.fs.downloadFile({ filePath, connectionId: fileContext.connectionId })
      : await downloadRuntimeFile(fileContext, filePath, name)
    // Why: cancelling the native save dialog is a deliberate no-op, not a failure.
    if (result.canceled) {
      return
    }
    await window.api.shell.openFilePath(result.destinationPath, LOCAL_EXECUTION_HOST_ID)
  } catch (error) {
    showDownloadFailedToast(error, name)
  }
}

function showDownloadFailedToast(error: unknown, name: string): void {
  toast.error(
    extractIpcErrorMessage(
      error,
      translate(
        'auto.components.terminal.pane.TerminalLinkActionPopover.downloadOpenFailed',
        "Failed to download '{{value0}}'.",
        { value0: name }
      )
    )
  )
}

function showAlreadyLocalToast(name: string): void {
  toast.info(
    translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.downloadAlreadyLocal',
      "'{{value0}}' is already on this computer.",
      { value0: name }
    )
  )
}

function isClientLocalFileContext(
  fileContext: Pick<RuntimeFileOperationArgs, 'target' | 'connectionId'>
): boolean {
  return fileContext.target.kind === 'local' && !fileContext.connectionId
}

/** Saves a link's file to a path the user picks without opening it; a host that can't serve it is reported. */
export async function downloadRemoteTerminalFile(
  fileContext: RuntimeFileOperationArgs,
  filePath: string
): Promise<void> {
  const name = basename(filePath) || filePath
  if (isClientLocalFileContext(fileContext)) {
    showAlreadyLocalToast(name)
    return
  }
  try {
    const result = fileContext.connectionId
      ? await window.api.fs.downloadFile({ filePath, connectionId: fileContext.connectionId })
      : await downloadRuntimeFile(fileContext, filePath, name)
    if (!result.canceled) {
      showDownloadedFileToast(result.destinationPath)
    }
  } catch (error) {
    showDownloadFailedToast(error, name)
  }
}

/** Download-only for a folder link: SSH hosts with recursive transfer save it; anything else is reported, not opened. */
export async function downloadRemoteTerminalFolder(
  fileContext: Pick<RuntimeFileOperationArgs, 'target' | 'connectionId'>,
  folderPath: string
): Promise<void> {
  const name = basename(folderPath) || folderPath
  const { connectionId } = fileContext
  if (isClientLocalFileContext(fileContext)) {
    showAlreadyLocalToast(name)
    return
  }
  if (
    !connectionId ||
    useAppStore.getState().sshConnectionStates.get(connectionId)?.supportsFolderDownload !== true
  ) {
    toast.error(
      translate(
        'auto.components.terminal.pane.TerminalLinkActionPopover.downloadFolderUnsupported',
        "Folder '{{value0}}' can't be downloaded from this host.",
        { value0: name }
      )
    )
    return
  }
  await downloadSshFolder(folderPath, name, connectionId)
}
