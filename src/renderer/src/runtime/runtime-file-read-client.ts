import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../shared/runtime-types'
import { callRuntimeRpc } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import type {
  RuntimeFileDownloadResult,
  RuntimeFileOperationArgs,
  RuntimeFileReadArgs,
  RuntimeReadableFileContent
} from './runtime-file-client-types'
import {
  assertExternalSshReadOwnership,
  canReadRelativeRuntimeFile,
  getRemoteFileArgs,
  hasRemoteRuntimeOwner
} from './runtime-file-routing'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'
import { chatScratchFileAddress } from './runtime-chat-scratch-file-address'
import { readRemoteFileContent } from './runtime-remote-file-content'
import { isAgentSessionAttachmentStorePath } from '../../../shared/agent-session-attachments'
import { decodeSvgBase64, isSvgFilePath } from '../../../shared/svg-document'
import type { LocalFileAccess } from '../../../shared/local-file-access'
import {
  isHostFileOutsideWorkspaces,
  readHostFileOutsideWorkspaces
} from './runtime-terminal-artifact-read'
import { nullWhenUnsupported, readRemoteFilePreview } from './runtime-paged-file-read'
import {
  isSameFileVersion,
  statRemoteRuntimeFile,
  type RuntimeFileSnapshot
} from './runtime-file-range-client'

const REMOTE_DOWNLOAD_CHUNK_BYTES = 384 * 1024
const REMOTE_DOWNLOAD_UPDATE_REQUIRED_MESSAGE =
  'Remote file download requires a newer Quirky server. Update the headless server and try again.'
const REMOTE_FILE_CHANGED_DURING_DOWNLOAD_MESSAGE =
  'File changed during download. Download it again.'

type RemoteFileDownloadArgs = NonNullable<ReturnType<typeof getRemoteFileArgs>>

// Why local only: an SSH read is the remote host's to check, and its relay never sees this field.
export function localAccess(
  connectionId: string | undefined,
  access: LocalFileAccess | undefined
): { access?: LocalFileAccess } {
  return access && !connectionId ? { access } : {}
}

/** SVG opens as editable markup; hosts send it as image bytes, or as a URL if a viewer asks. */
export async function readRuntimeFileContent(
  args: RuntimeFileReadArgs
): Promise<RuntimeReadableFileContent> {
  if (!isSvgFilePath(args.filePath)) {
    return readRuntimeFileContentAsStored(args)
  }
  const result = await readRuntimeFileContentAsStored({ ...args, pageOversizedBinary: false })
  const markup = result.isBinary && result.content ? decodeSvgBase64(result.content) : null
  if (markup === null) {
    return result
  }
  return {
    content: markup,
    isBinary: false,
    ...(result.fileIdentity ? { fileIdentity: result.fileIdentity } : {})
  }
}

async function readRuntimeFileContentAsStored({
  target,
  filePath,
  relativePath,
  worktreeId,
  connectionId,
  expectedExternalSshTargetId,
  includeLocalLogMetadata,
  access,
  terminalArtifactGrantId,
  expectedEnvironmentPairingRevision,
  pageOversizedBinary
}: RuntimeFileReadArgs): Promise<RuntimeReadableFileContent> {
  assertExternalSshReadOwnership(target, connectionId, expectedExternalSshTargetId)
  if (target.kind !== 'environment' || !worktreeId) {
    return window.api.fs.readFile({
      filePath,
      connectionId,
      includeLocalLogMetadata,
      ...localAccess(connectionId, access),
      // A viewer reads images and PDFs by URL; baseline checks keep base64.
      ...(pageOversizedBinary && !connectionId ? { rangePreview: true } : {})
    })
  }
  // Why: decided synchronously so ordinary reads pin their pairing without an extra await.
  if (isHostFileOutsideWorkspaces({ filePath, relativePath, grantId: terminalArtifactGrantId })) {
    return readHostFileOutsideWorkspaces({
      target,
      worktreeId,
      filePath,
      relativePath,
      grantId: terminalArtifactGrantId,
      expectedEnvironmentPairingRevision,
      pageOversizedBinary: pageOversizedBinary === true
    })
  }
  // A workspace path first; a chat's scratch file is the absolute path no workspace contains.
  const scratch = canReadRelativeRuntimeFile(relativePath) ? null : chatScratchFileAddress(filePath)
  const readPath = scratch?.relativePath ?? relativePath
  if (!canReadRelativeRuntimeFile(readPath)) {
    throw new Error('Remote file is outside the owning runtime worktree')
  }

  return readRemoteFileContent(
    {
      target,
      worktree: scratch?.worktreeSelector ?? toRuntimeWorktreeSelector(worktreeId),
      relativePath: readPath
    },
    { pageOversizedBinary: pageOversizedBinary === true }
  )
}

export async function readRuntimeFilePreview(
  context: RuntimeFileOperationArgs,
  filePath: string,
  access?: LocalFileAccess
): Promise<RuntimeFilePreviewResult> {
  assertExternalSshReadOwnership(
    context.target,
    context.connectionId,
    context.expectedExternalSshTargetId
  )
  const remoteArgs = getRemoteFileArgs(context, filePath)
  const runtimeTarget = context.target
  // A chat attachment lives in the paired server's store, outside every worktree; that server
  // reads it back itself (an older one answers method_not_found, and the preview falls back).
  if (
    !remoteArgs &&
    runtimeTarget.kind === 'environment' &&
    isAgentSessionAttachmentStorePath(filePath)
  ) {
    return callRuntimeRpc<RuntimeFilePreviewResult>(
      runtimeTarget,
      'agentSessionAttachment.read',
      { path: filePath },
      { timeoutMs: 15_000 }
    )
  }
  if (!remoteArgs) {
    if (hasRemoteRuntimeOwner(context)) {
      throw new Error('Remote file is outside the owning runtime worktree')
    }
    return window.api.fs.readFile({
      filePath,
      connectionId: context.connectionId,
      ...localAccess(context.connectionId, access)
    })
  }
  return readRemoteFilePreview(
    {
      target: remoteArgs.target,
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath
    },
    { pageOversized: true }
  )
}

