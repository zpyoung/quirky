import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/lib/ipc-error'
import { isWebClientLocation } from '@/lib/web-client-location'
import { reportTerminalDropUploadSkipsAndFailures } from '@/components/terminal-pane/terminal-drop-upload-report'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import {
  BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES
} from '../../../../../shared/browser-client-file-channel-protocol'
import type { StagedRuntimeUploadFileIdentity } from '../../../../../shared/runtime-upload-staging-contract'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'
import type { RemoteBrowserRpcCall } from './remote-browser-page-session'

export type RemoteBrowserFileRequest = {
  target: RemoteBrowserRuntimeTarget
  requestId: string
  runtimeId: string
  pairingRevision: number | undefined
}

let pickerOpen = false

export function supportsLocalStreamedBrowserFiles(): boolean {
  return (
    typeof window !== 'undefined' &&
    !isWebClientLocation() &&
    typeof window.api?.fs?.uploadBrowserViewerFile === 'function'
  )
}

export async function pickRemoteBrowserFiles(multiple: boolean): Promise<string[]> {
  if (!supportsLocalStreamedBrowserFiles() || pickerOpen) {
    return []
  }
  pickerOpen = true
  try {
    if (multiple) {
      return await window.api.shell.pickAttachments()
    }
    const path = await window.api.shell.pickAttachment()
    return path ? [path] : []
  } finally {
    pickerOpen = false
  }
}

export async function uploadRemoteBrowserFiles(
  callRpc: RemoteBrowserRpcCall,
  request: RemoteBrowserFileRequest,
  paths: string[],
  assertCurrent: () => void
): Promise<boolean> {
  const upload = window.api.fs.uploadBrowserViewerFile
  if (!upload || paths.length === 0) {
    return false
  }
  const check = (): void => {
    assertCurrent()
    if (getRuntimeEnvironmentRevision(request.target.environmentId) !== request.pairingRevision) {
      throw new Error('The runtime connection changed. Try again.')
    }
  }
  if (paths.length > BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND) {
    throw new Error(
      translate('browser.viewerFiles.tooMany', 'Select up to {{count}} files.', {
        count: BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND
      })
    )
  }
  check()
  const { sources } = await window.api.fs.stageExternalPathsForRuntimeUpload({
    sourcePaths: paths,
    filesOnly: true
  })
  check()
  const files: {
    sourcePath: string
    filename: string
    expected: StagedRuntimeUploadFileIdentity
  }[] = []
  const skipped: { reason: string }[] = []
  const failed: { reason: string }[] = []
  for (const source of sources) {
    if (source.status === 'skipped') {
      skipped.push(source)
    } else if (source.status === 'failed') {
      failed.push(source)
    } else if (source.kind === 'file') {
      const entry = source.entries[0]
      if (entry?.kind === 'file') {
        files.push({ sourcePath: source.sourcePath, filename: source.name, expected: entry })
      }
    }
  }
  reportTerminalDropUploadSkipsAndFailures(skipped, failed)
  if (files.length === 0) {
    return false
  }
  const byteLength = files.reduce((size, file) => size + file.expected.byteLength, 0)
  if (byteLength > BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES) {
    throw new Error(
      translate('browser.viewerFiles.tooLarge', 'Select files totaling {{size}} MB or less.', {
        size: BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES / (1024 * 1024)
      })
    )
  }
  const { requestId, target, runtimeId, pairingRevision } = request
  const pending = toast.loading(translate('browser.viewerFiles.uploading', 'Uploading files…'))
  try {
    await callRpc(
      target,
      'browser.viewerFiles.begin',
      {
        requestId,
        files: files.map(({ filename, expected }) => ({
          filename,
          byteLength: expected.byteLength
        }))
      },
      {
        timeoutMs: 15_000,
        suppressFeatureInteraction: true,
        expectedEnvironmentPairingRevision: pairingRevision,
        expectedEnvironmentRuntimeId: runtimeId
      }
    )
    for (const [fileIndex, file] of files.entries()) {
      check()
      await upload({
        environmentId: target.environmentId,
        expectedEnvironmentRuntimeId: runtimeId,
        expectedEnvironmentPairingRevision: pairingRevision,
        requestId,
        fileIndex,
        sourcePath: file.sourcePath,
        expected: file.expected
      })
    }
    check()
    return true
  } finally {
    toast.dismiss(pending)
  }
}

export async function finishRemoteBrowserFiles(
  callRpc: RemoteBrowserRpcCall,
  { target, requestId, pairingRevision, runtimeId }: RemoteBrowserFileRequest,
  accept: boolean
): Promise<void> {
  await callRpc(
    target,
    'browser.viewerFiles.finish',
    { requestId, accept },
    {
      timeoutMs: 15_000,
      suppressFeatureInteraction: true,
      expectedEnvironmentPairingRevision: pairingRevision,
      expectedEnvironmentRuntimeId: runtimeId
    }
  )
}

export function reportRemoteBrowserFileFailure(error: unknown): void {
  toast.error(
    extractIpcErrorMessage(
      error,
      translate('browser.viewerFiles.failed', 'Could not send the files to the page.')
    )
  )
}