export async function downloadRuntimeFile(
  context: RuntimeFileOperationArgs,
  filePath: string,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  assertExternalSshReadOwnership(
    context.target,
    context.connectionId,
    context.expectedExternalSshTargetId
  )
  const remoteArgs = getRemoteFileArgs(context, filePath)
  if (!remoteArgs) {
    if (hasRemoteRuntimeOwner(context)) {
      throw new Error('Remote file is outside the owning runtime worktree')
    }
    if (context.connectionId) {
      return window.api.fs.downloadFile({ filePath, connectionId: context.connectionId })
    }
    const result = await readRuntimeFilePreview(context, filePath)
    return window.api.fs.saveDownloadedFile({
      suggestedName,
      content: result.content,
      encoding: result.isBinary ? 'base64' : 'utf8'
    })
  }

  if (!(await remoteChunkedDownloadAvailable(remoteArgs))) {
    return downloadRemoteFileViaPreview(remoteArgs, suggestedName)
  }
  return streamDownloadedFile(
    suggestedName,
    (offset) => readRemoteDownloadChunk(remoteArgs, offset),
    () =>
      statRemoteRuntimeFile({
        target: remoteArgs.target,
        worktree: remoteArgs.worktreeSelector,
        relativePath: remoteArgs.relativePath
      })
  )
}

/** Pass `stat` when the source can change mid-transfer: each chunk is a separate read. */
export async function streamDownloadedFile(
  suggestedName: string,
  readChunk: (offset: number) => Promise<RuntimeFileReadChunkResult>,
  stat?: () => Promise<RuntimeFileSnapshot>
): Promise<RuntimeFileDownloadResult> {
  const download = await window.api.fs.startDownloadedFile({ suggestedName })
  if (download.canceled) {
    return download
  }

  let finished = false
  try {
    // Why after the save dialog: a change while the user picks a name is harmless.
    const before = stat ? await nullWhenUnsupported(stat) : null
    let offset = 0
    for (;;) {
      const chunk = await readChunk(offset)
      if (chunk.bytesRead > 0) {
        await window.api.fs.appendDownloadedFileChunk({
          transferId: download.transferId,
          contentBase64: chunk.contentBase64
        })
      }
      offset += chunk.bytesRead
      if (chunk.eof) {
        break
      }
      if (chunk.bytesRead <= 0) {
        throw new Error('Remote download stalled before reaching EOF')
      }
    }
    if (stat && before && (offset !== before.size || !isSameFileVersion(before, await stat()))) {
      throw new Error(REMOTE_FILE_CHANGED_DURING_DOWNLOAD_MESSAGE)
    }
    const result = await window.api.fs.finishDownloadedFile({ transferId: download.transferId })
    finished = true
    return result
  } finally {
    if (!finished) {
      await window.api.fs.cancelDownloadedFile({ transferId: download.transferId }).catch(() => {})
    }
  }
}

async function remoteChunkedDownloadAvailable(
  remoteArgs: RemoteFileDownloadArgs
): Promise<boolean> {
  try {
    await callRuntimeRpc<RuntimeFileReadChunkResult>(
      remoteArgs.target,
      'files.readChunk',
      {
        worktree: remoteArgs.worktreeSelector,
        relativePath: remoteArgs.relativePath,
        offset: 0,
        length: 1
      },
      { timeoutMs: 60_000 }
    )
    return true
  } catch (error) {
    // Why: compatible older headless servers may lack chunked downloads while
    // still supporting preview-sized file reads that can complete the request.
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return false
    }
    throw error
  }
}

async function readRemoteDownloadChunk(
  remoteArgs: RemoteFileDownloadArgs,
  offset: number
): Promise<RuntimeFileReadChunkResult> {
  return callRuntimeRpc<RuntimeFileReadChunkResult>(
    remoteArgs.target,
    'files.readChunk',
    {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath,
      offset,
      length: REMOTE_DOWNLOAD_CHUNK_BYTES
    },
    { timeoutMs: 60_000 }
  )
}

async function downloadRemoteFileViaPreview(
  remoteArgs: RemoteFileDownloadArgs,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  try {
    const result = await callRuntimeRpc<RuntimeFilePreviewResult>(
      remoteArgs.target,
      'files.readPreview',
      { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
      { timeoutMs: 15_000 }
    )
    // Why: old servers use an empty, metadata-free binary result to signal an
    // unsupported binary; recognized zero-byte previews are still complete.
    if (result.isBinary && !result.content && !result.isImage && !result.mimeType) {
      throw new Error(REMOTE_DOWNLOAD_UPDATE_REQUIRED_MESSAGE)
    }
    return window.api.fs.saveDownloadedFile({
      suggestedName,
      content: result.content,
      encoding: result.isBinary ? 'base64' : 'utf8'
    })
  } catch (error) {
    if (isUnsupportedRemotePreviewDownload(error)) {
      throw new Error(REMOTE_DOWNLOAD_UPDATE_REQUIRED_MESSAGE)
    }
    throw error
  }
}

function isUnsupportedRemotePreviewDownload(error: unknown): boolean {
  if (!(error instanceof RuntimeRpcCallError)) {
    return false
  }
  return (
    error.code === 'method_not_found' ||
    (error.code === 'runtime_error' &&
      (error.message === 'file_too_large' || error.message === 'binary_file'))
  )
}
